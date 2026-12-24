/**
 * UNDO SEND: a send pressed with an undo window is written to the outbox at once and stays there until the window
 * is over. Inside it Undo takes it back with nothing sent, and the server is asked to refuse its key; after it the
 * send goes exactly once. A restart inside the window loses nothing and sends once while the press is recent; a send
 * left there longer asks before it goes. Each case runs on both device stores the outbox is kept in: IndexedDB (the
 * web and the desktop window) and SQLite (the phone).
 */
import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  IndexedDbMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  OUTBOX_TYPE,
  OUTBOX_WITHDRAWN_CODE,
  SEND_ASKS_AFTER_MS,
  SqlMirrorStore,
  type MirrorStore,
} from "@ohmail/client-engine";
import { sqlWorld } from "./helpers/node-sql-executor.js";

const WINDOW_MS = 5_000;
const START_AT = Date.parse("2026-12-02T09:00:00.000Z");

const letter = (id: string) => ({
  id,
  accountId: "acct",
  mailboxId: "mb-1",
  threadId: null,
  messageIdHeader: `<${id}@fake.test>`,
  subject: "Glaze delivery",
  from: { name: "Giulia", address: "giulia@fake.test" },
  to: [],
  cc: [],
  date: new Date(START_AT).toISOString(),
  folder: "INBOX",
  snippet: "",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false,
    category: null,
    no_ai: false,
    no_forward: false,
    no_kb: false,
    priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: new Date(START_AT).toISOString(),
});

const SEND = {
  kind: "mail_send",
  inReplyTo: "m-1",
  body: "Thursday before noon is good.",
  subject: "Re: Glaze delivery",
  mailboxId: "mb-1",
  to: [{ name: "Giulia", address: "giulia@fake.test" }],
} as unknown as EngineMutation;

/**
 * A mail server that counts what it delivers, by Idempotency-Key, and what it was asked about a Cancel. A Cancel of
 * a key nothing was sent under leaves that key refused: a send that arrives under it later is answered withdrawn.
 */
function server() {
  const delivered: string[] = [];
  const reserved = new Set<string>();
  const refused = new Set<string>();
  const withdrawAsked: string[] = [];
  const net = { offline: false };
  const adapter = {
    sync: async () => {
      if (net.offline)
        throw new MutationRejectedError("network failure", { code: "network", retryable: true });
      return {
        changes: {
          creates: [
            {
              type: "message",
              id: "m-1",
              seq: 1,
              updatedAt: new Date(START_AT).toISOString(),
              entity: letter("m-1"),
            },
          ],
          updates: [],
          moves: [],
          deletes: [],
        },
        cursor: "1",
        hasMore: false,
        serverTime: new Date(START_AT).toISOString(),
      };
    },
    fetchBody: async () => null,
    withdrawSend: async (key: string) => {
      withdrawAsked.push(key);
      if (net.offline) return { outcome: "unreachable" as const };
      if (reserved.has(key)) {
        return { outcome: "already_sent" as const, firstSend: { status: "sent", at: new Date(START_AT).toISOString() } };
      }
      refused.add(key);
      return { outcome: "withdrawn" as const };
    },
    mutate: async (m: EngineMutation, o: { idempotencyKey: string }) => {
      if (net.offline)
        throw new MutationRejectedError("network failure", { code: "network", retryable: true });
      if (m.kind !== "mail_send") return { changes: [], seq: null };
      if (refused.has(o.idempotencyKey)) {
        throw new MutationRejectedError("This send was cancelled before it left.", {
          status: 409,
          code: OUTBOX_WITHDRAWN_CODE,
          retryable: false,
        });
      }
      // The server's own rule: one delivery per key, a replay answered from the first.
      if (reserved.has(o.idempotencyKey)) {
        return { changes: [], seq: null, firstSend: { status: "sent", at: new Date(START_AT).toISOString() } };
      }
      reserved.add(o.idempotencyKey);
      delivered.push(o.idempotencyKey);
      return { changes: [], seq: null };
    },
  };
  return { adapter, delivered, withdrawAsked, refused, net };
}

interface Disk {
  readonly name: string;
  /** A store over the same disk: a second call is the next start of the app. */
  open(): MirrorStore & { load(): Promise<void>; close(): void };
}

