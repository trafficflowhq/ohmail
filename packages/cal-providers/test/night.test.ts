import { describe, expect, it } from "vitest";
import { parseCalendarTestAccounts, readyFor } from "./support/calendar-test-accounts.ts";
import { Stop, result, report } from "./support/night.ts";

const invented = parseCalendarTestAccounts(
  [
    "GOOGLE_TEST_ACCOUNT",
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "GOOGLE_TEST_REFRESH_TOKEN",
    "ICLOUD_APPLE_ID",
    "ICLOUD_APP_PASSWORD",
  ]
    .map((k) => k + "=invented-value")
    .join("\n"),
);

it("missing Microsoft credentials leave the other two profiles ready", () => {
  expect((["google", "icloud", "microsoft", "caldav"] as const).map((p) => readyFor(invented, p))).toEqual([
    true,
    true,
    false,
    false,
  ]);
});

it.each([
  ["pass", 2],
  ["skipped", 0],
  ["refused", 0],
  ["unknown", 0],
  ["cleanup failed", 1],
] as const)("preserves %s without leaking fixture evidence", (status, passed) => {
  const line = report(result(status, 2, passed), invented);
  expect(JSON.parse(line)).toEqual({ status, cases: 2, passed });
});
it("never awards live credit for a fixture or missing sign-in", () => {
  expect(result("pass", 2, 2, true)).toEqual({ status: "unknown", cases: 2, passed: 0 });
  expect(result("skipped", 2, 1).passed).toBe(0);
});
describe.each(["google", "icloud", "microsoft", "caldav"])("%s", () => {
  it.each([401, 403, 423, 429, 503, 0])("stops at %i before cleanup or another request", async (status) => {
    const gate = new Stop();
    let called = 0;
    const send = async () => {
      called++;
      if (!status) throw Error();
      return { status };
    };
    await expect(gate.ask("POST", send)).rejects.toThrow();
    await expect(gate.ask("DELETE", send)).rejects.toThrow();
    expect(called).toBe(1);
    expect(await new Stop().ask("GET", async () => ({ status: 200 }))).toEqual({ status: 200 });
  });
});

import { Ledger } from "./support/ledger.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
it("recovers only the interrupted namespace before a new write", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "calendar-")), "pending");
  const child = spawnSync(process.execPath, [
    "--experimental-strip-types",
    "--input-type=module",
    "-e",
    `
    import {Ledger} from "${new URL("./support/ledger.ts", import.meta.url).href}";
    await new Ledger(process.argv[1]).begin(async()=>{});
    process.exit(73);
  `,
    file,
  ]);
  expect(child.status).toBe(73);
  const old = readFileSync(file, "utf8");
  const held = new Set(["unrelated", old]);
  await expect(
    new Ledger(file).begin(async () => {
      throw Error();
    }),
  ).rejects.toThrow();
  const next = new Ledger(file);
  const fresh = await next.begin(async (mark) => {
    held.delete(mark);
  });
  expect([...held]).toEqual(["unrelated"]);
  expect(fresh).not.toBe(old);
  await next.finish();
});

import { forProfile } from "./support/calendar-test-accounts.ts";
import config from "../live-suites.json";
import { readFileSync } from "node:fs";

it.each(Object.entries(config))("each configured %s live case list is exercised in CI", (profile, names) => {
  for (const name of names) {
    const read = (suffix: string) =>
      readFileSync(new URL("./" + name + ".live" + suffix + ".ts", import.meta.url), "utf8");
    expect(read("").includes('suite("' + name + '"')).toBe(true);
    expect(read(".test")).toContain("./" + name + ".live.ts");
  }
});

it("skips a missing group and keeps an expired grant distinct from a failed request", () => {
  expect(forProfile("microsoft", {})).toBe(null);
  expect(result("refused", 2, 0, false, true)).toEqual({
    status: "refused",
    code: "auth_expired",
    cases: 2,
    passed: 0,
  });
});

it("rejects a planted value before reporting", () => {
  const a = parseCalendarTestAccounts("GOOGLE_TEST_ACCOUNT=" + "unknown");
  expect(() => report(result("unknown", 1, 0), a)).toThrow();
});

