import type { MessageDTO, MessageStateDTO, SnapshotResponse, SyncChange, SyncResponse } from "@ohmail/wire";
import { MemoryMirrorStore, ohboxView, parkedMessageIds, type SyncResponse as ClientSyncResponse } from "@ohmail/client-engine";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { count } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages, messageStates } from "@trafficflow/db/mail";
import { dbFor, syncService } from "@trafficflow/services/mail";
import { openLocalDb, type OpenLocalDb } from "../src/db.js";
import { ensureLocalWorld, type LocalWorld } from "../src/identity.js";
import { createCloudMirror as makeCloudMirror } from "../src/cloud-mirror.js";
import type { CloudAuth } from "../src/cloud-auth.js";
import { loopHold, STORE_TURN_MS } from "../src/loop-hold.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { pgliteOf } from "./_store-client.js";
import { idleSession } from "./fixtures/cloud-auth-double.js";
import { tearDown, tracked } from "./_teardown.js";

const mirrors: ReturnType<typeof makeCloudMirror>[] = [];
const createCloudMirror = tracked(makeCloudMirror, mirrors);

/**
 * A MIRROR PAGE TAKES TURNS, OF THE LOOP AND OF THE STORE. The page apply hands the event loop back
 * inside its transaction (`loop-hold.ts`), so a search relayed during a first fill is not frozen
 * behind a whole page of rows. And it hands the STORE back every `STORE_TURN_MS`: the store is one
 * connection, and a window's read asked during a large page waited for the page's commit, a quarter
 * of a minute on a large copy. Read through the transaction PGlite hands drizzle. A page that must
 * stay whole (one turn) still commits whole or not at all; a page in turns keeps its cursor until
 * its last turn, so a fault mid-page moves nothing on and the same page lands on the retry.
 */

/** One turn, as a page that must stay whole takes. */

const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAILBOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PAGE = 400;
const iso = (): string => new Date().toISOString();

const opens: OpenLocalDb[] = [];
const dirs: string[] = [];
afterEach(() => tearDown({ stop: [mirrors], close: opens, remove: dirs }));

async function standUp(): Promise<{ opened: OpenLocalDb; world: LocalWorld; cursorPath: string }> {
  const dataDir = await freshDataDir("ohmail-page-turns-");
  dirs.push(dataDir);
  const opened = await openLocalDb(dataDir);
  opens.push(opened);
  const world = await ensureLocalWorld(opened.db, { address: "me@ohmail.test", now: new Date() });
  return { opened, world, cursorPath: join(dataDir, "cloud-cursor.json") };
}

function dto(id: string, i: number): MessageDTO {
  return {
    id, accountId: ACCOUNT, mailboxId: MAILBOX, threadId: null, messageIdHeader: `<${id}@x.test>`,
    subject: `Message ${i} about herons`, from: { name: null, address: `sender${i % 7}@birds.test` },
    to: [{ name: null, address: "me@ohmail.test" }], cc: [], arrivedAt: iso(), date: iso(), folder: "INBOX",
    snippet: "lorem ipsum dolor sit amet ".repeat(5), unread: i % 3 === 0, lastReadAt: null,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: iso(),
  };
}

function bigPage(letters: number = PAGE): SyncResponse {
  const creates: SyncChange[] = Array.from({ length: letters }, (_, i) => {
    const id = randomUUID();
    return { type: "message", op: "create", id, seq: i + 1, updatedAt: iso(), entity: dto(id, i) };
  });
  return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "c-end", hasMore: false, serverTime: iso() };
}

const EMPTY_SNAPSHOT: SnapshotResponse = { asOfSeq: 0, changes: [], nextCursor: null, window: { days: 90, minRows: 500 } };

function fakeAuth(feed: SyncResponse | Record<string, SyncResponse>): CloudAuth {
  const pages: Record<string, SyncResponse> = "changes" in feed ? { "0": feed as SyncResponse } : feed;
  const json = (v: unknown): Response =>
    new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  const empty: SyncResponse = { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "c-end", hasMore: false, serverTime: iso() };
  return {
    authedFetch: async (path: string) => {
      if (path.startsWith("/mailboxes")) return json(mailboxList([hostedMailbox(MAILBOX, "me@ohmail.test")]));
      if (path.startsWith("/sync/snapshot")) return json(EMPTY_SNAPSHOT);
      if (path.startsWith("/sync") && new URLSearchParams(path.split("?")[1] ?? "").get("types") === "rule") return json(empty);
      if (path.startsWith("/sync")) return json(pages[new URLSearchParams(path.split("?")[1] ?? "").get("since") ?? "0"] ?? empty);
      if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
      return new Response("not found", { status: 404 });
    },
    currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
    sealState: () => ({ sealed: true, reason: null }),
    ...idleSession,
  };
}

