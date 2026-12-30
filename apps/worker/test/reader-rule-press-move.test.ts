/**
 * The move of a press that also writes the sender's rule, asked for on an install that only reads the mailbox. The
 * organizing install files it as its own door does: no decision of its own, so the next one about the sender moves it too.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { accounts, folderState, mailboxes, messages, organizerRequests } from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { deriveRequestKey, type RequestOrganizerIo, type RequestReaderIo } from "@trafficflow/core/adapters/organizer-lease";
import type { MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { applyMetaRequests, driveOutstandingRequests } from "@ohmail/organizer/request-drain";
import { dbFor, MessageService, type ServiceContext } from "@trafficflow/services/mail";
import { seedMessage } from "../../../packages/services/test/helpers.js";

const NOW = new Date("2026-11-02T12:00:00.000Z");
const at = (s: number): Date => new Date(NOW.getTime() + s * 1000);
const NEWS = "ohmail/News";
const SCREENED = "ohmail/Screened";
const moves = new MessageService();

/** One mailbox's `ohmail/_meta`, as this install appends to it and the holder drains it. */
function meta(): { reader: RequestReaderIo; organizer: RequestOrganizerIo } {
  const store = new Map<number, string>();
  let uid = 1;
  const list = async () => {
    const records = [...store.entries()].map(([ref, raw]) => ({ ref, raw }));
    return { records, count: records.length, bytes: records.reduce((n, r) => n + Buffer.byteLength(r.raw), 0) };
  };
  return {
    reader: { listMetaRecords: list, async append(raw) { store.set(uid++, raw); } },
    organizer: {
      listMetaRecords: list,
      async ack(raw) { store.set(uid++, raw); },
      async remove(refs) { for (const r of refs) if (typeof r === "number") store.delete(r); },
    },
  };
}

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `rp-${accountId.slice(0, 8)}` });
  // The mailbox another install organizes: this one reads, it asks.
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `box-${accountId.slice(0, 8)}@own.invalid`,
    organizerRole: "reader", organizerState: "held",
    organizedByCapabilities: "requests,moves", organizedByKind: "local", organizedByName: "Laptop",
  }).returning();
  const ctx: ServiceContext = {
    db: dbFor(db, accountId), accountId, userId: null, now: () => at(0), requestId: `rp-${randomUUID().slice(0, 8)}`,
  };
  const mailboxId = mb!.id;
  const rowOf = async (id: string) =>
    (await db.select({ d: folderState.desiredFolder, decided: folderState.decidedAt })
      .from(folderState).where(eq(folderState.messageId, id)))[0]!;
  return { db, accountId, ctx, mailboxId, rowOf };
}

/** This install's cycle signs and appends; the holder flips to organizer and drains. */
async function travel(w: Awaited<ReturnType<typeof world>>) {
  const io = meta();
  const key = deriveRequestKey({ auth: { user: "box@own.invalid", pass: "the-mailbox-password" }, address: "box@own.invalid" })!;
  await driveOutstandingRequests(w.db, {
    mailboxId: w.mailboxId, accountId: w.accountId, installId: "the-server", requestKey: key,
    adapter: { requestReaderIo: () => io.reader } as unknown as MailboxAdapter,
  }, { installId: "the-server", kind: "cloud" }, at(1), () => undefined);
  await w.db.update(mailboxes).set({ organizerRole: "organizer" }).where(eq(mailboxes.id, w.mailboxId));
  await applyMetaRequests(w.db, {
    mailboxId: w.mailboxId, accountId: w.accountId, installId: "the-laptop", requestKey: key,
    adapter: { requestOrganizerIo: () => io.organizer } as unknown as MailboxAdapter,
  }, at(60), () => undefined);
}

it("a rule press's seed move decides no place of its own, on the road to the holder too", async () => {
  const w = await world();
  const press = await seedMessage(w.db, w.accountId, w.mailboxId, { from: "shop@morningfield.example", folder: NEWS, desired: NEWS });
  const hand = await seedMessage(w.db, w.accountId, w.mailboxId, { from: "shop@morningfield.example", folder: NEWS, desired: NEWS });

  // The card's seed move, marked; and a hand move beside it, unmarked (the control).
  const asked = await moves.move(w.ctx, press, { folder: SCREENED, pressRule: true });
  expect(asked, "the reader asks; it writes no placement of its own").toMatchObject({ pending: true });
  const handAsked = await moves.move(w.ctx, hand, { folder: SCREENED });
  expect(handAsked, "the hand move asks too").toMatchObject({ pending: true });
  expect((await w.rowOf(press)).decided, "nothing is stamped here").toBeNull();

  await travel(w);

  const applied = await w.db.select().from(organizerRequests).where(eq(organizerRequests.accountId, w.accountId));
  expect(applied.map((r) => r.kind), "both moves travelled as requests").toContain("message.move");
  expect((await w.rowOf(press)).d, "the press's letter landed where the card said").toBe(SCREENED);
  expect((await w.rowOf(hand)).d, "the hand move landed too").toBe(SCREENED);
  const [ruled, byHand] = [await w.rowOf(press), await w.rowOf(hand)];
  expect(ruled.decided, "the press decided the sender, not this letter").toBeNull();
  expect(byHand.decided, "a hand move is the person's own decision").not.toBeNull();
});
