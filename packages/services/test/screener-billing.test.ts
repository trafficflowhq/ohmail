import {
  accountSettings,
  accounts,
  contacts,
  mailboxFolders,
  mailboxes,
  messageBodies,
  messageInstances,
  messages,
  routingDecisions,
  readScreenerAdvice,
  rules,
  storeScreenerSuggestion,
} from "@trafficflow/db";
import { classifyUserPayload, type ClassifierPort, type ClassifierResult } from "@trafficflow/core";
import { CAP_CONFIDENCE, SCREENER_INPUT_LIMIT, screenerInputSize } from "@trafficflow/core/mail";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { materializeScreenerSuggestion } from "../src/dto/screener-suggestion.js";
import { ScreenerService } from "../src/index.js";
import { FakeAdapter, makeSuggestionCtx, seedMessage } from "./helpers.js";

const NEWS: ClassifierResult = {
  destination: "ohmail/News",
  confidence: 0.75,
  rationale: "An automated billing notice.",
  spam: false,
};
const SPAM = {
  destination: "ohmail/Quarantine",
  decision: "no",
  confidence: CAP_CONFIDENCE,
  spam: true,
  reasonCode: "impersonation",
  reasonBrand: "OpenAI",
};
const sender = "updates@unrelated.example";

async function heldBillingNotice() {
  const world = await makeSuggestionCtx();
  await world.db.insert(accounts).values({ id: world.accountId, name: "screener" });
  const messageId = await seedMessage(world.db, world.accountId, world.mailboxId, {
    from: sender,
    fromName: "ChatGPT Abrechnungsteam",
    subject: "Letzte Erinnerung: Die Zahlungsmethode ist abgelaufen",
    authVerdict: "signed_unaligned",
  });
  return { ...world, messageId };
}

