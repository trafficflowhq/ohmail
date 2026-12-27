import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { accounts, bindDb, drafts, mailboxes, users, UNMETERED_ACCESS } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { StaticKeyProvider, type OpenSendAdapter, type OutboundMessage } from "@trafficflow/core";
import { dbFor, DraftsService, makeMailboxService, runScheduledSendPass, ScheduleService, SendService, type ServiceContext } from "../src/index.js";

/**
 * NO LETTER GOES OUT UNDER A NAME OTHER THAN THE ONE ON SCREEN, against a real server: the press states the name it
 * was made under, the send reads the committed one in the transaction it reserves in, and an appointment keeps the
 * name it was made with.
 */
const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(PG_TEST_URL);
const db = owned.db;
const NOW = new Date(Date.UTC(2026, 7, 28, 12));
const OWN = "Mila Brunner";
const boxes = makeMailboxService({
  keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 7), 1), accessOf: async () => UNMETERED_ACCESS,
});
const sends = new SendService();
const schedules = new ScheduleService();

beforeAll(async () => { if (PG_UP) await runMigrations(PG_TEST_URL); }, 180_000);
afterAll(async () => { await owned.close(); });

function outbox() {
  const delivered: OutboundMessage[] = [];
  const openSendAdapter: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) { delivered.push(msg); return { providerMessageId: msg.messageId! }; },
    async messageInSent() { return false; },
    async close() { /* nothing to tear down */ },
  });
  return { delivered, openSendAdapter };
}

async function letter(displayName: string | null = null) {
  const [a] = await db.insert(accounts).values({ name: OWN }).returning();
  const [u] = await db.insert(users).values({ accountId: a!.id, email: `${a!.id}@login.example`, displayName: OWN }).returning();
  const [mb] = await db.insert(mailboxes).values({
    accountId: a!.id, provider: "imap", address: `hello-${a!.id.slice(0, 8)}@milabrunner.example`, displayName,
    organizeConsentedAt: NOW,
  }).returning();
  const [d] = await db.insert(drafts).values({
    accountId: a!.id, mailboxId: mb!.id, subject: "Friday", body: "Shall we meet at noon?",
    to: [{ name: null, address: "lena@example.invalid" }], status: "draft", createdAt: NOW, updatedAt: NOW,
  }).returning();
  let now = NOW;
  const ctx: ServiceContext = { db: dbFor(db, a!.id), accountId: a!.id, userId: u!.id, now: () => now, requestId: "r" };
  return { ctx, mailbox: mb!.id, draft: d!.id, at: (next: Date) => { now = next; } };
}