interface TxClient { query: (...a: unknown[]) => Promise<unknown> }
type Pglite = { transaction: <T>(cb: (tx: TxClient) => Promise<T>) => Promise<T> };
const MESSAGE_INSERT = /^insert into "messages"/i;

function storeClock() {
  let time = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => time);
  return { spend: (ms = STORE_TURN_MS) => { time += ms; }, restore: () => clock.mockRestore() };
}

/**
 * THE TRANSACTION PGLITE HANDS DRIZZLE, WATCHED: loop turns counted between BEGIN and COMMIT of the
 * transaction that inserts messages, and — when `failAt` is set — that many-th message insert
 * thrown THROUGH that transaction, the connection a real fault would come from.
 */
function watchPageTransactions(opened: OpenLocalDb, failAt: number | null, beforeQuery?: (sql: string) => void) {
  const client = pgliteOf(opened.db) as unknown as Pglite;
  type Mark = { entry: number; firstInsert: number; lastInsert: number; returned: number; committed: number };
  const seen = { pages: 0, turnsInside: [] as number[], turnsBeforeFault: null as number | null, faults: 0, marks: [] as Mark[] };
  let turns = 0;
  let ticking = true;
  const tick = (): void => { turns++; if (ticking) setImmediate(tick); };
  setImmediate(tick);
  let inserts = 0;
  const original = client.transaction.bind(client);
  client.transaction = async <T>(cb: (tx: TxClient) => Promise<T>): Promise<T> => {
    const mark: Mark = { entry: -1, firstInsert: -1, lastInsert: -1, returned: -1, committed: -1 };
    const out = await original(async (tx: TxClient) => {
      mark.entry = turns;
      const query = tx.query.bind(tx);
      const watchedQuery = async (...args: unknown[]): Promise<unknown> => {
        if (typeof args[0] === "string") beforeQuery?.(args[0]);
        if (typeof args[0] === "string" && MESSAGE_INSERT.test(args[0])) {
          if (mark.firstInsert < 0) mark.firstInsert = turns;
          mark.lastInsert = turns;
          inserts++;
          if (failAt !== null && inserts === failAt) {
            seen.faults++;
            seen.turnsBeforeFault = turns - mark.entry;
            throw new Error("injected fault mid-page");
          }
        }
        return query(...args);
      };
      const r = await cb(new Proxy(tx, { get: (t, p) => (p === "query" ? watchedQuery : Reflect.get(t, p)) }));
      mark.returned = turns;
      return r;
    });
    mark.committed = turns;
    if (mark.firstInsert >= 0) {
      seen.pages++;
      seen.turnsInside.push(mark.returned - mark.entry);
      seen.marks.push(mark);
    }
    return out;
  };
  return { seen, stop: (): void => { ticking = false; client.transaction = original; } };
}

const messageCount = async (opened: OpenLocalDb): Promise<number> =>
  (await opened.db.select({ n: count() }).from(messages))[0]!.n;

async function readOhbox(opened: OpenLocalDb, world: LocalWorld, id: string) {
  const store = new MemoryMirrorStore();
  await store.load();
  const feed = await syncService.getChanges({
    db: dbFor(opened.db, world.accountId), accountId: world.accountId, userId: world.userId,
    now: () => new Date(), sessionId: null, requestId: "", ip: "", userAgent: undefined, origin: undefined,
  }, { since: "0" });
  await store.applyResponse(feed as unknown as ClientSyncResponse);
  const { resurfaced, newForYou, previouslySeen } = ohboxView(store);
  return {
    visible: [...resurfaced, ...newForYou, ...previouslySeen].some((row) => row.id === id),
    parked: parkedMessageIds(store).has(id),
  };
}

function parkLetter(page: SyncResponse, id: string): SyncChange {
  const state: MessageStateDTO = {
    messageId: id, state: "bubbled_up", bubbleUpAt: new Date(Date.now() + 86_400_000).toISOString(),
    setAt: iso(), updatedAt: iso(),
  };
  const letter = page.changes.creates.find((change) => change.type === "message" && change.id === id)!;
  letter.entity = { ...(letter.entity as MessageDTO), triage: state };
  const change: SyncChange = { type: "message_state", id: randomUUID(), op: "update", seq: page.changes.creates.length + 1, updatedAt: iso(), entity: state };
  page.changes.updates.push(change);
  return change;
}

