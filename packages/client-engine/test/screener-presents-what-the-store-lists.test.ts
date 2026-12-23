import type { EngineMessage, MutationOutcome, ScreenerWaitingWire } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  consentPartition,
  MemoryMirrorStore,
  ohboxView,
  OhmailEngine,
  presentationReader,
  screenerSegments,
  type EngineAdapter,
  type EntityReader,
  type SyncChange,
  type SyncResponse,
} from "../src/index.js";

/**
 * A SENDER THE STORE DOES NOT LIST AS WAITING IS NEVER PRESENTED AT THE GATE.
 *
 * The account wrote to a correspondent before their letter came, so the organizer admitted it and
 * the store keeps it in the INBOX; `GET /screener` lists only the real stranger. The client's
 * partition sees no rule for either and used to present both at the gate. It now reads the
 * store's page: the correspondent's letter presents in the Ohbox, the stranger's in the Screener.
 */

const NOW = new Date("2026-09-26T09:00:00.000Z");
const OWN = "me@home.test";
const PAL = "pal@friends.test";
const STRANGER = "new@stranger.test";
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function msg(id: string, over: Partial<EngineMessage>): EngineMessage {
  const date = over.date ?? ago(2);
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `Subject ${id}`, from: { name: null, address: "x@example.test" },
    to: [], cc: [], date, folder: "INBOX", snippet: "s", unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date, ...over,
  };
}

export const CORRESPONDENT_WORLD: EngineMessage[] = [
  msg("sent", { folder: "Sent" as EngineMessage["folder"], from: { name: null, address: OWN }, to: [{ name: null, address: PAL }], date: ago(72), unread: false }),
  msg("pal-letter", { folder: "INBOX", from: { name: "Pal", address: PAL } }),
  msg("stranger-letter", { folder: "ohmail/Screener", from: { name: null, address: STRANGER } }),
];

/** The store's answer for that world: the stranger alone, and the page is the whole queue. */
export const STRANGER_ONLY: ScreenerWaitingWire = {
  items: [{ messageId: "stranger-letter", address: STRANGER, name: null, receivedAt: ago(2), subject: "Subject stranger-letter", snippet: "s", mailboxId: "mb" }],
  nextCursor: null, total: 1, inFlight: [],
};

async function world(answer: ScreenerWaitingWire): Promise<OhmailEngine> {
  let sent = false;
  const adapter = {
    sync: async (): Promise<SyncResponse> => {
      const creates: SyncChange[] = sent ? [] : [
        { type: "mailbox", op: "create", id: "mb", seq: 1, updatedAt: NOW.toISOString(), entity: { id: "mb", address: OWN } },
        ...CORRESPONDENT_WORLD.map((m, i): SyncChange => ({ type: "message", op: "create", id: m.id, seq: i + 2, updatedAt: m.updatedAt, entity: m })),
      ];
      sent = true;
      return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "c", hasMore: false, serverTime: NOW.toISOString() };
    },
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    screenerWaiting: async () => answer,
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore(), now: () => NOW, storePolicy: { mode: "full" } });
  await engine.start();
  await engine.syncOnce();
  await engine.refreshScreenerWaiting();
  return engine;
}

const presented = (raw: EntityReader): EntityReader =>
  presentationReader(raw, consentPartition(raw, { now: NOW, ownAddresses: [OWN] }));
const ohboxIds = (pres: EntityReader): string[] => {
  const box = ohboxView(pres);
  return [...box.resurfaced, ...box.newForYou, ...box.previouslySeen].map((m) => m.id);
};

