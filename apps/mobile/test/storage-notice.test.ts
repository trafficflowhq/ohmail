import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessFeedFor, accessOf, loadLiveBody, readAccess, resetAccessFeedForTests, setStorageChoice, storagePutAwayOf,
  type AccessFeed,
} from "../src/net/account";
import { resetAccessLockForTests } from "../src/net/access-lock";
import type { ConnectedSession } from "../src/net/pairing";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";
import { formatStorageBytes } from "../../webapp/app/shell/storage-state";

/**
 * STORAGE ON THE PHONE: the access answer's storage block as the phone narrows it, the card the
 * server decided, said in the person's words for why the cap is what it is, the Storage screen's
 * numbers, and the two doors (a storage choice, an emptied letter's text). No price is even read;
 * the store face states the numbers and names no plan to move to and no page to buy on.
 */

const GB = 1_000_000_000;
const OFFER = {
  currency: "usd", interval: "month",
  plans: [
    { plan: "solo", mailboxes: 2, roomBytes: 2 * GB, amount: 900 },
    { plan: "plus", mailboxes: 5, roomBytes: 5 * GB, amount: 1500 },
    { plan: "pro", mailboxes: 10, roomBytes: 10 * GB, amount: 2900 },
  ],
  addon: { unitBytes: 10 * GB, amount: 1000, maxUnits: 10 },
  current: { plan: "solo", addonUnits: 0, roomBytes: 2 * GB, roomFrom: "now" },
  fit: { plan: "plus", addonUnits: 1, roomBytes: 15 * GB, amount: 2500, keepsAll: true },
  canChange: true, reason: null,
};
/** A Solo trial at 3.2 of its 4 GB trial room, its first import running toward about 12.5 GB. */
const NEAR = {
  usedBytes: 3.2 * GB, limitBytes: 4 * GB, emptiedForSpace: 0, firstEmptiedAt: null, keptFrom: null,
  withheldOnArrival: 0, upgrade: "plan", emptyingNow: false, planLimitBytes: 2 * GB, limitDropsAt: null,
  limitReason: "trial", importing: true, card: "near", mail: true,
  estimate: {
    expectedBytes: 12.5 * GB, expectedLetters: 500_000, storedLetters: 128_000, avgLetterBytes: 25_000,
    avgMeasured: true, complete: true, at: "2026-11-07T08:00:00.000Z",
  },
  mailboxes: [
    { id: "mb-1", usedBytes: 2.6 * GB, letters: 104_000, expectedLetters: 400_000, expectedBytes: 10 * GB, importing: true },
    { id: "mb-2", usedBytes: 0.6 * GB, letters: 24_000, expectedLetters: 100_000, expectedBytes: 2.5 * GB, importing: true },
  ],
  offer: OFFER,
};
/** A small trial account as the wire carried it: 1.2 MB of 4 GB, 4,080 letters averaging 223 B. */
const SMALL = {
  ...NEAR, usedBytes: 1_208_935, importing: false, card: null,
  estimate: {
    expectedBytes: 909_840, expectedLetters: 4_080, storedLetters: 4_080, avgLetterBytes: 223,
    avgMeasured: true, complete: true, at: "2026-11-08T02:00:00.000Z",
  },
  mailboxes: [
    { id: "mb-1", usedBytes: 1_064_422, letters: 3_182, expectedLetters: 3_182, expectedBytes: 709_586, importing: false },
    { id: "mb-2", usedBytes: 144_513, letters: 898, expectedLetters: 898, expectedBytes: 200_254, importing: false },
  ],
};
const FULL = { ...NEAR, usedBytes: 4 * GB, card: "full", emptyingNow: true, emptiedForSpace: 286_000, keptFrom: "2019-03" };
const open = (storage: unknown, state = "trialing") => ({
  metered: true, access: "open", lifecycle: { state, closedReason: null }, storage,
});
const feed = (storage: unknown): AccessFeed => ({ answer: accessOf(open(storage))!, caughtUp: null, at: 0 });
/** Any amount or currency a store face must never draw. */
const PRICE = /[$€£]|\b(usd|eur|chf)\b|\/month|per month|pro Monat|\b(9|15|25|29)\.00\b/i;

