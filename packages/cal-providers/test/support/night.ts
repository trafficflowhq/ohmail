import { Ledger } from "./ledger.ts";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { GoogleConsentEnded } from "./google-test-client.ts";
import suites from "../../live-suites.json";
import type { HttpPort } from "../../src/request/index.js";
import {
  forProfile,
  parseCalendarTestAccounts,
  type CalendarTestAccounts,
} from "./calendar-test-accounts.ts";

type Profile = keyof typeof suites;
type Status = "unproven" | "pass" | "unknown" | "refused" | "skipped" | "cleanup failed";
export function result(status: Status, cases: number, passed: number, fixture = false, expired = false) {
  if (fixture) status = "unknown";
  return {
    status,
    ...(expired && status === "refused" ? { code: "auth_expired" } : {}),
    cases,
    passed: fixture || status === "skipped" ? 0 : passed,
  };
}
export function report(r: ReturnType<typeof result>, accounts: CalendarTestAccounts) {
  const line = JSON.stringify(r);
  if (Object.values(accounts).some((s) => s.redactIn(line, "") !== line)) throw Error("unsafe result");
  return line;
}

/** Both request ports share the latch. A lost write response bars even teardown. */
export class Stop {
  expired = false;
  reason: "unknown" | "refused" | undefined;

  googleConsentEnded() {
    this.expired = true;
    this.reason = "refused";
  }

  async ask<T extends { status?: number; arrived?: boolean }>(
    method: string,
    send: () => Promise<T>,
    finalLocalChallenge = false,
  ): Promise<T> {
    if (this.reason) throw Error("stopped");
    const writes = !["GET", "OPTIONS", "REPORT", "PROPFIND"].includes(method);
    try {
      const r = await send();
      // A CalDAV invalid sync cursor is a protocol precondition, not a sign-in refusal.
      const invalidCursor =
        method === "REPORT" &&
        r.status === 403 &&
        "body" in r &&
        r.body instanceof Uint8Array &&
        /<(?:[\w-]+:)?valid-sync-token[\s/>]/.test(new TextDecoder().decode(r.body));
      if (finalLocalChallenge && r.status === 401) return r;
      if (!invalidCursor && [401, 403, 423, 429].includes(r.status ?? 0)) this.reason = "refused";
      else if (writes && (r.arrived === false || !r.status || r.status >= 500 || r.status === 408))
        this.reason = "unknown";
      if (this.reason) throw Error("stopped");
      return r;
    } catch {
      if (writes) this.reason ??= "unknown";
      throw Error("request failed");
    }
  }
  port(http: HttpPort): HttpPort {
    return { request: (url, o) => this.ask(o.method, () => http.request(url, o)) };
  }
  fetch = (url: string, o: RequestInit = {}) =>
    this.ask(o.method ?? "GET", async () => {
      const response = await fetch(url, { ...o, redirect: "manual", signal: AbortSignal.timeout(25_000) });
      // A lost response body after a write is ambiguous too.
      if (response.ok && ["POST", "PUT", "PATCH", "DELETE", "MKCALENDAR"].includes(o.method ?? "GET"))
        await response.clone().arrayBuffer();
      return response;
    });
}