describe.skipIf(!PG_UP)("the name on screen is the name that goes out", () => {
  it("refuses a send whose screen showed another name than the one committed, and delivers once it shows it", async () => {
    const { ctx, mailbox, draft } = await letter();
    const out = outbox();
    // Another device took the name while this one still shows the bare address.
    await boxes.answerSenderName(ctx, mailbox, { use: true });
    await expect(sends.send(ctx, draft, randomUUID(), out, { ifSenderName: null }))
      .rejects.toMatchObject({ code: "sender_name_changed", httpStatus: 409 });
    expect(out.delivered).toEqual([]);
    expect((await db.select().from(drafts).where(eq(drafts.id, draft)))[0]!.status).toBe("draft");
    expect((await sends.send(ctx, draft, randomUUID(), out, { ifSenderName: OWN })).status).toBe("sent");
    expect(out.delivered.map((m) => m.from)).toEqual([expect.objectContaining({ name: OWN })]);
  });

  it("refuses the other way round too, and admits a client that states no name", async () => {
    const { ctx, mailbox, draft } = await letter();
    const out = outbox();
    await boxes.answerSenderName(ctx, mailbox, { use: false });
    await expect(sends.send(ctx, draft, randomUUID(), out, { ifSenderName: OWN }))
      .rejects.toMatchObject({ code: "sender_name_changed" });
    expect((await sends.send(ctx, draft, randomUUID(), out, {})).status).toBe("sent");
    expect(out.delivered).toHaveLength(1);
  });

  it("two devices that answer differently at one moment leave one decision, and both are told it", async () => {
    const { ctx, mailbox } = await letter();
    const [yes, no] = await Promise.all([
      boxes.answerSenderName(ctx, mailbox, { use: true }), boxes.answerSenderName(ctx, mailbox, { use: false }),
    ]);
    const [row] = await db.select().from(mailboxes).where(eq(mailboxes.id, mailbox));
    expect(row!.senderNameDecidedAt).not.toBeNull();
    expect([yes.displayName, no.displayName]).toEqual([row!.displayName, row!.displayName]);
  });

  it("an appointment leaves under the name its screen showed, whatever the mailbox is called by then", async () => {
    const { ctx, mailbox, draft, at } = await letter();
    const when = new Date(NOW.getTime() + 3_600_000);
    await expect(schedules.schedule(ctx, draft, when.toISOString(), undefined, undefined, undefined, undefined, OWN))
      .rejects.toMatchObject({ code: "sender_name_changed", httpStatus: 409 });
    await schedules.schedule(ctx, draft, when.toISOString(), undefined, undefined, undefined, undefined, null);
    await boxes.answerSenderName(ctx, mailbox, { use: true });
    at(new Date(when.getTime() + 60_000));
    const out = outbox();
    await runScheduledSendPass(bindDb(db, { account: null }), { openSendAdapter: out.openSendAdapter, now: ctx.now });
    const mine = out.delivered.filter((m) => m.subject === "Friday");
    expect(mine).toHaveLength(1);
    expect((mine[0]!.from as { name?: string | null }).name ?? null).toBeNull();
  });

  it("an older API that schedules again beside it leaves no name of an earlier appointment behind", async () => {
    const { ctx, mailbox, draft, at } = await letter("Mila Brunner");
    const when = new Date(NOW.getTime() + 3_600_000);
    const [other] = await db.insert(mailboxes).values({
      accountId: ctx.accountId, provider: "imap", address: `praxis-${ctx.accountId.slice(0, 8)}@milabrunner.example`, organizeConsentedAt: NOW,
    }).returning();
    await schedules.schedule(ctx, draft, when.toISOString(), undefined, undefined, undefined, undefined, OWN);
    const row = async () => (await db.select().from(drafts).where(eq(drafts.id, draft)))[0]!;
    const kept = (await row()).sendName;
    expect(kept).toContain(OWN);
    // As an older API writes them: a cancel, a move and a new appointment that know nothing of the name.
    await db.update(drafts).set({ mailboxId: other!.id, sendKey: randomUUID(), sendAt: when, status: "scheduled", sendName: kept })
      .where(eq(drafts.id, draft));
    at(new Date(when.getTime() + 60_000));
    const out = outbox();
    await runScheduledSendPass(bindDb(db, { account: null }), { openSendAdapter: out.openSendAdapter, now: ctx.now });
    expect(out.delivered.map((m) => (m.from as { name?: string | null }).name ?? null)).toEqual([null]);
    expect(mailbox).not.toBe(other!.id);
  });

  it("a cancel and a move to another mailbox each take the name off the draft", async () => {
    const { ctx, mailbox, draft } = await letter(OWN);
    const when = new Date(NOW.getTime() + 3_600_000).toISOString();
    const row = async () => (await db.select().from(drafts).where(eq(drafts.id, draft)))[0]!;
    await schedules.schedule(ctx, draft, when, undefined, undefined, undefined, undefined, OWN);
    const kept = (await row()).sendName;
    await schedules.cancel(ctx, draft);
    expect((await row()).sendName).toBeNull();
    // A name an older API's cancel left standing goes with the mailbox it was about.
    await db.update(drafts).set({ sendName: kept }).where(eq(drafts.id, draft));
    const [other] = await db.insert(mailboxes).values({
      accountId: ctx.accountId, provider: "imap", address: `praxis-${ctx.accountId.slice(0, 8)}@milabrunner.example`, organizeConsentedAt: NOW,
    }).returning();
    await new DraftsService().update(ctx, draft, { mailboxId: other!.id });
    expect(await row()).toMatchObject({ mailboxId: other!.id, sendName: null });
    expect(mailbox).not.toBe(other!.id);
  });

  it("an appointment taken back and sent now goes under the mailbox's name as it is", async () => {
    const { ctx, mailbox, draft } = await letter();
    await schedules.schedule(ctx, draft, new Date(NOW.getTime() + 3_600_000).toISOString(), undefined, undefined, undefined, undefined, null);
    await boxes.answerSenderName(ctx, mailbox, { use: true });
    await schedules.cancel(ctx, draft);
    const out = outbox();
    expect((await sends.send(ctx, draft, randomUUID(), out, { ifSenderName: OWN })).status).toBe("sent");
    expect(out.delivered.map((m) => m.from)).toEqual([expect.objectContaining({ name: OWN })]);
  });
});
