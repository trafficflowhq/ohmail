import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  validateMovePayload,
  accounts,
  auditLog,
  folderState,
  mailboxes,
  messageBodies,
  messages,
  organizerRequests,
  recordChange,
  rerouteUnconfirmedHeld,
  routingDecisions,
  SCREENER_SUGGESTION_PROVENANCE,
  SCREENER_SUGGESTION_STATUS,
  type Tx,
} from "@trafficflow/db";
import { makeDb, closeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable, makeTestDb } from "@trafficflow/db/testing";
import { carryDialect } from "@trafficflow/db/dialect";
import {
  deriveRequestKey,
  type RequestOrganizerIo,
  type RequestReaderIo,
} from "@trafficflow/core/adapters/organizer-lease";
import type { MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { applyMetaRequests, driveOutstandingRequests } from "@ohmail/organizer/request-drain";
import {
  autoFiledSummary,
  undoAutoFiled,
  dbFor,
  type ServiceContext,
  type Db as ServicesDb,
} from "@trafficflow/services";

const SCREENER = "ohmail/Screener";
const SPAM = "ohmail/Quarantine";
const NOW = new Date(Date.UTC(2026, 11, 28, 9));
const at = (s: number): Date => new Date(NOW.getTime() + s * 1000);

function meta(): { reader: RequestReaderIo; organizer: RequestOrganizerIo } {
  const store = new Map<number, string>();
  let uid = 1;
  const list = async () => {
    const records = [...store.entries()].map(([ref, raw]) => ({ ref, raw }));
    return {
      records,
      count: records.length,
      bytes: records.reduce((n, r) => n + Buffer.byteLength(r.raw), 0),
    };
  };
  return {
    reader: {
      listMetaRecords: list,
      async append(raw) {
        store.set(uid++, raw);
      },
    },
    organizer: {
      listMetaRecords: list,
      async ack(raw) {
        store.set(uid++, raw);
      },
      async remove(refs) {
        for (const r of refs) if (typeof r === "number") store.delete(r);
      },
    },
  };
}

const postgres = process.env.OHMAIL_TEST_DIALECT !== "sqlite" && (await realPgAvailable());
let db: Tx;
beforeAll(async () => {
  if (postgres) await runMigrations(PG_TEST_URL);
  db = (postgres ? makeDb(PG_TEST_URL) : await makeTestDb()) as unknown as Tx;
});
afterAll(async () => {
  if (postgres) await closeDb();
});

async function world() {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `pb-${accountId.slice(0, 6)}` });

  const [mb] = await db
    .insert(mailboxes)
    .values({
      accountId,
      provider: "imap",
      address: `box-${accountId.slice(0, 6)}@own.example`,
      organizerRole: "organizer",
    })
    .returning();
  const mailboxId = mb!.id;
  let n = 0;

  const held = async (from: string) =>
    db.transaction(async (tx) => {
      const i = n++;
      const [m] = await tx
        .insert(messages)
        .values({
          accountId,
          mailboxId,
          bodyHash: `h${i}`,
          dedupKey: `pb:${randomUUID()}`,
          subject: `Weekly offers ${i}`,
          fromAddress: from,
          authVerdict: "unavailable",
          nativeLocator: { folder: SCREENER, ref: `1:${i}` },
        })
        .returning();
      await tx.insert(routingDecisions).values({
        accountId,
        messageId: m!.id,
        destination: SPAM,
        inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
        status: SCREENER_SUGGESTION_STATUS,
        senderReason: "campaign",
        confidence: 0.95,
        spam: true,
      });
      await tx
        .insert(messageBodies)
        .values({ messageId: m!.id, accountId: m!.accountId, text: "", html: null, headers: {} });
      await tx
        .insert(folderState)
        .values({
          messageId: m!.id,
          accountId: m!.accountId,
          desiredFolder: SCREENER,
          observedFolder: SCREENER,
          lastSetBy: "us",
          reconcileStatus: "reconciled",
          conflict: false,
        });
      await recordChange(tx as never, {
        accountId,
        entityType: "message",
        entityId: m!.id,
        op: "create",
        meta: null,
      });
      return m!.id;
    });
  type InTx = <T>(f: (tx: Tx) => Promise<T>) => Promise<T>;
  const inTx: InTx = (f) =>
    (db as unknown as { transaction: InTx }).transaction((tx) => f(carryDialect(db, tx) as Tx));

  const fileUnconfirmed = (from: string) =>
    inTx((tx) => rerouteUnconfirmedHeld(tx, { accountId, address: from, appliedFolder: SPAM, now: at(0) }));
  const ctx: ServiceContext = {
    db: dbFor(db as unknown as ServicesDb, accountId),
    accountId,
    userId: null,
    now: () => at(0),
    requestId: `pb-${randomUUID().slice(0, 8)}`,
  };
  const rowOf = async (id: string) =>
    (
      await db
        .select({
          d: folderState.desiredFolder,
          undone: folderState.autoFilingUndoneAt,
        })
        .from(folderState)
        .where(eq(folderState.messageId, id))
    )[0]!;

  const passesAway = () =>
    db
      .update(mailboxes)
      .set({
        organizerRole: "reader",
        organizerState: "held",
        organizedByCapabilities: "requests,moves",
        organizedByKind: "local",
        organizedByName: "Laptop",
      })
      .where(eq(mailboxes.id, mailboxId));
  return { db, accountId, ctx, mailboxId, held, inTx, fileUnconfirmed, rowOf, passesAway };
}

