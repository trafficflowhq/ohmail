/**
 * UNDO SEND, from the device to the server's own record. The app's engine holds a pressed send in its outbox for the
 * undo window; the server is the real send service on Postgres with a mail server that counts what it is handed.
 * Undo inside the window delivers nothing and leaves the key refused at the server (its `withdrawn` row), so no copy
 * of that send is delivered from anywhere later; a send that waited its window out, a second press after an Undo,
 * and a send a restart found waiting each reserve one row and deliver once.
 */
import type { EngineMutation } from "@ohmail/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbMirrorStore, MutationRejectedError, OhmailEngine } from "@ohmail/client-engine";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { drafts, mailboxes, outboundSends } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { dbFor, SendService, ServiceError, type ServiceContext } from "@trafficflow/services";

const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(PG_TEST_URL);
const db = owned.db;

const WINDOW_MS = 5_000;
const START_AT = Date.parse("2026-12-02T09:00:00.000Z");

beforeAll(async () => {
  if (PG_UP) await runMigrations(PG_TEST_URL);
}, 120_000);
afterAll(async () => {
  await owned.close();
});

/** An account with one mailbox and the draft row its sends deliver. */
async function account() {
  const accountId = randomUUID();
  const tag = randomUUID().slice(0, 8);
  const [mailbox] = await db
    .insert(mailboxes)
    .values({ accountId, provider: "imap", address: `undo-${tag}@race.test` })
    .returning();
  const [draft] = await db
    .insert(drafts)
    .values({
      accountId,
      mailboxId: mailbox!.id,
      subject: "Re: Glaze delivery",
      body: "Thursday before noon is good.",
      to: [{ name: null, address: "giulia@example.com" }],
      status: "draft",
      createdAt: new Date(START_AT),
      updatedAt: new Date(START_AT),
    })
    .returning();
  const ctx: ServiceContext = {
    db: dbFor(db, accountId),
    accountId,
    userId: null,
    now: () => new Date(START_AT),
    requestId: "undo-window",
  };
  return { accountId, ctx, draftId: draft!.id };
}

/** The mail server: every message it is handed is a delivery to a real person. */
function mailServer() {
  const delivered: OutboundMessage[] = [];
  const open: OpenSendAdapter = async () => ({
    async send(message: OutboundMessage) {
      delivered.push(message);
      return { providerMessageId: message.messageId! };
    },
    async messageInSent() {
      return false;
    },
    async close() {
      /* nothing to close */
    },
  });
  return { open, delivered };
}

const parent = {
  id: "m-1",
  accountId: "acct",
  mailboxId: "mb-1",
  threadId: null,
  messageIdHeader: "<m-1@fake.test>",
  subject: "Glaze delivery",
  from: { name: "Giulia", address: "giulia@example.com" },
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
};

const SEND = {
  kind: "mail_send",
  inReplyTo: "m-1",
  body: "Thursday before noon is good.",
  subject: "Re: Glaze delivery",
  mailboxId: "mb-1",
  to: [{ name: "Giulia", address: "giulia@example.com" }],
} as unknown as EngineMutation;

/** The device's road to the server: a send is the send service's, a Cancel its withdraw. */
function road(world: Awaited<ReturnType<typeof account>>, smtp: ReturnType<typeof mailServer>) {
  return {
    sync: async () => ({
      changes: {
        creates: [{ type: "message", id: "m-1", seq: 1, updatedAt: parent.updatedAt, entity: parent }],
        updates: [],
        moves: [],
        deletes: [],
      },
      cursor: "1",
      hasMore: false,
      serverTime: new Date(START_AT).toISOString(),
    }),
    fetchBody: async () => null,
    withdrawSend: async (key: string) =>
      new SendService().withdraw(world.ctx, key, world.draftId, { openSendAdapter: smtp.open }),
    mutate: async (m: EngineMutation, o: { idempotencyKey: string }) => {
      if (m.kind !== "mail_send") return { changes: [], seq: null };
      try {
        await new SendService().send(world.ctx, world.draftId, o.idempotencyKey, {
          openSendAdapter: smtp.open,
        });
      } catch (err) {
        if (!(err instanceof ServiceError)) throw err;
        throw new MutationRejectedError(err.message, {
          status: err.httpStatus,
          code: err.code,
          retryable: false,
        });
      }
      return { changes: [], seq: null };
    },
  };
}

async function start(
  factory: IDBFactory,
  owner: string,
  adapter: ReturnType<typeof road>,
  clock: { now: number },
) {
  const store = new IndexedDbMirrorStore({ owner, factory, notices: () => null });
  await store.load();
  const engine = new OhmailEngine({ adapter: adapter as never, store, now: () => new Date(clock.now) } as never);
  engine.restoreOutbox();
  await engine.syncOnce();
  return { store, engine };
}

const reserved = (accountId: string) =>
  db
    .select({ key: outboundSends.idempotencyKey, status: outboundSends.status })
    .from(outboundSends)
    .where(and(eq(outboundSends.accountId, accountId)));