describe("the presentation agrees with the store's queue", () => {
  it("the correspondent's letter presents in the Ohbox, the stranger's in the Screener", async () => {
    const pres = presented((await world(STRANGER_ONLY)).read());

    expect(ohboxIds(pres), "the correspondent's letter is presented at the gate").toContain("pal-letter");
    expect(pres.get<EngineMessage>("message", "pal-letter")?.folder).toBe("INBOX");
    expect(screenerSegments(pres, NOW).waiting.map((w) => w.from.address)).toEqual([STRANGER]);
    expect(pres.get<EngineMessage>("message", "stranger-letter")?.folder).toBe("ohmail/Screener");
  });

  it("before the store answers, the device's own derivation stands and says so", async () => {
    const engine = new OhmailEngine({
      adapter: { sync: async () => ({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "c", hasMore: false, serverTime: NOW.toISOString() }) } as unknown as EngineAdapter,
      store: new MemoryMirrorStore(), now: () => NOW,
    });
    await engine.start();
    expect(screenerSegments(engine.read(), NOW).source).toBe("mirror");
  });

  it("gate mail of an unlisted sender stays at the gate past what the page speaks for", async () => {
    // The page is NOT the whole queue and its last row is newer than this held letter, so the
    // sender may be on a later page: the store has not answered for them.
    const partial: ScreenerWaitingWire = { ...STRANGER_ONLY, nextCursor: "more", total: 2 };
    const engine = await world(partial);
    const raw = engine.read();
    const pres = presented(raw);
    expect(pres.get<EngineMessage>("message", "stranger-letter")?.folder).toBe("ohmail/Screener");
    // …while the INBOX letter of a sender the page does not list is never held, page or no page.
    expect(pres.get<EngineMessage>("message", "pal-letter")?.folder).toBe("INBOX");
  });
});

it("keeps an arrival at the gate when the last queue read predates it", async () => {
  const store = new MemoryMirrorStore();
  let answer!: (page: ScreenerWaitingWire) => void;
  const pending = new Promise<ScreenerWaitingWire>((resolve) => { answer = resolve; });
  const engine = new OhmailEngine({
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "c", hasMore: false, serverTime: NOW.toISOString(),
      }),
      screenerWaiting: () => pending,
    } as unknown as EngineAdapter,
    store, now: () => NOW,
  });
  await engine.start();
  const refresh = engine.refreshScreenerWaiting();
  expect(ohboxIds(presented(engine.read()))).toEqual([]);
  const arrival = msg("new-arrival", {
    from: { name: null, address: STRANGER },
    folder: "ohmail/Screener",
  });
  await store.applyChanges([
    { type: "message", op: "create", id: arrival.id, seq: 1, updatedAt: arrival.updatedAt, entity: arrival },
  ]);
  answer({ items: [], inFlight: [], nextCursor: null, total: 0 });
  await refresh;

  const pres = presented(engine.read());
  expect(ohboxIds(pres)).toEqual([]);
  const screener = screenerSegments(pres, NOW);
  expect(screener.waiting.map((row) => row.id)).toEqual([arrival.id]);
  expect(screener.waitingTotal).toBe(1);
});

/**
 * FOR WHICH SENDERS, AND UP TO WHICH LETTER, HAS THE STORE ANSWERED? Mail of people the account knows can lie at the
 * gate on the mail server, and the store's queue is what says that they are not waiting. An answer once given
 * holds for the letters it was given about until the store is asked again, a reload included. The queue
 * comes in pages of two here: two strangers are newer than the known people's letters, one is older than all of them.
 */