describe("loopHold", () => {
  it("yields at the first checkpoint, then once per spent budget, and never before", async () => {
    let now = 0;
    const hold = loopHold(20, () => now);
    const order: string[] = [];
    setImmediate(() => order.push("turn 1"));
    await hold();
    order.push("first");
    setImmediate(() => order.push("turn 2"));
    now = 19;
    await hold();
    order.push("under budget");
    now = 20;
    await hold();
    order.push("spent");
    expect(order).toEqual(["turn 1", "first", "under budget", "turn 2", "spent"]);
  });
});

describe("a mirror page within the default store budget is one transaction", () => {
  it(`a page of ${PAGE} messages turns the loop between its BEGIN and COMMIT, and lands whole`, { timeout: 30_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const clock = storeClock();
    let spent = false;
    const watch = watchPageTransactions(opened, null, (sql) => {
      if (!spent && MESSAGE_INSERT.test(sql)) {
        clock.spend(25);
        spent = true;
      }
    });
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(bigPage()), cursorPath, now: () => new Date() });
    try {
      await mirror.pullOnce();
    } finally {
      watch.stop();
      clock.restore();
    }
    expect(watch.seen.pages, "the page was one transaction").toBe(1);
    expect(watch.seen.turnsInside[0], "the loop turned inside the page transaction").toBeGreaterThanOrEqual(2);
    const [mark] = watch.seen.marks;
    expect(mark!.lastInsert - mark!.firstInsert, "the loop turned between letters").toBeGreaterThanOrEqual(1);
    expect(await messageCount(opened)).toBe(PAGE);
  });

  it("the page's parse, its last change and its commit are each a stretch of their own", { timeout: 30_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const small = (from: number, cursor: string, hasMore: boolean): SyncResponse => {
      const creates: SyncChange[] = Array.from({ length: 3 }, (_, k) => {
        const id = randomUUID();
        return { type: "message", op: "create", id, seq: from + k, updatedAt: iso(), entity: dto(id, from + k) };
      });
      return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor, hasMore, serverTime: iso() };
    };
    const watch = watchPageTransactions(opened, null);
    const clock = storeClock();
    const mirror = createCloudMirror({
      db: opened.db, world, auth: fakeAuth({ "0": small(1, "c-1", true), "c-1": small(4, "c-end", false) }),
      cursorPath, now: () => new Date(),
    });
    try {
      await mirror.pullOnce();
    } finally {
      watch.stop();
      clock.restore();
    }
    const [one, two] = watch.seen.marks;
    expect(watch.seen.marks.length, "two page transactions").toBe(2);
    expect(one!.firstInsert - one!.entry, "the first checkpoint turns the loop").toBeGreaterThanOrEqual(1);
    expect(one!.returned - one!.lastInsert, "the last change and the commit are apart").toBeGreaterThanOrEqual(1);
    expect(two!.entry - one!.committed, "the commit and what follows it are apart").toBeGreaterThanOrEqual(1);
    expect(await messageCount(opened)).toBe(6);
  });

  it("a fault after a turn leaves no row of the page, and the same page lands whole on the retry", { timeout: 30_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const page = bigPage();
    const before = await messageCount(opened);
    const watch = watchPageTransactions(opened, PAGE - 20);
    const clock = storeClock();
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(page), cursorPath, now: () => new Date() });
    let refused: unknown = null;
    try {
      await mirror.pullOnce();
    } catch (err) {
      refused = err;
    } finally {
      watch.stop();
      clock.restore();
    }
    expect(watch.seen.faults, "the fault fired through the page's own transaction").toBe(1);
    expect(watch.seen.turnsBeforeFault, "the loop had turned inside the page before the fault").toBeGreaterThanOrEqual(1);
    expect(String(refused)).toMatch(/injected fault mid-page/);
    expect(await messageCount(opened), "no row of the refused page is in the mirror").toBe(before);
    // The positive control: the page itself is sound.
    await mirror.pullOnce();
    expect(await messageCount(opened)).toBe(before + PAGE);
  });
});

/** The feed position the mirror has committed, `"0"` before its first page. */
function committedCursor(cursorPath: string): string {
  if (!existsSync(cursorPath)) return "0";
  const sync = (JSON.parse(readFileSync(cursorPath, "utf8")) as { sync?: unknown }).sync;
  return typeof sync === "string" && sync !== "" ? sync : "0";
}