describe.skipIf(!PG_UP)("undo send against the send service on Postgres", () => {
  it("Undo inside the window: no delivery, now or after the window, and the key is refused at the server", async () => {
    const world = await account();
    const smtp = mailServer();
    const clock = { now: START_AT };
    const { store, engine } = await start(new IDBFactory(), world.accountId, road(world, smtp), clock);

    const pressed = await engine.mutate(SEND, { key: randomUUID(), undoMs: WINDOW_MS });
    expect(pressed.status).toBe("queued");
    expect(await reserved(world.accountId)).toEqual([]);
    clock.now = START_AT + 3_000;
    expect(await engine.withdrawQueued(pressed.key)).toBe("withdrawn");
    // The Undo answered at once; the server is asked after it, and keeps the key as withdrawn.
    await vi.waitFor(
      async () => expect(await reserved(world.accountId)).toEqual([{ key: pressed.key, status: "withdrawn" }]),
      { timeout: 10_000 },
    );

    clock.now = START_AT + WINDOW_MS + 60_000;
    await engine.flushPending();
    await engine.syncOnce();
    // A copy of the row under that key, from another window or an unmarked disk, is refused: nothing is delivered.
    await expect(
      new SendService().send(world.ctx, world.draftId, pressed.key, { openSendAdapter: smtp.open }),
    ).rejects.toMatchObject({ code: "send_withdrawn" });
    expect(await reserved(world.accountId)).toEqual([{ key: pressed.key, status: "withdrawn" }]);
    expect(smtp.delivered).toHaveLength(0);
    // The words are a draft still: the row the send would have sent was never spent.
    const [row] = await db.select({ status: drafts.status }).from(drafts).where(eq(drafts.id, world.draftId));
    expect(row?.status).toBe("draft");
    store.close();
  });

  it("after the window the send is reserved and delivered exactly once, however often it is flushed", async () => {
    const world = await account();
    const smtp = mailServer();
    const clock = { now: START_AT };
    const { store, engine } = await start(new IDBFactory(), world.accountId, road(world, smtp), clock);

    const pressed = await engine.mutate(SEND, { key: randomUUID(), undoMs: WINDOW_MS });
    clock.now = START_AT + WINDOW_MS - 1;
    await engine.flushPending();
    expect(await reserved(world.accountId)).toEqual([]);

    clock.now = START_AT + WINDOW_MS;
    await engine.flushPending();
    await engine.flushPending();
    await engine.syncOnce();
    expect(await reserved(world.accountId)).toEqual([{ key: pressed.key, status: "sent" }]);
    expect(smtp.delivered).toHaveLength(1);
    store.close();
  });

  it("Send, Undo, Send: one reservation under the second key, one delivery", async () => {
    const world = await account();
    const smtp = mailServer();
    const clock = { now: START_AT };
    const { store, engine } = await start(new IDBFactory(), world.accountId, road(world, smtp), clock);

    const first = await engine.mutate(SEND, { key: randomUUID(), undoMs: WINDOW_MS });
    const undo = engine.withdrawQueued(first.key);
    const second = await engine.mutate(SEND, { key: randomUUID(), undoMs: WINDOW_MS });
    expect(await undo).toBe("withdrawn");

    clock.now = START_AT + WINDOW_MS + 1;
    await engine.flushPending();
    await engine.flushPending();
    // One delivery, under the second key; the first key is the Undo's and stays refused.
    const byKey = (a: { key: string }, b: { key: string }): number => a.key.localeCompare(b.key);
    await vi.waitFor(
      async () =>
        expect((await reserved(world.accountId)).sort(byKey)).toEqual(
          [
            { key: first.key, status: "withdrawn" },
            { key: second.key, status: "sent" },
          ].sort(byKey),
        ),
      { timeout: 10_000 },
    );
    expect(smtp.delivered).toHaveLength(1);
    store.close();
  });

  it("a restart inside the window: the next start delivers it once under the key it was pressed with", async () => {
    const world = await account();
    const smtp = mailServer();
    const clock = { now: START_AT };
    const disk = new IDBFactory();
    const before = await start(disk, world.accountId, road(world, smtp), clock);

    const pressed = await before.engine.mutate(SEND, { key: randomUUID(), undoMs: WINDOW_MS });
    clock.now = START_AT + 2_000;
    expect(await reserved(world.accountId)).toEqual([]);
    before.store.close();

    const after = await start(disk, world.accountId, road(world, smtp), clock);
    await after.engine.flushPending();
    await after.engine.syncOnce();
    after.store.close();
    const again = await start(disk, world.accountId, road(world, smtp), clock);
    await again.engine.flushPending();
    await again.engine.syncOnce();
    expect(await reserved(world.accountId)).toEqual([{ key: pressed.key, status: "sent" }]);
    expect(smtp.delivered).toHaveLength(1);
    again.store.close();
  });
});