describe("held mail of a known person", () => {
  const CLIENT = "claire@client.test";
  const FRIEND = "fatima@friend.test";
  const heldLetter = (id: string, address: string, hours: number): EngineMessage =>
    msg(id, { folder: "ohmail/Screener", from: { name: null, address }, date: ago(hours) });
  const row = (id: string, hours: number, address = `${id}@stranger.test`) =>
    ({ messageId: id, address, name: null, receivedAt: ago(hours), subject: id, snippet: "", mailboxId: "mb" });
  const strangers = [row("one", 1), row("two", 3), row("three", 900)];
  const letters = [
    heldLetter("invitation", CLIENT, 2), heldLetter("holidays", FRIEND, 700),
    ...strangers.map((r) => heldLetter(r.messageId, r.address, (NOW.getTime() - Date.parse(r.receivedAt)) / 3_600_000)),
  ];
  const KNOWN = ["holidays", "invitation"];

  function desk(store = new MemoryMirrorStore()) {
    let seq = 0;
    const server = {
      queue: [...strangers], refuse: false, asks: [] as Array<string | undefined>,
      nextOf: (at: number, size: number): string | null => (at + 2 < size ? String(at + 2) : null),
    };
    const pages: SyncChange[][] = [];
    const push = (...ms: EngineMessage[]) => pages.push(ms.map((m) => (
      { type: "message", op: "create", id: m.id, seq: ++seq, updatedAt: m.updatedAt, entity: m })));
    const adapter = {
      sync: async (): Promise<SyncResponse> => ({
        changes: { creates: pages.shift() ?? [], updates: [], moves: [], deletes: [] },
        cursor: `c${seq}`, hasMore: false, serverTime: NOW.toISOString(),
      }),
      mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
      fetchBody: async () => null,
      screenerWaiting: async ({ cursor }: { cursor?: string } = {}): Promise<ScreenerWaitingWire> => {
        server.asks.push(cursor);
        if (server.refuse) throw new Error("offline");
        const from = Number(cursor ?? 0);
        return {
          items: server.queue.slice(from, from + 2), inFlight: [], total: cursor === undefined ? server.queue.length : null,
          nextCursor: server.nextOf(from, server.queue.length),
        };
      },
    } as unknown as EngineAdapter;
    const quiet: Array<() => Promise<void>> = [];
    const rests: number[] = [];
    const engine = new OhmailEngine({
      adapter, store, now: () => NOW, storePolicy: { mode: "full" },
      // The quiet moment is the test's own: `rested` lets it pass.
      scheduleSentReplyCheck: (ms, run) => { rests.push(ms); quiet.push(run); return () => { quiet.splice(quiet.indexOf(run), 1); }; },
    });
    const rested = async () => { while (quiet.length > 0) await quiet.shift()!(); };
    return { engine, server, push, rested, rests };
  }
  const settle = () => new Promise((r) => { setTimeout(r, 5); });
  type Desk = ReturnType<typeof desk>;
  const drained = async ({ engine, rested }: Desk) => { await engine.syncOnce(); await settle(); await rested(); };
  const shown = ({ engine }: Desk) => {
    const pres = presentationReader(engine.read(), consentPartition(engine.read(), { now: NOW, ownAddresses: [OWN], dormancyDays: 365 }));
    return ohboxIds(pres).filter((id) => pres.get<EngineMessage>("message", id)!.from.address !== OWN).sort();
  };
  async function opened(): Promise<Desk> {
    const d = desk();
    d.push(...letters);
    await d.engine.start();
    await d.engine.refreshScreenerWaiting();
    await settle();
    return d;
  }

  it("stands in the Ohbox however far down the queue it lies, without anybody opening the Screener", async () => {
    const d = await opened();
    expect(shown(d)).toEqual(KNOWN);
    expect(d.server.asks, "one read of the first page and one of the page past it").toEqual([undefined, "2"]);
  });

  it("stays there while the mail server's own copy is moved to the Inbox, one letter after the other", async () => {
    const d = await opened();
    for (const letter of letters.slice(0, 2)) {
      d.push({ ...letter, folder: "INBOX" });
      await drained(d);
      expect(shown(d)).toEqual(KNOWN);
    }
  });

  it("stays there after a reload whose first answer is another one than the kept", async () => {
    // The next start of the page: the copy on the device is read a moment after the lists have asked.
    const disk = (await opened()).engine.store as MemoryMirrorStore;
    const again = desk(disk);
    again.server.queue = [row("one", 1), row("three", 900)];
    let read!: () => void;
    const reading = new Promise<void>((r) => { read = r; });
    const load = disk.load.bind(disk);
    const high = disk.maxSeq();
    let inMemory = false;
    disk.maxSeq = () => (inMemory ? high : 0);
    disk.load = async () => { await reading; await load(); inMemory = true; };
    const asked = again.engine.refreshScreenerWaiting();
    const started = again.engine.start();
    await settle();
    read();
    await Promise.all([asked, started]);
    // The second stranger is no longer listed: somebody let them in meanwhile.
    expect(shown(again)).toEqual([...KNOWN, "two"]);
  });

  it("stays there when it changes while the queue cannot be asked", async () => {
    const d = await opened();
    d.server.refuse = true;
    d.push(...letters.slice(0, 2).map((m) => ({ ...m, unread: false })));
    await drained(d);
    expect(shown(d)).toEqual(KNOWN);
  });

  it("speaks for no letter that came after the answer, whatever its date, unless the person has written there", async () => {
    const d = await opened();
    d.server.refuse = true;
    // From a sender let in before: newer, of the very same date, and older than the letter the answer was about.
    d.push(...[1, 700, 800].map((hours) => heldLetter(`since-${hours}`, FRIEND, hours)), heldLetter("unknown", "spam@stranger.test", 5));
    await drained(d);
    expect(shown(d)).toEqual(KNOWN);
    d.push(msg("mine", {
      folder: "Sent" as EngineMessage["folder"], from: { name: null, address: OWN }, to: [{ name: null, address: FRIEND }],
    }));
    await drained(d);
    expect(shown(d), "a letter of one's own says that the two know each other").toEqual([...KNOWN, "since-1", "since-700", "since-800"]);
    d.server.refuse = false;
    d.server.queue = [row("one", 1), row("since-1", 1, FRIEND), row("two", 3), row("unknown", 5, "spam@stranger.test"), row("three", 900)];
    await drained(d);
    expect(shown(d), "the store's own word goes over it").toEqual(["invitation"]);
  });

  it("knows nobody by a letter of one's own that names nobody", async () => {
    const d = await opened();
    d.server.refuse = true;
    d.push(heldLetter("nameless", "", 5), msg("blind", {
      folder: "Sent" as EngineMessage["folder"], from: { name: null, address: OWN }, to: [{ name: null, address: "" }],
    }));
    await drained(d);
    expect(shown(d)).toEqual(KNOWN);
  });

  it("follows two senders who trade places past the first page, the total as it was", async () => {
    const d = await opened();
    d.server.queue = [...strangers.slice(0, 2), row("holidays", 700, FRIEND)];
    await d.engine.refreshScreenerWaiting();
    await d.rested();
    expect(shown(d)).toEqual(["invitation", "three"]);
  });

  it("lets go of a later page's word once nothing held lies past the first page", async () => {
    const d = await opened();
    // The oldest stranger has a letter in the Inbox too: listed on the second page, it waits with them.
    d.push(msg("inbox-three", { from: { name: null, address: strangers[2]!.address }, date: ago(950) }));
    await drained(d);
    expect(shown(d)).toEqual(KNOWN);
    // Everything held past the first page is let in and moved, that stranger's too.
    d.server.queue = [...strangers.slice(0, 2), row("four", 960)];
    d.push({ ...letters[1]!, folder: "INBOX" }, { ...letters[4]!, folder: "INBOX" });
    await drained(d);
    expect(shown(d)).toEqual([...KNOWN, "inbox-three", "three"].sort());
  });

  it("reads the pages past the first once for a run of asks, never without end, and not for an engine that is gone", async () => {
    const d = await opened();
    d.server.asks.length = 0;
    for (let i = 0; i < 5; i++) await d.engine.refreshScreenerWaiting();
    await d.rested();
    expect(d.server.asks).toEqual([...Array(5).fill(undefined), "2"]);
    // Two cursors that name each other, over rows of one instant; then a queue that never ends.
    d.server.nextOf = (at) => (at === 2 ? "4" : "2");
    d.server.queue = [row("one", 1), row("two", 3), ...Array.from({ length: 8 }, (_, i) => row(`same-${i}`, 600))];
    d.server.asks.length = 0;
    await d.engine.refreshScreenerWaiting();
    await d.rested();
    expect(d.server.asks).toEqual([undefined, "2", "4"]);
    d.server.nextOf = (at) => String(at + 2);
    d.server.queue = [row("one", 1), row("two", 3), ...Array.from({ length: 200 }, (_, i) => row(`many-${i}`, 4 + i / 100))];
    d.server.asks.length = 0;
    await d.engine.refreshScreenerWaiting();
    await d.rested();
    expect(d.server.asks.length).toBeLessThanOrEqual(21);
    expect(shown(d), "what the read did not get to is not known").toEqual(["invitation"]);
    d.server.asks.length = 0;
    await d.engine.refreshScreenerWaiting();
    expect([d.rests[0], d.rests.at(-1)], "a read of many pages rests longer than one of one page").toEqual([1_500, 30_000]);
    d.engine.dispose();
    await d.rested();
    await d.engine.refreshScreenerWaiting();
    expect(d.server.asks).toEqual([undefined]);
  });
});