const DISKS: readonly (() => Disk)[] = [
  () => {
    const factory = new IDBFactory();
    return {
      name: "IndexedDB",
      open: () => new IndexedDbMirrorStore({ owner: "acct-undo", factory, notices: () => null }) as never,
    };
  },
  () => {
    const world = sqlWorld();
    return {
      name: "SQLite",
      open: () => new SqlMirrorStore({ owner: "origin|acct-undo", open: world.open }) as never,
    };
  },
];

/** One running app over the disk, its clock in the test's hand. */
async function start(disk: Disk, srv: ReturnType<typeof server>, clock: { now: number }) {
  const store = disk.open();
  await store.load();
  const engine = new OhmailEngine({
    adapter: srv.adapter as never,
    store,
    now: () => new Date(clock.now),
  } as never);
  engine.restoreOutbox();
  await engine.syncOnce().catch(() => undefined);
  return { store, engine };
}

const rowsOf = (store: MirrorStore) =>
  store
    .entries<{ key: string; withdrawn?: boolean; withdrawOwed?: boolean }>(OUTBOX_TYPE)
    .map((e) => e.entity);

/** The sends this engine lists as waiting for the person's word. */
const asking = (engine: OhmailEngine): string[] =>
  engine
    .waitingSends()
    .filter((w) => w.asks === true)
    .map((w) => w.key);

