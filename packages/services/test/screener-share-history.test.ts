import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { accountSettings, accounts, folderState, mailboxes, messages, rules } from "@trafficflow/db";
import { ScreenerService } from "../src/index.js";
import { changesFor, makeSuggestionCtx, seedMessage } from "./helpers.js";

const now = new Date(Date.UTC(2026, 5, 1));
const old = new Date(Date.UTC(2023, 4, 1));
const from = ["message", "adobe.com"].join("@");
const share = { from, fromName: "Sam via Adobe Acrobat", date: old, unread: false };

async function mailbox() {
  const w = await makeSuggestionCtx(now);
  const { db, accountId, mailboxId } = w;
  await db.insert(accounts).values({ id: accountId, name: "test" });
  await db.update(accountSettings).set({ screeningBaselineAt: now }).where(eq(accountSettings.accountId, accountId));
  await db.update(mailboxes).set({ initialImportCompletedAt: new Date(now.getTime() - 1000) })
    .where(eq(mailboxes.id, mailboxId));
  const held = async (overrides: Partial<Parameters<typeof seedMessage>[3]> = {}) => {
    const id = await seedMessage(db, accountId, mailboxId, { ...share, ...overrides });
    await db.update(messages).set({ createdAt: old, arrivedAt: old }).where(eq(messages.id, id));
    return id;
  };
  return { ...w, held, service: new ScreenerService({}) };
}

it("restores retired shares to History on every read without moving filed or decided mail", async () => {
  const { db, accountId, mailboxId, ctx, held, service } = await mailbox();
  await held({ unread: true });
  await held({ folder: "ohmail/News" });
  const chosen = await held({ from: ["dse", "docusign.net"].join("@"), date: now });
  await db.update(folderState).set({ decidedAt: now }).where(eq(folderState.messageId, chosen));
  const state = () => db.select().from(folderState).where(eq(folderState.accountId, accountId)).orderBy(folderState.id);
  const before = await state();
  for (let i = 0; i < 2; i++) {
    const page = await service.list(ctx);
    expect.soft(page.items.map(item => item.messageId)).toEqual([]);
    expect.soft(page.total ?? 0).toBe(0);
    expect.soft(await service.waitingCount(ctx, mailboxId)).toEqual({ senders: 0 });
  }
  expect(await state()).toEqual(before);
  expect(await changesFor(db, accountId)).toEqual([]);
});

it("an imported share cannot reopen an ordinary letter from a decided service", async () => {
  const { db, accountId, ctx, held, service } = await mailbox();
  await held();
  await held({ fromName: "Billing", date: now });
  await db.insert(rules).values({ accountId, kind: "sender", match: from, destination: "INBOX", provenance: "manual" });
  expect((await service.list(ctx)).items.map(item => item.messageId)).toEqual([]);
});

it("a new share with an old header waits alone and deciding it does not uncover older shares", async () => {
  const { db, ctx, mailboxId, held, service } = await mailbox();
  const history = await held();
  const fresh = await held({ date: new Date(old.getTime() - 1000) });
  await db.update(messages).set({ createdAt: now, arrivedAt: now, unconfirmedHold: true }).where(eq(messages.id, fresh));
  const page = await service.list(ctx);
  expect.soft(page.items.map(item => item.messageId)).toEqual([fresh]);
  expect(page.items[0]?.share?.service).toBe("Adobe Acrobat");
  await service.decide(ctx, fresh, { decision: "yes" });
  expect.soft((await service.list(ctx)).items.map(item => item.messageId)).toEqual([]);
  expect.soft(await service.waitingCount(ctx, mailboxId)).toEqual({ senders: 0 });
  const [untouched] = await db.select().from(folderState).where(eq(folderState.messageId, history));
  expect(untouched).toMatchObject({ desiredFolder: "ohmail/Screener", decidedAt: null });
});

it("recognizing a recent imported letter as a share cannot override a sender decision", async () => {
  const { db, accountId, ctx, held, service } = await mailbox();
  const id = await held({ date: now });
  await db.update(messages).set({ arrivedAt: now, senderCheckBy: "backfill" }).where(eq(messages.id, id));
  await db.insert(rules).values({ accountId, kind: "sender", match: from, destination: "INBOX", provenance: "manual" });
  expect((await service.list(ctx)).items.map(item => item.messageId)).toEqual([]);
});

it("a later dated ordinary letter cannot hide a new hold on a known service", async () => {
  const { db, accountId, ctx, held, service } = await mailbox();
  await held({ fromName: "Billing", date: now });
  await db.insert(rules).values({ accountId, kind: "sender", match: from, destination: "INBOX", provenance: "manual" });
  const fresh = await held();
  await db.update(messages).set({ createdAt: now, arrivedAt: now, unconfirmedHold: true }).where(eq(messages.id, fresh));
  expect((await service.list(ctx)).items.map(item => item.messageId)).toEqual([fresh]);
});

it("a missing arrival during first import cannot override a service decision", async () => {
  const { db, accountId, mailboxId, ctx, held, service } = await mailbox();
  const id = await held();
  await db.update(mailboxes).set({ initialImportCompletedAt: null }).where(eq(mailboxes.id, mailboxId));
  await db.update(messages).set({ arrivedAt: null, createdAt: now }).where(eq(messages.id, id));
  await db.insert(rules).values({ accountId, kind: "sender", match: from, destination: "INBOX", provenance: "manual" });
  expect.soft((await service.list(ctx)).items).toEqual([]);
  expect.soft(await service.waitingCount(ctx, mailboxId)).toEqual({ senders: 0 });
  await db.update(mailboxes).set({ initialImportCompletedAt: now }).where(eq(mailboxes.id, mailboxId));
  expect((await service.list(ctx)).items).toEqual([]);
  await db.update(messages).set({ createdAt: new Date(now.getTime() + 1000) }).where(eq(messages.id, id));
  expect((await service.list(ctx)).items.map(item => item.messageId)).toEqual([id]);
});

it("admitting a live share keeps the service's retired invoice out of Waiting", async () => {
  const { db, ctx, held, service } = await mailbox();
  await held({ fromName: "Billing" });
  const fresh = await held({ date: now });
  await db.update(messages).set({ createdAt: now, arrivedAt: now, unconfirmedHold: true }).where(eq(messages.id, fresh));
  expect((await service.list(ctx)).items.map(item => item.messageId)).toEqual([fresh]);
  await service.decide(ctx, fresh, { decision: "yes" });
  expect((await service.list(ctx)).items.map(item => item.messageId)).toEqual([]);
});
