/**
 * THE PHONE'S STRIP FOLLOWS THE PAYMENT: a person who has just paid never
 * reads a trial or payment strip again. The door and its feed are driven for real; the component
 * has no renderer here, so it is held by a census over its source.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  accessFeedFor, forgetAccessFeed, onAccessFeed, putAwayCatchUp, readAccess, resetAccessFeedForTests,
} from "../src/net/account";
import { resetAccessLockForTests } from "../src/net/access-lock";
import type { AppLifecycle, CadenceTimers } from "../src/net/drain-cadence";
import type { ConnectedSession } from "../src/net/pairing";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";
import { RETURN_DEBOUNCE_MS, wallLift } from "../src/ui/wall-lift";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

const PAID = { metered: true, access: "open", canAddMailbox: true, mailboxes: 2, aiEnabled: true,
  lifecycle: { state: "active", closedReason: null } };
const GRACE = { ...PAID, lifecycle: { state: "grace", closedReason: null, graceUntil: "2026-10-01T09:00:00.000Z" } };
const SINCE = "2026-09-23T02:15:07.000Z";

/** A paired Cloud session whose door answers what the case says, counting every request. */
function session(answer: () => unknown | null, id = "pairing-1") {
  let n = 0;
  const s = {
    standalone: false,
    ownerKey: `owner-${id}`,
    profile: { id, origin: "https://cloud.test", apiBase: null, flavor: "managed" },
    fetch: async () => {
      n += 1;
      const body = answer();
      return body === null
        ? new Response("unavailable", { status: 503 })
        : new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
  } as unknown as ConnectedSession;
  return { s, reads: () => n };
}

let clock = Date.parse("2026-09-28T08:00:00.000Z");
beforeEach(() => {
  resetAccessLockForTests();
  resetAccessFeedForTests();
  vi.restoreAllMocks();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
const later = (ms: number): void => { clock += ms; };

describe("the door joins a return, per session", () => {
  it("a read inside the debounce is the same request; after it, a new one", async () => {
    const { s, reads } = session(() => PAID);
    await readAccess(s);
    later(RETURN_DEBOUNCE_MS - 1);
    await readAccess(s);
    expect(reads()).toBe(1);
    later(2);
    await readAccess(s);
    expect(reads()).toBe(2);
  });

  it("a failed read is not joined", async () => {
    let body: unknown | null = null;
    const { s, reads } = session(() => body);
    expect(await readAccess(s)).toBeNull();
    body = PAID;
    expect((await readAccess(s))?.metered).toBe(true);
    expect(reads()).toBe(2);
  });
});

describe("the feed", () => {


  it("is per pairing, and forgetting a pairing forgets its entry", async () => {
    const a = session(() => GRACE, "pairing-a");
    await readAccess(a.s);
    expect(accessFeedFor("pairing-b")).toBeNull();
    let told = 0;
    const off = onAccessFeed(() => { told += 1; });
    forgetAccessFeed("pairing-a");
    off();
    expect(accessFeedFor("pairing-a")).toBeNull();
    expect(told).toBe(1);
    expect(read("src/net/pairing.ts")).toMatch(/export async function forgetProfile[\s\S]*?forgetAccessFeed\(profileId\);/);
  });

  it("the snapshot is the stored reference until the next answer", async () => {
    const { s } = session(() => PAID);
    await readAccess(s);
    expect(accessFeedFor("pairing-1")).toBe(accessFeedFor("pairing-1"));
  });

});

/* The drain cadence's own hand-driven clock and lifecycle, as the wall's suite drives them. */
function handClock() {
  let seq = 0;
  let at = 0;
  const due = new Map<number, { when: number; fn: () => void }>();
  const timers: CadenceTimers = {
    set: (fn, ms) => { seq += 1; due.set(seq, { when: at + ms, fn }); return seq; },
    clear: (handle) => { due.delete(handle as number); },
  };
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return {
    timers, now: () => at, armed: () => due.size, flush,
    advance: async (ms: number): Promise<void> => {
      const end = at + ms;
      await flush();
      for (;;) {
        const next = [...due.entries()].filter(([, d]) => d.when <= end).sort((x, y) => x[1].when - y[1].when)[0];
        if (next === undefined) break;
        due.delete(next[0]);
        at = next[1].when;
        next[1].fn();
        await flush();
      }
      at = end;
      await flush();
    },
  };
}
function lifecycle() {
  let status = "active";
  const listeners = new Set<(s: string) => void>();
  const source: AppLifecycle = {
    now: () => status,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
  return { source, move: (next: string) => { status = next; for (const l of listeners) l(next); } };
}



/* THE STRIP OFFERS THE PRESS THAT PAYS on every open account: `GET /account/access` names no
   account-page link on its open arm, so the press is decided from the notice and the build's face.
   The open answers below are that arm's own shape. */
const OPEN_TRIAL = {
  metered: true, access: "open", canAddMailbox: true, mailboxes: 2, aiEnabled: true,
  lifecycle: { state: "trialing", closedReason: null, trialEndsAt: "2026-09-29T20:00:00.000Z" },
  exportPath: "/account/export",
};
const OPEN_GRACE = { ...OPEN_TRIAL, lifecycle: { state: "grace", closedReason: null, graceUntil: "2026-10-01T09:00:00.000Z" } };
const OPEN_PAST_DUE = { ...OPEN_TRIAL, lifecycle: { state: "past_due", closedReason: null, graceUntil: "2026-10-01T09:00:00.000Z" } };


