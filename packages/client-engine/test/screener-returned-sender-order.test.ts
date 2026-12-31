import type { EngineMessage, MutationOutcome, ScreenerWaitingWire } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  MemoryMirrorStore,
  OhmailEngine,
  screenerSegments,
  type EngineAdapter,
  type SyncChange,
  type SyncResponse,
} from "../src/index.js";

/**
 * A SENDER WHO WAITS AGAIN BEFORE THE STORE'S PAGE LISTS THEM stands where that page will put them. A row that
 * changes its place when the page comes would put another sender under a pointer that stands still.
 */

const NOW = new Date("2026-09-26T09:00:00.000Z");
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
interface Letter { id: string; date: string | null; arrivedAt?: string; from?: string }

const address = (id: string): string => `${id}@example.test`;
const message = ({ id, date, arrivedAt, from = id }: Letter): EngineMessage => ({
  id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, subject: `s ${id}`,
  from: { name: null, address: address(from) }, to: [], cc: [], date, ...(arrivedAt ? { arrivedAt } : {}),
  folder: "ohmail/Screener", snippet: "s", unread: true, hasAttachments: false, attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: NOW.toISOString(),
} as EngineMessage);
const pageOf = (letters: readonly Letter[], over: Partial<ScreenerWaitingWire> = {}): ScreenerWaitingWire => ({
  items: letters.map(({ id, date, arrivedAt, from = id }) => ({
    messageId: id, address: address(from), name: null, receivedAt: date ?? arrivedAt ?? "", subject: `s ${id}`, snippet: "s",
    mailboxId: "mb",
  })),
  nextCursor: null, total: letters.length, inFlight: [], ...over,
});

/** A device whose page lists `listed`; `here` come to it afterwards, as a letter put back into the Screener does. */
async function device(listed: readonly Letter[], here: readonly Letter[], over: Partial<ScreenerWaitingWire> = {}, known = listed) {
  let coming: readonly Letter[] = known;
  let answer = pageOf(listed, over);
  let seq = 0;
  const adapter = {
    sync: async (): Promise<SyncResponse> => {
      const creates = coming.map((l): SyncChange => (
        { type: "message", op: "create", id: l.id, seq: ++seq, updatedAt: NOW.toISOString(), entity: message(l) }));
      coming = [];
      return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: `${seq}`, hasMore: false, serverTime: NOW.toISOString() };
    },
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    screenerWaiting: async () => answer,
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore(), now: () => NOW, storePolicy: { mode: "full" } });
  await engine.start();
  await engine.syncOnce();
  await engine.refreshScreenerWaiting();
  // The page now stands for what was here; what comes next is not in it.
  let hold!: () => void;
  const held = new Promise<void>((done) => { hold = done; });
  const asked = adapter.screenerWaiting!;
  adapter.screenerWaiting = async (p) => { await held; return asked(p); };
  coming = here;
  await engine.syncOnce();
  const shown = () => {
    const segments = screenerSegments(engine.read(), NOW);
    expect(segments.source).toBe("store");
    return segments.waiting.map((row) => row.id);
  };
  const people = () => screenerSegments(engine.read(), NOW).waiting.map((row) => row.from.address.split("@")[0]);
  return {
    shown,
    people,
    async lists(letters: readonly Letter[], more: Partial<ScreenerWaitingWire> = {}) {
      answer = pageOf(letters, more);
      hold();
      await engine.refreshScreenerWaiting();
      return shown();
    },
  };
}

const older = { id: "b-older", date: ago(5) };
const newer = { id: "a-newer", date: ago(1) };

describe("a sender the page does not list yet", () => {
  it.each([
    ["newer than the one waiting", [older], newer, ["a-newer", "b-older"]],
    ["older than the one waiting", [newer], older, ["a-newer", "b-older"]],
    ["between two", [newer, { id: "z-last", date: ago(9) }], older, ["a-newer", "b-older", "z-last"]],
    ["at the same moment, the higher id first", [{ id: "m1", date: ago(3) }], { id: "m2", date: ago(3) }, ["m2", "m1"]],
    ["at the same moment, the lower id behind", [{ id: "m2", date: ago(3) }], { id: "m1", date: ago(3) }, ["m2", "m1"]],
    ["without a date, by its arrival", [older], { id: "undated", date: null, arrivedAt: ago(2) }, ["undated", "b-older"]],
  ] as const)("stands where the page will list them: %s", async (_name, listed, back, order) => {
    const here = await device(listed, [back]);
    expect(here.shown()).toEqual(order);
    const byId = new Map([...listed, back].map((letter) => [letter.id, letter]));
    expect(await here.lists(order.map((id) => byId.get(id)!))).toEqual(order);
  });

  it("several take their places at once, and nobody is listed twice", async () => {
    const all = [newer, { id: "n2", date: ago(2) }, older, { id: "n8", date: ago(8) }];
    const here = await device([older], [all[3]!, all[1]!, all[0]!]);
    const order = all.map(({ id }) => id);
    expect(here.shown()).toEqual(order);
    expect(await here.lists(all)).toEqual(order);
  });

  it("stands by the page's own time beside a sender whose letter is not on this device", async () => {
    const here = await device([older], [newer], {}, []);
    expect(here.shown()).toEqual(["a-newer", "b-older"]);
  });

  it("goes by the letter the page named, where this device holds only an older one of that sender", async () => {
    const named = { id: "kim-new", date: ago(1), from: "kim" };
    const back = { id: "lee-back", date: ago(3), from: "lee" };
    const here = await device([named], [back], {}, [{ id: "kim-old", date: ago(5), from: "kim" }]);
    expect(here.people()).toEqual(["kim", "lee"]);
    await here.lists([named, back]);
    expect(here.people()).toEqual(["kim", "lee"]);
  });

  it("goes by the newest date among a sender's letters, not by the one that came last", async () => {
    const waits = { id: "kim-one", date: ago(4), from: "kim" };
    const dated = { id: "lee-dated", date: ago(3), arrivedAt: ago(9), from: "lee" };
    const late = { id: "lee-late", date: ago(8), arrivedAt: ago(1), from: "lee" };
    const here = await device([waits], [dated, late]);
    expect(here.people()).toEqual(["lee", "kim"]);
    await here.lists([dated, waits]);
    expect(here.people()).toEqual(["lee", "kim"]);
  });

  it("keeps the page's own order, whatever its times say", async () => {
    const page = [{ id: "share", date: ago(9) }, older, { id: "z-last", date: ago(7) }];
    const here = await device(page, [{ id: "back", date: ago(6) }]);
    expect(here.shown().filter((id) => id !== "back")).toEqual(page.map(({ id }) => id));
  });

  it("before a later page is read, one older than this page's last stands behind it", async () => {
    const here = await device([newer], [{ id: "far", date: ago(20) }, { id: "top", date: ago(0.5) }], { nextCursor: "n", total: 3 });
    expect(here.shown()).toEqual(["top", "a-newer", "far"]);
  });
});