describe("Screener advice for an impersonated billing notice", () => {
  it("overrides a model's News verdict before it is shown and stored", async () => {
    const world = await heldBillingNotice();
    const classify = vi.fn<ClassifierPort["classify"]>(async () => NEWS);
    const service = new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } });

    const answer = await service.suggest(world.ctx, { senders: [sender] });
    expect(answer.suggestions[0]).toMatchObject(SPAM);
    expect(classify).toHaveBeenCalledWith(
      expect.objectContaining({ senderFacts: expect.stringContaining("the sender claims to be OpenAI") }),
      expect.anything(),
    );
    const [stored] = await world.db
      .select()
      .from(routingDecisions)
      .where(eq(routingDecisions.messageId, world.messageId));
    expect(stored).toMatchObject({
      destination: SPAM.destination,
      confidence: expect.closeTo(SPAM.confidence),
      rationale: "",
      spam: true,
    });
    expect(readScreenerAdvice(stored!.senderReason)).toMatchObject({
      senderReason: SPAM.reasonCode, snapshot: { decision: SPAM.decision, reasonCode: SPAM.reasonCode },
    });
  });

  it("shows the same nonurgent decision at purchase, on the page and on the sync wire", async () => {
    const { db, ctx, accountId, messageId } = await heldBillingNotice();
    await db.update(messages).set({
      fromName: "PayPal", subject: "Document shared", authVerdict: "pass",
    }).where(eq(messages.id, messageId));
    const classify = vi.fn<ClassifierPort["classify"]>(async () => ({
      destination: "ohmail/Quarantine", confidence: 0.99, rationale: "A suspicious sender.", spam: true,
    }));
    const service = new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } });
    const fresh = (await service.suggest(ctx, { senders: [sender] })).suggestions[0]!;
    const [stored] = await db.select().from(routingDecisions).where(eq(routingDecisions.messageId, messageId));
    expect(stored).toMatchObject({ id: fresh.id, destination: fresh.destination, spam: fresh.spam, confidence: expect.closeTo(fresh.confidence) });
    const { id, decision, destination, confidence, spam, reasonCode } = fresh;
    const expected = { id, decision, destination, confidence, spam, ...(reasonCode ? { reasonCode } : {}) };
    expect(readScreenerAdvice(stored!.senderReason).snapshot).toMatchObject({ decision, confidence });
    expect((await service.suggest(ctx, { senders: [sender] })).suggestions[0]).toMatchObject(expected);
    expect((await service.list(ctx, {})).items[0]?.aiSuggestion).toMatchObject(expected);
    expect(await materializeScreenerSuggestion(db, accountId, id!)).toMatchObject(expected);
    expect(classify).toHaveBeenCalledOnce();
  });

  it("keeps the bought decision when the mailbox posture changes", async () => {
    const { db, ctx, accountId, messageId } = await heldBillingNotice();
    await db.update(messages).set({ fromName: "Newsletter", subject: "December news", authVerdict: "pass" })
      .where(eq(messages.id, messageId));
    await db.update(accountSettings).set({ ohboxPolicy: "people_and_replied" }).where(eq(accountSettings.accountId, accountId));
    const classify = vi.fn<ClassifierPort["classify"]>(async () => NEWS);
    const service = new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } });
    const [first] = (await service.suggest(ctx, { senders: [sender] })).suggestions;
    expect(first).toMatchObject({ decision: "yes", destination: NEWS.destination });
    await db.update(accountSettings).set({ ohboxPolicy: "people_only" }).where(eq(accountSettings.accountId, accountId));
    const expected = { id: first!.id, decision: "yes", destination: NEWS.destination, confidence: NEWS.confidence };
    expect((await service.suggest(ctx, { senders: [sender] })).suggestions[0]).toMatchObject(expected);
    expect((await service.list(ctx, {})).items[0]?.aiSuggestion).toMatchObject(expected);
    expect(await materializeScreenerSuggestion(db, accountId, first!.id!)).toMatchObject(expected);
    expect(classify).toHaveBeenCalledOnce();
  });

  it("sends only the bounded routing labels from the stored headers", async () => {
    const { db, ctx, accountId, messageId } = await heldBillingNotice();
    await db
      .update(messages)
      .set({ snippet: "Preview ".repeat(3000), hasAttachments: true })
      .where(eq(messages.id, messageId));
    const marker = "private-header-value-" + "a".repeat(3000);
    await db.insert(messageBodies).values({
      accountId,
      messageId,
      text: marker,
      html: marker,
      headers: {
        "list-unsubscribe": [marker],
        precedence: ["bulk " + marker],
        "auto-submitted": [marker],
        "reply-to": [marker],
        "authentication-results": [marker],
      },
    });
    const classify = vi.fn<ClassifierPort["classify"]>(async () => NEWS);
    await new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } }).suggest(ctx, {
      senders: [sender],
    });
    expect(classify).toHaveBeenCalledOnce();
    const input = classify.mock.calls[0]![0];
    const payload = classifyUserPayload(input);
    expect(screenerInputSize(input)).toBeLessThanOrEqual(SCREENER_INPUT_LIMIT);
    expect(payload.headersDigest).toBe("list-unsubscribe,precedence:bulk,auto-submitted,attachments");
    expect(JSON.stringify(payload)).not.toContain("private-header-value");
    expect(Object.keys(payload).sort()).toEqual([
      "fewShot",
      "from",
      "headersDigest",
      "senderFacts",
      "snippet",
      "subject",
    ]);
  });

  it("keeps an established correspondent's stored News on both suggestion paths", async () => {
    const world = await heldBillingNotice();
    const { db, accountId, mailboxId, ctx, messageId } = world;
    const [mailbox] = await db
      .select({ address: mailboxes.address })
      .from(mailboxes)
      .where(eq(mailboxes.id, mailboxId));
    const sentAt = new Date(ctx.now().getTime() - 60_000);
    await db
      .update(mailboxes)
      .set({ createdAt: new Date(sentAt.getTime() - 60_000) })
      .where(eq(mailboxes.id, mailboxId));
    await db
      .insert(mailboxFolders)
      .values({ accountId, mailboxId, folder: "Sent", uidvalidity: 7n, uidnext: 2n });
    const [sent] = await db
      .insert(messages)
      .values({
        accountId,
        mailboxId,
        bodyHash: "sent-bill",
        dedupKey: "sent-bill",
        subject: "Previous discussion",
        fromAddress: mailbox!.address,
        toAddresses: [{ name: null, address: sender }],
        date: sentAt,
        arrivedAt: sentAt,
        nativeLocator: { folder: "Sent", ref: "7:1" },
      })
      .returning();
    await db.insert(messageInstances).values({
      accountId,
      mailboxId,
      messageId: sent!.id,
      folder: "Sent",
      uidvalidity: 7n,
      uid: 1,
      isPrimary: true,
    });
    const id = await storeScreenerSuggestion(db, { accountId, messageId, ...NEWS, senderReason: "none" });
    const classify = vi.fn<ClassifierPort["classify"]>(async () => NEWS);
    const service = new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } });
    const expected = { id, destination: NEWS.destination, spam: false, reasonCode: "correspondent" };

    expect((await service.suggest(ctx, { senders: [sender] })).suggestions[0]).toMatchObject(expected);
    expect(classify).not.toHaveBeenCalled();
    expect(await materializeScreenerSuggestion(db, accountId, id)).toMatchObject(expected);
  });

  it.each(["contact", "accepted sender"])(
    "leaves a decided %s out of direct advice and sync",
    async (kind) => {
      const { db, accountId, ctx, messageId } = await heldBillingNotice();
      if (kind === "contact") {
        await db.insert(contacts).values({ accountId, address: sender, source: "person" });
      } else {
        await db.insert(rules).values({ accountId, kind: "sender", match: sender, destination: "INBOX" });
      }
      const classify = vi.fn<ClassifierPort["classify"]>(async () => NEWS);
      const service = new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } });
      expect((await service.list(ctx, {})).items).toHaveLength(0);
      expect((await service.suggest(ctx, { senders: [sender] })).suggestions).toHaveLength(0);
      expect(classify).not.toHaveBeenCalled();
      const id = await storeScreenerSuggestion(db, { accountId, messageId, ...NEWS, senderReason: "none" });
      expect(await materializeScreenerSuggestion(db, accountId, id)).toBeNull();
    },
  );

  it("corrects previously stored News advice on the page and on the sync wire without AI", async () => {
    const world = await heldBillingNotice();
    const id = await storeScreenerSuggestion(world.db, {
      accountId: world.accountId,
      messageId: world.messageId,
      ...NEWS,
      confidence: 0.5,
      senderReason: "brand_mismatch",
    });
    const service = new ScreenerService({ adapter: new FakeAdapter() });

    const page = await service.list(world.ctx, {});
    expect(page.items[0]?.aiSuggestion).toMatchObject({ id, ...SPAM });
    expect(await materializeScreenerSuggestion(world.db, world.accountId, id)).toMatchObject({ id, ...SPAM });
  });
});

