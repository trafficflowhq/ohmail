import { describe, expect, it } from "vitest";
import { personalAt } from "../../../test/support/fixture-credentials.js";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import {
  accountSettings, accounts, folderState, mailboxFolders, mailboxes, messageBodies, messageInstances, messages, routingDecisions, readScreenerAdvice,
  SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_STATUS,
} from "@trafficflow/db";
import type { ClassifierResult } from "@trafficflow/core";
import { ScreenerService } from "../src/screener-service.js";
import { materializeScreenerSuggestion } from "../src/dto/screener-suggestion.js";
import type { ServiceContext } from "../src/context.js";

/**
 * Show the sender's aggregate warning, while applying the Spam cap to advice on the letter
 * that makes the urgent claim.
 */
const GATE = "ohmail/Screener";
const NOW = new Date(Date.UTC(2026, 9, 7, 12));
const SENDER = personalAt("fixture.mila", "gmail.com");

async function world(opts: { olderMarked: boolean; olderAdvised?: boolean }) {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `cap-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `me-${accountId.slice(0, 8)}@ohmail.test`, organizerRole: "organizer",
  }).returning();
  const held = async (at: Date, fromName: string, senderCheck: "none" | "impersonation") => {
    const [m] = await db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: randomUUID(), dedupKey: `cap:${randomUUID()}`,
      subject: senderCheck === "impersonation" ? "Ihre Zahlungsmethode ist abgelaufen" : "Ihre Karte",
      snippet: "", fromAddress: SENDER, fromName,
      senderCheck, senderCheckBrand: senderCheck === "impersonation" ? "PostFinance" : null,
      date: at, unread: true, createdAt: at, nativeLocator: { folder: GATE, ref: `1:${randomUUID().slice(0, 6)}` },
    }).returning();
    await db.insert(messageBodies).values({ messageId: m!.id, accountId: m!.accountId, text: "", html: null, headers: {} });
    await db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: GATE, observedFolder: GATE, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    return m!.id;
  };
  const older = await held(new Date(Date.UTC(2026, 9, 6, 8)), opts.olderMarked ? "PostFinance" : "Kundendienst",
    opts.olderMarked ? "impersonation" : "none");
  const newest = await held(new Date(Date.UTC(2026, 9, 6, 9)), "Kundendienst", "none");
  await db.insert(routingDecisions).values({
    accountId, messageId: opts.olderAdvised ? older : newest, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
    destination: "INBOX", confidence: 0.95, rationale: "a customer service desk", spam: false, status: SCREENER_SUGGESTION_STATUS,
  } as never);
  const ctx: ServiceContext = {
    db: db as never, accountId, userId: null, now: () => NOW, requestId: `cap-${randomUUID().slice(0, 8)}`,
  };
  return { ctx, newest };
}

describe("a letter’s identity evidence stays with that letter", () => {
  it("the newest letter keeps its advice and the row still warns about the older letter", async () => {
    const w = await world({ olderMarked: true });
    const { items } = await new ScreenerService({}).list(w.ctx, { limit: 50 });
    expect(items.map((i) => i.messageId)).toEqual([w.newest]);
    expect(items[0]!.checked).toEqual({ reason: "impersonation", brand: "PostFinance", domainShared: true });
    expect(items[0]!.aiSuggestion).toMatchObject({ destination: "INBOX", decision: "yes", confidence: 0.95 });
    expect(items[0]!.aiSuggestion!.reasonCode).toBeUndefined();
  });

  it("keeps the Spam cap for advice bought on the older urgent claim", async () => {
    const w = await world({ olderMarked: true, olderAdvised: true });
    const { items } = await new ScreenerService({}).list(w.ctx, { limit: 50 });
    expect(items.map((i) => i.messageId)).toEqual([w.newest]);
    expect(items[0]!.aiSuggestion).toMatchObject({
      destination: "ohmail/Quarantine", spam: true, reasonCode: "impersonation", reasonBrand: "PostFinance",
    });
  });

  it("CONTROL: with neither message marked the row says no fact and the advice stands as bought", async () => {
    const w = await world({ olderMarked: false });
    const { items } = await new ScreenerService({}).list(w.ctx, { limit: 50 });
    expect(items[0]!.checked).toBeUndefined();
    expect(items[0]!.aiSuggestion).toMatchObject({ destination: "INBOX", decision: "yes", confidence: 0.95 });
    expect(items[0]!.aiSuggestion!.reasonCode).toBeUndefined();
  });
});

/* A PRESSED PURCHASE STORES THE FACT THAT CAPPED IT (mail 0156), on this store too: the local engine's
   act reads it before it writes a rule. One purchase per press, so one lane: the other shop's advice is
   on record, answered from the store and still in the set the check reads. */
describe("a pressed purchase stores the fact that capped its suggestion", () => {
  const RECEIPTS: ClassifierResult = { destination: "ohmail/Receipts", confidence: 0.95, rationale: "an order receipt", spam: false };

  async function shops() {
    const db = await makeTestDb();
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: `why-${accountId.slice(0, 8)}` });
    await db.insert(accountSettings).values({ accountId, autoSuggestAt: NOW });
    const [mb] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: `me-${accountId.slice(0, 8)}@ohmail.test`, organizerRole: "organizer",
    }).returning();
    const held = async (from: string, subject: string) => {
      const [m] = await db.insert(messages).values({
        accountId, mailboxId: mb!.id, bodyHash: randomUUID(), dedupKey: `why:${randomUUID()}`,
        subject, snippet: "Thanks for shopping with us.", fromAddress: from, authVerdict: "pass", senderCheck: "none",
        date: NOW, unread: true, createdAt: NOW, nativeLocator: { folder: GATE, ref: `1:${randomUUID().slice(0, 6)}` },
      }).returning();
      await db.insert(messageBodies).values({ messageId: m!.id, accountId: m!.accountId, text: "", html: null, headers: {} });
      await db.insert(folderState).values({
        messageId: m!.id, accountId: m!.accountId, desiredFolder: GATE, observedFolder: GATE, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      });
      return m!.id;
    };
    const ctx: ServiceContext = {
      db: db as never, accountId, userId: null, now: () => NOW, requestId: `why-${randomUUID().slice(0, 8)}`,
    };
    const svc = new ScreenerService({ classifier: { classify: async () => RECEIPTS, screen: async () => RECEIPTS } });
    const stored = async (messageId: string) =>
      (await db.select().from(routingDecisions).where(eq(routingDecisions.messageId, messageId)))[0];
    return { db, accountId, held, ctx, svc, stored, mailbox: mb! };
  }

  it.each([
    ["bulletin", "correspondent"],
    ["organizer", "domain"],
  ])("keeps campaign advice consistent after writing to the %s", async (recipient, holdReason) => {
    const { db, accountId, held, ctx, mailbox } = await shops();
    const mailboxId = mailbox.id;
    const at = new Date(NOW.getTime() - 60_000);
    await db.update(mailboxes).set({ createdAt: new Date(at.getTime() - 60_000) }).where(eq(mailboxes.id, mailboxId));
    await db.insert(mailboxFolders).values({ accountId, mailboxId, folder: "Sent", uidvalidity: 7n, uidnext: 2n });
    const [sent] = await db.insert(messages).values({
      accountId, mailboxId, bodyHash: "prior", dedupKey: "prior", subject: "Plans",
      fromAddress: mailbox.address, toAddresses: [{ name: null, address: [recipient, "park-group.example"].join("@") }],
      date: at, arrivedAt: at, nativeLocator: { folder: "Sent", ref: "7:1" },
    }).returning();
    await db.insert(messageInstances).values({
      accountId, mailboxId, messageId: sent!.id, folder: "Sent", uidvalidity: 7n, uid: 1, isPrimary: true,
    });
    const sender = ["bulletin", "park-group.example"].join("@");
    const messageId = await held(sender, "Support our woodland");
    await db.update(messageBodies).set({
      headers: { precedence: ["bulk"] }, text: "Sign our petition today.",
    }).where(eq(messageBodies.messageId, messageId));
    const service = new ScreenerService({ classifier: { classify: async () => ({
      destination: "ohmail/Quarantine", confidence: 0.99, spam: true, rationale: "",
    }) } });
    const [fresh] = (await service.suggest(ctx, { senders: [sender] })).suggestions;
    const expected = { destination: "ohmail/Screener", decision: "hold", holdReason, spam: false };
    expect(fresh).toMatchObject(expected);
    expect.soft((await service.list(ctx, {})).items[0]?.aiSuggestion).toMatchObject(expected);
    expect.soft(await materializeScreenerSuggestion(db, accountId, fresh!.id!)).toMatchObject(expected);
    expect((await service.suggest(ctx, { senders: [sender] })).suggestions[0]).toMatchObject(expected);
  });

  it("one subject from two first-time shops: stored as the crowd's; a shop alone: stored as none", async () => {
    const w = await shops();
    const a = await w.held("orders@shop-a.example", "Your order has shipped");
    const b = await w.held("orders@shop-b.example", "Your order has shipped");
    await w.db.insert(routingDecisions).values({
      accountId: w.accountId, messageId: b, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: "ohmail/Quarantine", confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS,
      senderReason: "campaign",
    });
    const res = await w.svc.suggest(w.ctx, { senders: ["orders@shop-a.example", "orders@shop-b.example"] });
    expect(res.suggestions.find((s) => s.messageId === a)).toMatchObject({ destination: "ohmail/Quarantine", reasonCode: "campaign" });
    const stored = await w.stored(a);
    expect(stored).toMatchObject({ destination: "ohmail/Quarantine", spam: true });
    expect(readScreenerAdvice(stored!.senderReason).senderReason).toBe("campaign");

    const c = await w.held("orders@shop-c.example", "Your invoice for March");
    await w.svc.suggest(w.ctx, { senders: ["orders@shop-c.example"] });
    const ordinary = await w.stored(c);
    expect(ordinary).toMatchObject({ destination: "ohmail/Receipts" });
    expect(readScreenerAdvice(ordinary!.senderReason).senderReason).toBe("none");
  });
});