for (const disk of DISKS) {
  describe(`undo send on ${disk().name}`, () => {
    it("holds the send on disk through the window: no flush, drive or retry puts it on the wire", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      const pressed = await engine.mutate(SEND, { key: "k-held", undoMs: WINDOW_MS });
      expect(pressed.status).toBe("queued");
      expect(pressed.undoUntil).toBe(START_AT + WINDOW_MS);
      expect(rowsOf(store).map((r) => r.key)).toEqual(["k-held"]);

      clock.now = START_AT + WINDOW_MS - 1;
      const flushed = await engine.flushPending();
      expect(flushed.filter((r) => r.key === "k-held").map((r) => r.status)).toEqual(["queued"]);
      await engine.syncOnce();
      await engine.retryQueued(pressed.id);
      expect(srv.delivered).toEqual([]);
      store.close();
    });

    it("starts the five seconds once at paint, even when the original deadline has passed", async () => {
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(disk(), srv, clock);
      const pressed = await engine.mutate(SEND, { undoMs: WINDOW_MS, undoAfterPaint: true });
      clock.now += WINDOW_MS * 2;
      await engine.flushPending();
      await engine.syncOnce();
      await engine.retryQueued(pressed.id);
      expect(srv.delivered).toEqual([]);
      engine.startUndoWindow(pressed.key);
      clock.now += WINDOW_MS - 1;
      await engine.flushPending();
      expect(srv.delivered).toEqual([]);
      engine.startUndoWindow(pressed.key);
      clock.now += 1;
      await engine.flushPending();
      await engine.syncOnce();
      expect(srv.delivered).toEqual([pressed.key]);
      store.close();
    });

    it("sends exactly once after the window", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-once", undoMs: WINDOW_MS });
      clock.now = START_AT + WINDOW_MS;
      const first = await engine.flushPending();
      expect(first.find((r) => r.key === "k-once")?.status).toBe("confirmed");
      await engine.flushPending();
      await engine.syncOnce();
      expect(srv.delivered).toEqual(["k-once"]);
      store.close();
    });

    it("the clock back an hour within the Undo seconds sends the letter once and only once", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-back", undoMs: WINDOW_MS });
      // The device clock jumps back an hour while the window is still open.
      clock.now -= 60 * 60 * 1000;
      const first = await engine.flushPending();
      expect(first.find((r) => r.key === "k-back")?.status).toBe("confirmed");
      await engine.flushPending();
      await engine.syncOnce();
      expect(srv.delivered).toEqual(["k-back"]);
      store.close();
    });

    it("without a clock change nothing leaves a millisecond before the window's end, and Undo takes the letter back", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-steady", undoMs: WINDOW_MS });
      clock.now = START_AT + WINDOW_MS - 1;
      const waiting = await engine.flushPending();
      expect(waiting.find((r) => r.key === "k-steady")?.status).toBe("queued");
      expect(srv.delivered).toEqual([]);
      expect(await engine.withdrawQueued("k-steady")).toBe("withdrawn");
      clock.now = START_AT + WINDOW_MS + 1;
      await engine.flushPending();
      await engine.syncOnce();
      expect(srv.delivered).toEqual([]);
      store.close();
    });

    it("the clock back two seconds inside the window still sends the letter once", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-small-back", undoMs: WINDOW_MS });
      // A short backward jump: the window now has more left than the longest window there is.
      clock.now -= 2_000;
      const first = await engine.flushPending();
      expect(first.find((r) => r.key === "k-small-back")?.status).toBe("confirmed");
      await engine.flushPending();
      await engine.syncOnce();
      expect(srv.delivered).toEqual(["k-small-back"]);
      store.close();
    });

    it("the clock stepped back a moment after the press holds the window, and Undo still takes the letter back", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-step-undo", undoMs: WINDOW_MS });
      await engine.mutate(SEND, { key: "k-step-send", undoMs: WINDOW_MS });
      // A small correction of the device clock, not a jump.
      clock.now -= 200;
      const waiting = await engine.flushPending();
      expect(waiting.filter((r) => r.key.startsWith("k-step")).map((r) => r.status)).toEqual(["queued", "queued"]);
      expect(srv.delivered).toEqual([]);
      expect(await engine.withdrawQueued("k-step-undo")).toBe("withdrawn");
      clock.now = START_AT + WINDOW_MS;
      await engine.flushPending();
      await engine.flushPending();
      await engine.syncOnce();
      expect(srv.delivered).toEqual(["k-step-send"]);
      store.close();
    });

    it("Undo inside the window sends nothing, now or at any later start, and has the server refuse its key", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);

      await first.engine.mutate(SEND, { key: "k-undone", undoMs: WINDOW_MS });
      clock.now = START_AT + 2_000;
      expect(await first.engine.withdrawQueued("k-undone")).toBe("withdrawn");
      // The Undo is answered by the mark. The server is asked after it, and once it has answered nothing is owed.
      await vi.waitFor(() => {
        expect(srv.withdrawAsked).toEqual(["k-undone"]);
        expect(rowsOf(first.store).map((r) => [r.withdrawn, r.withdrawOwed === true])).toEqual([[true, false]]);
      });
      expect([...srv.refused]).toEqual(["k-undone"]);

      clock.now = START_AT + 60_000;
      await first.engine.flushPending();
      await first.engine.syncOnce();
      expect(srv.delivered).toEqual([]);
      first.store.close();

      const next = await start(d, srv, clock);
      await next.engine.flushPending();
      await next.engine.syncOnce();
      expect(srv.delivered).toEqual([]);
      expect(rowsOf(next.store).filter((r) => r.withdrawn !== true)).toEqual([]);
      next.store.close();
    });

    it("Send, Undo, Send in quick succession delivers the second press once and the first never", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-first", undoMs: WINDOW_MS });
      const undo = engine.withdrawQueued("k-first");
      const again = engine.mutate(SEND, { key: "k-second", undoMs: WINDOW_MS });
      expect(await undo).toBe("withdrawn");
      expect((await again).status).toBe("queued");

      clock.now = START_AT + WINDOW_MS + 1;
      await engine.flushPending();
      await engine.flushPending();
      expect(srv.delivered).toEqual(["k-second"]);
      store.close();
    });

    it("a press that ends the window early sends at once, and only once", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-left", undoMs: WINDOW_MS });
      clock.now = START_AT + 1_000;
      expect(engine.endUndoWindow("k-left")).toBe(true);
      await engine.flushPending();
      clock.now = START_AT + WINDOW_MS + 1;
      await engine.flushPending();
      expect(srv.delivered).toEqual(["k-left"]);
      // The window is over: Undo no longer takes back what has gone.
      expect(await engine.withdrawQueued("k-left")).not.toBe("withdrawn");
      store.close();
    });

    it.each([WINDOW_MS, WINDOW_MS / 2])("a clock moved back cannot extend the original %i ms Undo window", async (duration) => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);
      if (SEND.kind !== "mail_send") throw new Error("Expected a send");
      await first.engine.mutate({ ...SEND, inReplyTo: null }, { key: "clock", undoMs: duration });
      first.store.close();

      clock.now -= 60_000;
      const next = await start(d, srv, clock);
      try {
        expect(srv.delivered).toEqual([]);
        expect(next.engine.pendingMutations()[0]?.undoUntil).toBe(clock.now + duration);
        clock.now += duration;
        await next.engine.flushPending();
        expect(srv.delivered).toEqual(["clock"]);
      } finally {
        next.store.close();
      }
    });

    it("a restart inside the window keeps the message and the next start sends it once", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);

      await first.engine.mutate(SEND, { key: "k-reload", undoMs: WINDOW_MS });
      // The tab is reloaded two seconds in: nothing has left, and the row is on disk.
      clock.now = START_AT + 2_000;
      expect(srv.delivered).toEqual([]);
      first.store.close();

      const next = await start(d, srv, clock);
      await next.engine.flushPending();
      await next.engine.syncOnce();
      expect(srv.delivered).toEqual(["k-reload"]);

      // The old session's timer firing late, and one more start, deliver nothing more.
      await first.engine.flushPending().catch(() => undefined);
      next.store.close();
      const third = await start(d, srv, clock);
      await third.engine.flushPending();
      await third.engine.syncOnce();
      expect(srv.delivered).toEqual(["k-reload"]);
      third.store.close();
    });

    it("offline when the window ends: the send waits, and goes once when the connection is back", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-offline", undoMs: WINDOW_MS });
      srv.net.offline = true;
      clock.now = START_AT + WINDOW_MS;
      const waiting = await engine.flushPending();
      expect(waiting.find((r) => r.key === "k-offline")?.status).toBe("queued");
      expect(rowsOf(store).map((r) => r.key)).toEqual(["k-offline"]);

      srv.net.offline = false;
      clock.now = START_AT + WINDOW_MS + 90_000;
      await engine.flushPending();
      await engine.flushPending();
      expect(srv.delivered).toEqual(["k-offline"]);
      store.close();
    });

    it("Undo while offline, inside the window, takes the send back without the server", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      // Undo is pressed as soon as the send is on disk, which is what the press waits for.
      let onDisk = (): void => undefined;
      const durable = new Promise<void>((done) => {
        onDisk = done;
      });
      const pressed = engine.mutate(SEND, { key: "k-offline-undo", undoMs: WINDOW_MS, onDurable: onDisk });
      srv.net.offline = true;
      const settled: string[] = [];
      void pressed.then((r) => settled.push(r.status));
      await durable;
      expect(await engine.withdrawQueued("k-offline-undo")).toBe("withdrawn");
      expect(settled).toEqual(["queued"]);
      // The server could not be asked: the Undo stands, and the question stays owed on the row.
      await vi.waitFor(() => {
        expect(srv.withdrawAsked).toEqual(["k-offline-undo"]);
        expect(rowsOf(store).map((r) => [r.withdrawn, r.withdrawOwed])).toEqual([[true, true]]);
      });

      srv.net.offline = false;
      clock.now = START_AT + WINDOW_MS + 1;
      const after: Awaited<ReturnType<typeof engine.flushPending>> = [];
      // Back online a flush asks again, and the key is refused at the server from here on.
      await vi.waitFor(async () => {
        after.push(...(await engine.flushPending()));
        expect(srv.withdrawAsked).toEqual(["k-offline-undo", "k-offline-undo"]);
      });
      expect(after.some((r) => r.status === "confirmed")).toBe(false);
      expect(after.every((r) => r.error === undefined || r.error.code === OUTBOX_WITHDRAWN_CODE)).toBe(true);
      expect(srv.delivered).toEqual([]);
      expect([...srv.refused]).toEqual(["k-offline-undo"]);
      expect(rowsOf(store).map((r) => [r.withdrawn, r.withdrawOwed === true])).toEqual([[true, false]]);
      store.close();
    });

    it("an Undo offline for good never shows as an unconfirmed send: its question ends, the row stays marked", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-never-asked", undoMs: WINDOW_MS });
      // A server that answers every Cancel with a fault it cannot name: each answer spends the ceiling.
      srv.adapter.withdrawSend = async (key: string) => {
        srv.withdrawAsked.push(key);
        return { outcome: "unreachable" as const, answered: true as const };
      };
      expect(await engine.withdrawQueued("k-never-asked")).toBe("withdrawn");
      await vi.waitFor(async () => {
        clock.now += 2 * 60 * 60 * 1000;
        await engine.flushPending();
        expect(srv.withdrawAsked.length).toBeGreaterThanOrEqual(8);
      });
      await engine.flushPending();
      expect(srv.withdrawAsked).toHaveLength(8);
      expect(engine.abandoned()).toEqual([]);
      expect(srv.delivered).toEqual([]);
      expect(rowsOf(store).map((r) => [r.withdrawn, r.withdrawOwed === true])).toEqual([[true, false]]);
      store.close();
    });

    it("a mark the disk refuses is no Undo: the answer is unknown, no server is asked, and the send goes at its window's end", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-disk-refused", undoMs: WINDOW_MS });
      const raw = store as unknown as {
        commitLocal: (...a: unknown[]) => Promise<unknown>;
        pruneSerialized: (...a: unknown[]) => Promise<unknown>;
      };
      const { commitLocal, pruneSerialized } = raw;
      const full = async (): Promise<never> => {
        throw new Error("the disk is full");
      };
      raw.commitLocal = full;
      raw.pruneSerialized = full;
      clock.now = START_AT + 2_000;
      expect(await engine.withdrawQueued("k-disk-refused")).toBe("unknown");
      raw.commitLocal = commitLocal;
      raw.pruneSerialized = pruneSerialized;
      expect(srv.withdrawAsked).toEqual([]);

      // Nothing was taken back, so the send is still held by its window, and goes once after it.
      const inside = await engine.flushPending();
      expect(inside.filter((r) => r.key === "k-disk-refused").map((r) => r.status)).toEqual(["queued"]);
      expect(srv.delivered).toEqual([]);
      clock.now = START_AT + WINDOW_MS;
      await engine.flushPending();
      await engine.flushPending();
      expect(srv.delivered).toEqual(["k-disk-refused"]);
      expect(srv.withdrawAsked).toEqual([]);
      store.close();
    });

    it("two windows pressed one key: Undo in the first keeps the second's copy from being sent", async () => {
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(disk(), srv, clock);
      const second = await start(disk(), srv, clock);

      await first.engine.mutate(SEND, { key: "k-shared", undoMs: WINDOW_MS });
      clock.now = START_AT + 1_000;
      await second.engine.mutate(SEND, { key: "k-shared", undoMs: WINDOW_MS });
      clock.now = START_AT + 2_000;
      expect(await first.engine.withdrawQueued("k-shared")).toBe("withdrawn");
      await vi.waitFor(() => expect([...srv.refused]).toEqual(["k-shared"]));

      // The second window's own window ends: its copy meets the server's refusal and ends withdrawn.
      clock.now = START_AT + 1_000 + WINDOW_MS;
      const ended = await second.engine.flushPending();
      expect(ended.find((r) => r.key === "k-shared")?.error?.code).toBe(OUTBOX_WITHDRAWN_CODE);
      await second.engine.flushPending();
      expect(srv.delivered).toEqual([]);
      first.store.close();
      second.store.close();
    });

    it("a session that ended inside the window long ago: the next start sends nothing, and the send asks", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);

      await first.engine.mutate(SEND, { key: "k-old", undoMs: WINDOW_MS });
      first.store.close();

      // The browser was closed two seconds in and is opened again after more than ten minutes.
      clock.now = START_AT + SEND_ASKS_AFTER_MS + 1;
      const next = await start(d, srv, clock);
      await next.engine.flushPending();
      await next.engine.syncOnce();
      const [waiting] = next.engine.waitingSends();
      await next.engine.retryQueued(waiting!.id);
      expect(srv.delivered).toEqual([]);
      expect(asking(next.engine)).toEqual(["k-old"]);
      expect(waiting!.at).toBe(START_AT);

      // It still asks at the start after that one, whatever the clock says by then.
      next.store.close();
      clock.now = START_AT + 3 * 24 * 60 * 60 * 1000;
      const third = await start(d, srv, clock);
      await third.engine.flushPending();
      await third.engine.syncOnce();
      expect(srv.delivered).toEqual([]);
      expect(asking(third.engine)).toEqual(["k-old"]);

      // Send: it goes once under its key, and no later start sends it again or asks again.
      expect(third.engine.sendAsked("k-old")).toBe(true);
      expect(asking(third.engine)).toEqual([]);
      await third.engine.flushPending();
      await third.engine.syncOnce();
      expect(srv.delivered).toEqual(["k-old"]);
      third.store.close();
      const fourth = await start(d, srv, clock);
      await fourth.engine.flushPending();
      await fourth.engine.syncOnce();
      expect(srv.delivered).toEqual(["k-old"]);
      expect(asking(fourth.engine)).toEqual([]);
      fourth.store.close();
    });

    it("Send said to a send that asked survives a restart before it could go", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);
      await first.engine.mutate(SEND, { key: "k-said", undoMs: WINDOW_MS });
      first.store.close();

      clock.now = START_AT + SEND_ASKS_AFTER_MS + 1;
      srv.net.offline = true;
      const next = await start(d, srv, clock);
      expect(asking(next.engine)).toEqual(["k-said"]);
      expect(next.engine.sendAsked("k-said")).toBe(true);
      await next.engine.flushPending();
      expect(srv.delivered).toEqual([]);
      await vi.waitFor(() =>
        expect(next.store.entries<{ undoUntil?: number }>(OUTBOX_TYPE).map((e) => e.entity.undoUntil)).toEqual([
          undefined,
        ]),
      );
      next.store.close();

      // Offline when the person said Send, then the app was closed: the next start sends it without asking again.
      srv.net.offline = false;
      clock.now += 60 * 60 * 1000;
      const third = await start(d, srv, clock);
      await third.engine.flushPending();
      await third.engine.syncOnce();
      expect(asking(third.engine)).toEqual([]);
      expect(srv.delivered).toEqual(["k-said"]);
      third.store.close();
    });

    it("a send that asks and is taken back is never sent, and its key is refused at the server", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);
      await first.engine.mutate(SEND, { key: "k-old-edit", undoMs: WINDOW_MS });
      first.store.close();

      clock.now = START_AT + SEND_ASKS_AFTER_MS + 1;
      const next = await start(d, srv, clock);
      expect(asking(next.engine)).toEqual(["k-old-edit"]);
      expect(await next.engine.withdrawQueued("k-old-edit")).toBe("withdrawn");
      await vi.waitFor(() => expect([...srv.refused]).toEqual(["k-old-edit"]));
      expect(asking(next.engine)).toEqual([]);
      await next.engine.flushPending();
      await next.engine.syncOnce();
      next.store.close();
      const third = await start(d, srv, clock);
      await third.engine.flushPending();
      await third.engine.syncOnce();
      expect(srv.delivered).toEqual([]);
      expect(asking(third.engine)).toEqual([]);
      third.store.close();
    });

    it("a session that ended inside the window a few minutes ago is sent by the next start as before", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const first = await start(d, srv, clock);
      await first.engine.mutate(SEND, { key: "k-recent", undoMs: WINDOW_MS });
      first.store.close();

      clock.now = START_AT + SEND_ASKS_AFTER_MS;
      const next = await start(d, srv, clock);
      await next.engine.flushPending();
      await next.engine.syncOnce();
      expect(asking(next.engine)).toEqual([]);
      expect(srv.delivered).toEqual(["k-recent"]);
      next.store.close();
    });

    it("a window that ended unseen while the device slept: the send asks when the session wakes, and goes on Send", async () => {
      const d = disk();
      const srv = server();
      const clock = { now: START_AT };
      const { store, engine } = await start(d, srv, clock);

      await engine.mutate(SEND, { key: "k-slept", undoMs: WINDOW_MS });
      // The lid closed inside the window; the same session wakes an hour later and its timer ends the window.
      clock.now = START_AT + 60 * 60 * 1000;
      engine.endUndoWindow("k-slept");
      const woke = await engine.flushPending();
      await engine.syncOnce();
      expect(woke.filter((r) => r.key === "k-slept").map((r) => r.status)).toEqual(["queued"]);
      expect(srv.delivered).toEqual([]);
      expect(asking(engine)).toEqual(["k-slept"]);

      expect(engine.sendAsked("k-slept")).toBe(true);
      await engine.flushPending();
      await engine.flushPending();
      expect(srv.delivered).toEqual(["k-slept"]);
      store.close();
    });
  });
}