it("leaves previously bought Spam for an abbreviated-domain invoice at the Screener", async () => {
  const { db, ctx, accountId, messageId } = await heldBillingNotice();
  const office = "office@lw-zh.example";
  await db.update(messages).set({
    fromAddress: office, fromName: "Linden Werkstatt Abrechnung", authVerdict: "pass",
    subject: "Letzte Erinnerung: Ihre Rechnung ist überfällig",
  }).where(eq(messages.id, messageId));
  const id = await storeScreenerSuggestion(db, {
    accountId, messageId, destination: "ohmail/Quarantine", confidence: 0.95,
    rationale: "", spam: true, senderReason: "impersonation",
  });
  const classify = vi.fn<ClassifierPort["classify"]>(async () => NEWS);
  const service = new ScreenerService({ adapter: new FakeAdapter(), classifier: { classify } });
  const held = { id, decision: "hold", destination: "ohmail/Screener", spam: false };
  expect((await service.list(ctx, {})).items[0]?.aiSuggestion).toMatchObject(held);
  expect((await service.suggest(ctx, { senders: [office] })).suggestions[0]).toMatchObject(held);
  expect(await materializeScreenerSuggestion(db, accountId, id)).toMatchObject(held);
  expect(classify).not.toHaveBeenCalled();
});