export type Night = {
  profile: Exclude<Profile, "google-preview">;
  unproven?: boolean;
  record?: () => void;
  fixture: boolean;
  accounts: CalendarTestAccounts;
  stop: Stop;
  ledger: Ledger;
  close?: () => Promise<void>;
};
type Cases = Record<string, () => Promise<void>>;
type Suite = { name: string; build: (night: Night) => Cases };
// The preview also has a separate iCloud comparison for an explicit preview run.
function supports(profile: Profile, name: string) {
  return (
    Object.hasOwn(suites, profile) &&
    (suites[profile].includes(name) || (name === "cal-write-preview" && profile === "icloud"))
  );
}
export function profileFor(name: string, env: NodeJS.ProcessEnv): Profile {
  const explicit = env.OHCAL_PROFILE;
  if (name === "repeat-proof") {
    const at = env.OHCAL_REPEAT_PROOF_AT;
    if (at && at !== "icloud" && at !== "bench") throw Error("unknown repeat server");
    const selected = at === "icloud" ? "icloud" : "caldav";
    if (at && explicit && selected !== explicit) throw Error("conflicting repeat server");
    if (!explicit) return selected;
  }
  if (!explicit && name === "google-repeat-proof") return "google";
  return explicit as Profile;
}
export function suite(name: string, build: Suite["build"]) {
  const definition = { name, build };
  if (
    expect
      .getState()
      .testPath?.replaceAll("\\", "/")
      .endsWith("/" + name + ".live.ts")
  ) {
    const profile = profileFor(name, process.env);
    if (!supports(profile, name)) throw Error("select one configured profile");
    register(definition, profile);
  }
  return definition;
}
export function twin(definition: Suite, profile: Profile, names: string[]) {
  register(definition, profile, names);
}
function register({ name, build }: Suite, profile: Profile, names?: string[]) {
  const fixture = !!names;
  const provider = profile === "google-preview" ? "google" : profile;
  const directory =
    process.env.OHCAL_LEDGER_DIR ??
    (name.endsWith("repeat-proof")
      ? join(homedir(), ".local", "state", "ohcal-repeat", "ledger")
      : undefined);
  const path = !fixture && directory ? join(directory, profile + "." + name) : undefined;
  const empty = parseCalendarTestAccounts("");
  let accounts: CalendarTestAccounts | null = empty;
  let invalid = false;
  if (!fixture && provider !== "ics") {
    try {
      accounts =
        name === "cal-write-preview" && !process.env.OHCAL_PREVIEW_ENV_FILE
          ? null
          : forProfile(provider, process.env);
      if (accounts && directory) mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch {
      invalid = true;
    }
  }
  const n: Night = {
    profile: provider,
    fixture,
    accounts: accounts ?? empty,
    ledger: new Ledger(path),
    stop: new Stop(),
  };
  const cases = build(n);
  if (names) {
    if (!supports(profile, name)) throw Error("suite not configured for profile");
    const liveCases = build({ ...n, fixture: false });
    expect(Object.keys(cases)).toEqual(names);
    expect(Object.keys(liveCases)).toEqual(names);
  }
  let status: Status = invalid ? "unknown" : accounts === null ? "skipped" : "pass";
  let passed = 0;
  describe.sequential(profile + " " + name, () => {
    for (const [title, run] of Object.entries(cases)) {
      it(
        title,
        async (ctx) => {
          if (status !== "pass") return ctx.skip();
          try {
            if (!fixture && !path && profile !== "ics") throw Error("missing ledger directory");
            await run();
            if (n.stop.reason) throw Error("stopped");
            passed++;
          } catch (err) {
            if (err instanceof GoogleConsentEnded) n.stop.googleConsentEnded();
            status = n.stop.reason ?? "unknown";
            throw fixture ? err : Error("calendar case failed");
          }
        },
        name === "cal-write-preview" ? 1_200_000 : 240_000,
      );
    }
    afterAll(async () => {
      try {
        if (!n.stop.reason) await n.ledger.finish();
      } catch (err) {
        if (err instanceof GoogleConsentEnded) n.stop.googleConsentEnded();
        status = "cleanup failed";
      } finally {
        await n.close?.();
      }
      // The runner checks the ledger independently, even when consent prevents cleanup.
      if (n.stop.expired) status = "refused";
      else if (n.ledger.dirty || (path && existsSync(path))) status = "cleanup failed";
      const count = Object.keys(cases).length;
      if (status === "pass" && passed !== count) status = "unknown";
      if (status === "pass" && !fixture) {
        if (n.record) {
          try {
            n.record();
          } catch {
            status = "unknown";
          }
        }
        if (status === "pass" && n.unproven) status = "unproven";
      }
      const evidence = result(status, count, passed, fixture, n.stop.expired);
      if (fixture) {
        expect(evidence).toEqual({ status: "unknown", cases: count, passed: 0 });
      } else {
        process.stdout.write("\nOHCAL_RESULT " + report(evidence, n.accounts) + "\n");
      }
      if (status === "cleanup failed") throw Error("cleanup failed");
      if (status === "unknown" && n.record) throw Error("proof incomplete");
    });
  });
}