describe("the storage block, as the phone narrows it", () => {
  it("reads the new fields, and keeps no amount or currency from the offer", () => {
    const s = accessOf(open(NEAR))!.storage!;
    expect(s).toMatchObject({ limitReason: "trial", importing: true, card: "near", mail: true });
    expect(s.estimate).toEqual({
      expectedBytes: 12.5 * GB, expectedLetters: 500_000, storedLetters: 128_000, avgLetterBytes: 25_000, complete: true,
    });
    expect(s.mailboxes).toEqual([
      { id: "mb-1", usedBytes: 2.6 * GB, expectedBytes: 10 * GB, importing: true },
      { id: "mb-2", usedBytes: 0.6 * GB, expectedBytes: 2.5 * GB, importing: true },
    ]);
    expect(s.offer).toEqual({
      plans: [{ plan: "solo", roomBytes: 2 * GB }, { plan: "plus", roomBytes: 5 * GB }, { plan: "pro", roomBytes: 10 * GB }],
      addon: { unitBytes: 10 * GB, maxUnits: 10 },
      current: { plan: "solo", addonUnits: 0, roomBytes: 2 * GB },
      fit: { plan: "plus", addonUnits: 1, roomBytes: 15 * GB, keepsAll: true },
    });
    expect(JSON.stringify(s)).not.toMatch(/amount|currency|usd|interval/);
  });

  it("an older server sends no card (not the server's none); an offer the program may not change, or a malformed one: no offer", () => {
    const older = accessOf(open({ usedBytes: 3.2 * GB, limitBytes: 4 * GB, emptiedForSpace: 0 }))!.storage!;
    expect(older).toMatchObject({ limitReason: null, card: undefined, mail: null, estimate: null, mailboxes: [], offer: null });
    expect(accessOf(open({ ...NEAR, card: null }))!.storage!.card).toBeNull();
    expect(accessOf(open({ ...NEAR, offer: { ...OFFER, canChange: false } }))!.storage!.offer).toBeNull();
    expect(accessOf(open({ ...NEAR, offer: { ...OFFER, fit: { plan: "gold" } } }))!.storage!.offer).toBeNull();
    expect(accessOf(open({ ...NEAR, card: "soon", limitReason: "gift" }))!.storage).toMatchObject({ card: null, limitReason: null });
    expect(accessOf({ metered: false, storage: NEAR })).toEqual({ metered: false });
  });
});



/** A paired Cloud session whose door answers per route, recording every request. */
function door(answers: Record<string, () => Response>) {
  const asked: Array<{ method: string; path: string; body: string | null }> = [];
  const s = {
    standalone: false,
    ownerKey: "owner-1",
    profile: { id: "pairing-1", origin: "https://cloud.test", apiBase: null, flavor: "managed" },
    fetch: async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      asked.push({ method: init.method ?? "GET", path, body: typeof init.body === "string" ? init.body : null });
      const answer = answers[`${init.method ?? "GET"} ${path}`];
      return answer ? answer() : new Response("no", { status: 404 });
    },
  } as unknown as ConnectedSession;
  return { s, asked };
}
const json = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the doors", () => {
  beforeEach(() => {
    resetAccessLockForTests();
    resetAccessFeedForTests();
    vi.restoreAllMocks();
  });



  it("a refused choice changes nothing here; the mail switch follows the server's yes", async () => {
    const refused = door({ "GET /account/access": json(open(NEAR)), "PATCH /account/storage": json({}, 503) });
    await readAccess(refused.s);
    expect(await setStorageChoice(refused.s, { dismiss: "near" })).toBe(false);
    expect(accessFeedFor("pairing-1")?.answer.storage?.card).toBe("near");
    const ok = door({ "PATCH /account/storage": json({ mail: false }) });
    expect(await setStorageChoice(ok.s, { mail: false })).toBe(true);
    expect(accessFeedFor("pairing-1")?.answer.storage?.mail).toBe(false);
  });

  it("Load it now asks for the letter once and hands its text back; each refusal by name", async () => {
    const { s, asked } = door({ "GET /messages/m-1/live-body": json({ text: "Hi Sam,", html: "<p>Hi Sam,</p>" }) });
    expect(await loadLiveBody(s, "m-1")).toEqual({ kind: "text", text: "Hi Sam," });
    expect(asked).toEqual([{ method: "GET", path: "/messages/m-1/live-body", body: null }]);
    for (const [status, kind] of [[410, "gone"], [413, "too_large"], [429, "busy"], [424, "failed"], [409, "failed"]] as const) {
      const d = door({ "GET /messages/m-1/live-body": json({ error: { code: "x" } }, status) });
      expect(await loadLiveBody(d.s, "m-1"), String(status)).toEqual({ kind });
    }
  });
});