async function travel(w: Awaited<ReturnType<typeof world>>) {
  const io = meta();
  const key = deriveRequestKey({
    auth: { user: "box@own.example", pass: "the-mailbox-password" },
    address: "box@own.example",
  })!;
  await driveOutstandingRequests(
    w.db,
    {
      mailboxId: w.mailboxId,
      accountId: w.accountId,
      installId: "the-server",
      requestKey: key,
      adapter: { requestReaderIo: () => io.reader } as unknown as MailboxAdapter,
    },
    { installId: "the-server", kind: "cloud" },
    at(1),
    () => undefined,
  );
  await w.db.update(mailboxes).set({ organizerRole: "organizer" }).where(eq(mailboxes.id, w.mailboxId));
  await applyMetaRequests(
    w.db,
    {
      mailboxId: w.mailboxId,
      accountId: w.accountId,
      installId: "the-laptop",
      requestKey: key,
      adapter: { requestOrganizerIo: () => io.organizer } as unknown as MailboxAdapter,
    },
    at(60),
    () => undefined,
  );
}

it.each([false, true])(
  "a reader’s Put back survives a later pass, already returned %s",
  async (alreadyReturned) => {
    const w = await world();

    const a = await w.held("news@shop.example");
    expect((await w.fileUnconfirmed("news@shop.example")).rerouted.map((m) => m.messageId)).toEqual([a]);
    const listed = await autoFiledSummary(w.db, w.accountId);
    expect(listed.items.map((i) => i.messageId)).toEqual([a]);

    await w.passesAway();
    const asked = await undoAutoFiled(w.ctx, { messageIds: [a] });
    expect(asked, "premise: the press travels as a request").toEqual({ putBack: [], requested: [a] });

    // Another install can already have seen the move before it receives the request.
    if (alreadyReturned)
      await w.db.update(folderState).set({ desiredFolder: SCREENER }).where(eq(folderState.messageId, a));
    await travel(w);

    const applied = await w.db
      .select()
      .from(organizerRequests)
      .where(eq(organizerRequests.accountId, w.accountId));
    expect.soft(applied[0]?.payload).toMatchObject({ putBackAutoFiling: true });
    expect(
      applied.map((r) => r.kind),
      "the request travelled and was applied",
    ).toContain("message.move");
    expect((await w.rowOf(a)).d, "the holder moved the letter home to the gate").toBe(SCREENER);

    const again = await w.fileUnconfirmed("news@shop.example");
    expect(again.rerouted, "the letter the person put back is not filed again").toEqual([]);
    expect((await w.rowOf(a)).d, "and it still sits at the gate").toBe(SCREENER);

    expect((await w.rowOf(a)).undone, "the holder stamped the person's Put back").not.toBeNull();
  },
);

it("the control: the same press on the install that organizes stamps and the act leaves the letter", async () => {
  const w = await world();
  const a = await w.held("news@shop.example");
  await w.fileUnconfirmed("news@shop.example");
  expect(await undoAutoFiled(w.ctx, { messageIds: [a] })).toEqual({ putBack: [a], requested: [] });
  expect((await w.rowOf(a)).undone, "the door's own press stamps the exclusion").not.toBeNull();
  const again = await w.fileUnconfirmed("news@shop.example");
  expect(again.rerouted, "the act leaves the letter at the gate").toEqual([]);

  expect((await autoFiledSummary(w.db, w.accountId)).items).toEqual([]);
  expect(
    (await w.db.select().from(auditLog).where(eq(auditLog.accountId, w.accountId))).length,
    "the audit row stays as the record",
  ).toBe(1);
  expect((await w.db.select().from(messages).where(eq(messages.id, a))).length, "the message stays").toBe(1);
});
it("checks the optional Put back flag on a move", () => {
  const move = { dedupKey: "letter", destination: "screener" };
  expect(validateMovePayload(move)).toEqual(move);
  expect(validateMovePayload({ ...move, putBackAutoFiling: "true" })).toBeNull();
  expect(validateMovePayload({ ...move, putBackAutoFiling: true })).toEqual({
    ...move,
    putBackAutoFiling: true,
  });
});