/** Enough letters for many turns, few enough that a turn a letter stays quick. */
const TURNED = 120;

describe("a mirror page gives the store back in turns", () => {
  it("production's turn is a quarter of a second at most", () => {
    expect(STORE_TURN_MS).toBeGreaterThan(0);
    expect(STORE_TURN_MS).toBeLessThanOrEqual(250);
  });

  it("a read asked while a page lands is answered before the page ends", { timeout: 60_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const client = pgliteOf(opened.db) as unknown as Pglite;
    const page = bigPage(TURNED);
    parkLetter(page, page.changes.creates[0]!.id);
    // The window's read: asked the moment the page's first letter is written, on the store's one connection.
    const read: { pending?: Promise<[number, { n: number }[]]> } = {};
    let pageEnded = false;
    let answeredDuringPage = false;
    const clock = storeClock();
    const original = client.transaction.bind(client);
    client.transaction = <T>(cb: (tx: TxClient) => Promise<T>): Promise<T> => original(async (tx: TxClient) => {
      const query = tx.query.bind(tx);
      const watched = async (...args: unknown[]): Promise<unknown> => {
        const out = await query(...args);
        if (!read.pending && typeof args[0] === "string" && MESSAGE_INSERT.test(args[0])) {
          clock.spend();
          read.pending = Promise.all([messageCount(opened), opened.db.select({ n: count() }).from(messageStates)])
            .then((result) => { answeredDuringPage = !pageEnded; return result; });
        }
        return out;
      };
      return cb(new Proxy(tx, { get: (t, p) => (p === "query" ? watched : Reflect.get(t, p)) }));
    });
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(page), cursorPath });
    try {
      await mirror.pullOnce();
      pageEnded = true;
    } finally {
      client.transaction = original;
      clock.restore();
    }
    expect(read.pending, "the page wrote a letter").toBeDefined();
    const [seen, states] = await read.pending!;
    expect(answeredDuringPage, "the read waited for the whole page").toBe(true);
    expect(seen, "the read saw the letters of the turns before it").toBeGreaterThanOrEqual(1);
    expect(seen, "the read was answered only once the whole page had landed").toBeLessThan(TURNED);
    expect(states[0]!.n, "the first letter's parking state landed in the same turn").toBe(1);
    expect(await messageCount(opened), "the page landed whole").toBe(TURNED);
  });

  it("a quit asked while a page lands waits for a turn, not the page, and the next launch lands it", { timeout: 60_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const client = pgliteOf(opened.db) as unknown as Pglite;
    const page = bigPage(TURNED);
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(page), cursorPath, now: () => new Date(), storeTurnMs: 0 });
    // The quit: asked the moment the page's first letter is written, and what the copy held once it had left.
    let left: Promise<number> | null = null;
    const original = client.transaction.bind(client);
    client.transaction = <T>(cb: (tx: TxClient) => Promise<T>): Promise<T> => original(async (tx: TxClient) => {
      const query = tx.query.bind(tx);
      const watched = async (...args: unknown[]): Promise<unknown> => {
        const out = await query(...args);
        if (left === null && typeof args[0] === "string" && MESSAGE_INSERT.test(args[0])) {
          left = mirror.stop().then(() => messageCount(opened));
        }
        return out;
      };
      return cb(new Proxy(tx, { get: (t, p) => (p === "query" ? watched : Reflect.get(t, p)) }));
    });
    try {
      await mirror.pullOnce().catch(() => undefined);
    } finally {
      client.transaction = original;
    }
    expect(left, "the page wrote a letter").not.toBeNull();
    const held = await left!;
    expect(held, "the turn the quit was asked in landed").toBeGreaterThanOrEqual(1);
    expect(held, "the quit waited for the whole page").toBeLessThan(TURNED);
    expect(committedCursor(cursorPath), "the cursor moved past a page that did not land").toBe("0");
    // The next launch asks for the same page, and its letters land once each.
    const next = createCloudMirror({ db: opened.db, world, auth: fakeAuth(page), cursorPath, now: () => new Date() });
    await next.pullOnce();
    expect(await messageCount(opened)).toBe(TURNED);
    expect(committedCursor(cursorPath)).toBe("c-end");
  });

  it("a fault mid-page moves the cursor nowhere, and the same page lands whole on the retry", { timeout: 60_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const before = await messageCount(opened);
    const clock = storeClock();
    const watch = watchPageTransactions(opened, TURNED - 20, (sql) => {
      if (MESSAGE_INSERT.test(sql)) clock.spend();
    });
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(bigPage(TURNED)), cursorPath, now: () => new Date() });
    let refused: unknown = null;
    try {
      await mirror.pullOnce();
    } catch (err) {
      refused = err;
    } finally {
      watch.stop();
      clock.restore();
    }
    expect(watch.seen.faults, "the fault fired through a turn's own transaction").toBe(1);
    expect(String(refused)).toMatch(/injected fault mid-page/);
    // The turns before the fault are the account's own letters and stay; the faulted turn left nothing.
    expect(await messageCount(opened), "the letters of the turns before the fault").toBe(before + TURNED - 21);
    expect(committedCursor(cursorPath), "the cursor moved past a page that did not land").toBe("0");
    // The same page is asked for again, and its letters land once each.
    await mirror.pullOnce();
    expect(await messageCount(opened)).toBe(before + TURNED);
    expect(committedCursor(cursorPath)).toBe("c-end");
  });

  it("a failed state write keeps its new letter out of the desktop Ohbox until retry", { timeout: 60_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const page = bigPage(1);
    const { id } = page.changes.creates[0]!;
    parkLetter(page, id);
    const clock = storeClock();
    const watch = watchPageTransactions(opened, null, (sql) => {
      if (MESSAGE_INSERT.test(sql)) clock.spend();
      if (/^insert into "message_states"/i.test(sql)) throw new Error("injected state write failure");
    });
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(page), cursorPath });
    try {
      await expect(mirror.pullOnce()).rejects.toThrow("injected state write failure");
    } finally {
      watch.stop();
      clock.restore();
    }
    const refused = await readOhbox(opened, world, id);
    expect(committedCursor(cursorPath)).toBe("0");
    await mirror.pullOnce();
    expect(await readOhbox(opened, world, id)).toEqual({ visible: false, parked: true });
    expect(refused).toEqual({ visible: false, parked: false });
  });

  it("a failed letter deletion keeps the letter parked even when the page clears its state", { timeout: 60_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const first = { ...bigPage(1), cursor: "c-parked" };
    const { id } = first.changes.creates[0]!;
    const state = parkLetter(first, id);
    const second = bigPage(0);
    second.changes.deletes.push(
      { type: "message_state", id: state.id, op: "delete", seq: 3, updatedAt: iso() },
      { type: "message", id, op: "delete", seq: 4, updatedAt: iso() },
    );
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth({ "0": first, "c-parked": second }), cursorPath });
    await mirror.pullOnce();
    expect(await readOhbox(opened, world, id)).toEqual({ visible: false, parked: true });

    const clock = storeClock();
    const watch = watchPageTransactions(opened, null, (sql) => {
      if (/^delete from "message_states"/i.test(sql)) clock.spend();
      if (/^delete from "messages"/i.test(sql)) throw new Error("injected letter deletion failure");
    });
    try {
      await expect(mirror.pullOnce()).rejects.toThrow("injected letter deletion failure");
    } finally {
      watch.stop();
      clock.restore();
    }
    const refused = await readOhbox(opened, world, id);
    expect(committedCursor(cursorPath)).toBe("c-parked");
    await mirror.pullOnce();
    expect(await readOhbox(opened, world, id)).toEqual({ visible: false, parked: false });
    expect(refused).toEqual({ visible: false, parked: true });
  });

  it("a fault in a second change to the same letter rolls back the first change at the default budget", { timeout: 60_000 }, async () => {
    const { opened, world, cursorPath } = await standUp();
    const page = bigPage(2);
    const letter = page.changes.creates[1]!;
    page.changes.updates.push({ ...letter, op: "update", seq: 3 });
    const clock = storeClock();
    const watch = watchPageTransactions(opened, 3, (sql) => {
      if (MESSAGE_INSERT.test(sql)) clock.spend();
    });
    const mirror = createCloudMirror({ db: opened.db, world, auth: fakeAuth(page), cursorPath });
    try {
      await expect(mirror.pullOnce()).rejects.toThrow("injected fault mid-page");
    } finally {
      watch.stop();
      clock.restore();
    }
    expect(committedCursor(cursorPath)).toBe("0");
    const refused = await opened.db.select({ id: messages.id }).from(messages);
    await mirror.pullOnce();
    expect(await messageCount(opened)).toBe(2);
    expect(committedCursor(cursorPath)).toBe("c-end");
    expect(refused).toEqual([{ id: page.changes.creates[0]!.id }]);
  });
});