import { google } from "./google.live.ts";
import { GOOGLE_TOKEN_URL } from "../src/google/index.js";
import { recorded } from "./support/recorded-http.ts";
import { vi } from "vitest";

it.each([false, true])("stops on a recorded invalid grant, including a later refresh (%s)", async (later) => {
  const stop = new Stop();
  const guard = stop.port.bind(stop);
  let requests = 0;
  let refreshes = 0;
  const http = guard({
    async request(url, request) {
      requests++;
      if (url === GOOGLE_TOKEN_URL) {
        expect(new URLSearchParams(request.body ?? "").get("grant_type")).toBe("refresh_token");
        refreshes++;
        if (later && refreshes === 1) return recorded(url, { access_token: "invented", expires_in: 1 });
        return { ...recorded(url, { error: "invalid_grant" }), status: 400 };
      }
      if (later && url.includes("/calendarList")) {
        return recorded(url, {
          items: [{ id: ["kiln", "studio.example"].join("@"), primary: true, accessRole: "owner" }],
        });
      }
      throw Error("unexpected request");
    },
  });
  vi.spyOn(stop, "port").mockReturnValue(http);
  const cases = google.build({
    profile: "google",
    fixture: true,
    accounts: invented,
    stop,
    ledger: new Ledger(),
  });
  await expect(cases["sign-in and calendar list"]()).rejects.toThrow();
  expect(refreshes).toBe(later ? 2 : 1);
  expect(result(stop.reason ?? "unknown", 2, 0, false, stop.expired)).toEqual({
    status: "refused",
    code: "auth_expired",
    cases: 2,
    passed: 0,
  });
  await expect(cases["sign-in and calendar list"]()).rejects.toThrow();
  expect(requests).toBe(later ? 3 : 1);
});

import * as harness from "./support/night.ts";
import * as preview from "./support/private-preview.ts";
import { microsoft } from "./microsoft.live.ts";
import * as adapter from "../src/microsoft/index.js";
import bench from "./support/fixtures/bench/repeat-proof.json";
import * as proof from "./support/proof-record.ts";
import { PROOF_CASES, type ProofRecord, type GoogleProofRecord } from "./support/repeat-proof.ts";

it("isolates preview from Google and schedules the bench repeat proof", () => {
  expect(config.google).toEqual(["google", "google-repeat-proof"]);
  expect(config["google-preview"]).toEqual(["cal-write-preview"]);
  expect(config.caldav).toContain("repeat-proof");
  expect(harness.profileFor("repeat-proof", {})).toBe("caldav");
  expect(harness.profileFor("repeat-proof", { OHCAL_REPEAT_PROOF_AT: "icloud" })).toBe("icloud");
  expect(harness.profileFor("google-repeat-proof", {})).toBe("google");
  expect(() =>
    harness.profileFor("repeat-proof", { OHCAL_PROFILE: "caldav", OHCAL_REPEAT_PROOF_AT: "icloud" }),
  ).toThrow();
});

const localApi = "http://127.0.0.1";
const localDb = "postgres://127.0.0.1/preview";
it.each([
  ["https://public.invalid", localDb],
  [localApi, "postgres://public.invalid/testing"],
  [localApi, localDb + "?host=public.invalid"],
  ["https://127.0.0.1.public.invalid", localDb],
  ["file:///tmp", localDb],
  [localApi, "postgres://127.0.0.1,public.invalid/testing"],
])("refuses unsafe preview destinations before any request (%#)", (api, db) => {
  expect(preview.privatePreview(localApi, localDb)).toBe(true);
  expect(preview.privatePreview(api, db)).toBe(false);
});

it.each(["google", "icloud", "caldav"] as const)(
  "records complete clean answers only on request for %s",
  (profile) => {
    const root = mkdtempSync(join(tmpdir(), "proof-"));
    const server = profile === "caldav" ? "bench" : profile;
    const path = join(root, server, "repeat-proof.json");
    const record: ProofRecord | GoogleProofRecord =
      server === "google"
        ? {
            server,
            how: "invented instances",
            cases: PROOF_CASES.map(({ name, shape }) => ({
              name,
              shape,
              written: "invented",
              insert: 200,
              status: 200,
              master: { start: null, end: null, recurrence: [] },
              days: [],
            })),
          }
        : { ...(bench as ProofRecord), server };
    expect(proof.recordProof(record, {}, root)).toBe(false);
    expect(() => readFileSync(path)).toThrow();
    const env = { OHCAL_REPEAT_PROOF_RECORD: "1" };
    expect(() => proof.recordProof({ ...record, cases: [] }, env, root)).toThrow();
    expect(() => proof.recordProof({ ...record, how: "Bearer invented" }, env, root)).toThrow();
    expect(() => readFileSync(path)).toThrow();
    expect(proof.recordProof(record, env, root)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(record);
  },
);

it.each(["google", "icloud"] as const)(
  "reports unproven %s repeats while still checking proven and fixture answers",
  (profile) => {
    const n = {
      profile,
      fixture: false,
      accounts: invented,
      ledger: new Ledger(),
      stop: new Stop(),
      unproven: false,
    };
    proof.checkAgreement(n, "weekly/count", false);
    expect(n.unproven).toBe(true);
    expect(() => proof.checkAgreement({ ...n, fixture: true }, "weekly/count", false)).toThrow();
    expect(() => proof.checkAgreement({ ...n, profile: "caldav" }, "weekly/count", false)).toThrow();
  },
);

it.each(["makeReader", "makeWriter"] as const)(
  "detects a Microsoft %s fault on the recorded exchange",
  async (factory) => {
    const mock = vi.spyOn(adapter, factory).mockImplementation(() => {
      throw Error("adapter fault");
    });
    const ledger = new Ledger();
    try {
      const cases = microsoft.build({
        profile: "microsoft",
        fixture: true,
        accounts: invented,
        ledger,
        stop: new Stop(),
      });
      await expect(
        (async () => {
          for (const run of Object.values(cases)) await run();
        })(),
      ).rejects.toThrow("adapter fault");
    } finally {
      mock.mockRestore();
      await ledger.finish();
    }
  },
);

it("tries an interrupted namespace only once even when teardown follows recovery", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "recovery-")), "pending");
  await new Ledger(path).begin(async () => {});
  const retry = new Ledger(path);
  const remove = vi.fn(async () => {
    throw Error("still pending");
  });
  await expect(retry.begin(remove)).rejects.toThrow();
  await expect(retry.finish()).rejects.toThrow();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(retry.dirty).toBe(true);
});

it("does not allow an encoded database host list to change the validated destination", () => {
  const disguised =
    "postgres://user" +
    String.fromCharCode(64) +
    "public.invalid%2cother" +
    String.fromCharCode(64) +
    "127.0.0.1/testing";
  expect(preview.privatePreview(localApi, disguised)).toBe(false);
});

it.each(["series", "instances", "moved exception"] as const)(
  "fails a Microsoft night when readChanges loses the %s",
  async (missing) => {
    const actual = adapter.makeReader;
    const mock = vi.spyOn(adapter, "makeReader").mockImplementation((deps) => {
      const reader = actual(deps);
      return {
        ...reader,
        async readChanges(...args) {
          const answer = await reader.readChanges(...args);
          if (!answer.ok) return answer;
          const page = answer.value;
          if (missing === "instances" && page.expanded)
            return { ok: true, value: { ...page, expanded: { ...page.expanded, seen: [] } } };
          return {
            ok: true,
            value: {
              ...page,
              items: page.items.filter(
                (item) =>
                  item.kind !== "upsert" ||
                  (missing === "series" ? item.event.recurrenceId !== null : item.id !== "rotated"),
              ),
            },
          };
        },
      };
    });
    const ledger = new Ledger();
    try {
      const cases = microsoft.build({
        profile: "microsoft",
        fixture: true,
        accounts: invented,
        ledger,
        stop: new Stop(),
      });
      const affected =
        missing === "moved exception" ? "moved exception outside window" : "recurring invitation";
      for (const [name, run] of Object.entries(cases)) {
        if (name === affected) break;
        await run();
      }
      await expect(cases[affected]()).rejects.toThrow(
        missing === "series" ? "ambiguous series" : "confirmation missing",
      );
    } finally {
      mock.mockRestore();
      await ledger.finish();
    }
  },
);
