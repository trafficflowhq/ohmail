import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  mailboxFolders,
  mailboxes,
  messageInstances,
  messages,
  routingDecisions,
  storeScreenerSuggestion,
} from "@trafficflow/db";
import type { ClassifierInput, ClassifierResult } from "@trafficflow/core";
import { materializeScreenerSuggestion } from "../src/dto/screener-suggestion.js";
import { ScreenerService } from "../src/index.js";
import { FakeAdapter, makeSuggestionCtx, seedMessage } from "./helpers.js";

const now = new Date(Date.UTC(2026, 6, 28, 12));
const mailbox = "reader" + "@workshop.invalid";
const colleague = "colleague" + "@workshop.invalid";
const subject = "Fwd: Trusted Partners meeting follow-up";
const snippet = "Can we go over this with the team on Thursday?";
const spam: ClassifierResult = {
  destination: "ohmail/Quarantine",
  spam: true,
  confidence: 0.72,
  rationale: "The forwarded message looks like unsolicited outreach.",
};

async function setup(address = mailbox, verdict = spam) {
  const w = await makeSuggestionCtx(now);
  await w.db
    .update(mailboxes)
    .set({
      address,
      createdAt: new Date(Date.UTC(2026, 6, 1)),
    })
    .where(eq(mailboxes.id, w.mailboxId));
  const inputs: ClassifierInput[] = [];
  const svc = new ScreenerService({
    adapter: new FakeAdapter(),
    classifier: {
      async classify(input) {
        inputs.push(input);
        return verdict;
      },
    },
  });
  const seed = (from: string, authVerdict: string | null, title = subject, preview = snippet) =>
    seedMessage(w.db, w.accountId, w.mailboxId, {
      from,
      authVerdict,
      subject: title,
      snippet: preview,
      date: now,
    });
  return { ...w, svc, seed, inputs };
}

describe("Screener suggestion evidence", () => {
  it("suggests Ohbox for an authenticated colleague forwarding business mail", async () => {
    const w = await setup();
    const id = await w.seed(colleague, "pass");
    const result = await w.svc.suggest(w.ctx, { senders: [colleague] });
    expect(result.suggestions[0]).toMatchObject({
      destination: "INBOX",
      decision: "yes",
      spam: false,
      confidence: 0.9,
      rationale: "",
    });
    expect(w.inputs[0]?.senderFacts ?? "").toContain("same custom domain");
    const [stored] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    expect(stored).toMatchObject({ destination: "INBOX", spam: false, confidence: 0.9 });
  });

  it("revises already stored Spam advice without asking the model again", async () => {
    const w = await setup();
    const messageId = await w.seed(colleague, "pass");
    const id = await storeScreenerSuggestion(w.db, {
      ...spam,
      accountId: w.accountId,
      messageId,
      senderReason: "none",
      snapshot: { ...spam, decision: "no" },
    });
    const expected = { destination: "INBOX", decision: "yes", spam: false, confidence: 0.9 };
    const repeat = await w.svc.suggest(w.ctx, { senders: [colleague] });
    expect(repeat.suggestions[0]).toMatchObject(expected);
    const page = await w.svc.list(w.ctx);
    expect(page.items[0]?.aiSuggestion).toMatchObject(expected);
    const delta = await materializeScreenerSuggestion(w.ctx.db, w.accountId, id);
    expect(delta).toMatchObject(expected);
    expect(w.inputs).toHaveLength(0);
  });

  it("keeps an authenticated colleague's forward in Ohbox even when the model calls it News", async () => {
    const w = await setup(mailbox, {
      destination: "ohmail/News",
      spam: false,
      confidence: 0.99,
      rationale: "A newsletter.",
    });
    await w.seed(colleague, "pass", "Fwd: Workshop newsletter");
    const result = await w.svc.suggest(w.ctx, { senders: [colleague] });
    expect(result.suggestions[0]).toMatchObject({ destination: "INBOX", decision: "yes", spam: false });
  });

  it("distinguishes a failed same-domain forgery from authenticated mail", async () => {
    const w = await setup();
    const forgery = "impostor" + "@workshop.invalid";
    await w.seed(forgery, "fail");
    await w.seed(colleague, "aligned");
    const result = await w.svc.suggest(w.ctx, { senders: [forgery, colleague] });
    expect(result.suggestions.map(({ destination, spam }) => [destination, spam])).toEqual([
      ["ohmail/Quarantine", true],
      ["INBOX", false],
    ]);
    expect(w.inputs.find((input) => input.from.address === forgery)?.senderFacts ?? "").not.toContain(
      "same custom domain",
    );
  });

  it("shows a weak Spam verdict on a shared free-mail domain, files nothing and gives no domain credit", async () => {
    const w = await setup("reader" + "@gmail.com");
    const sender = "stranger" + "@gmail.com";
    await w.seed(sender, "pass");
    const result = await w.svc.suggest(w.ctx, { senders: [sender] });
    expect(result.suggestions[0]).toMatchObject({
      destination: "ohmail/Screener",
      decision: "hold",
      spam: false,
      confidence: 0,
      modelSpam: true,
      rationale: spam.rationale,
    });
    expect(w.inputs[0]?.senderFacts ?? "").not.toContain("same custom domain");
  });

  it("distinguishes impersonation spam from a model-only verdict at the same confidence", async () => {
    const w = await setup();
    const ordinary = "colleague" + "@partner.invalid";
    const phishing = "support" + "@payments.invalid";
    await w.seed(ordinary, "pass");
    const id = await w.seed(
      phishing,
      "pass",
      "Action required for your payment method",
      "Verify your account now.",
    );
    await w.db.update(messages).set({ fromName: "PayPal" }).where(eq(messages.id, id));
    const result = await w.svc.suggest(w.ctx, { senders: [phishing, ordinary] });
    expect(result.suggestions[0]).toMatchObject({
      destination: "ohmail/Quarantine",
      decision: "no",
      spam: true,
      reasonCode: "impersonation",
      confidence: 0.9,
    });
    expect(result.suggestions[1]).toMatchObject({
      destination: "ohmail/Screener",
      decision: "hold",
      spam: false,
    });
  });

  it("shows a stranger’s original Spam score without needing a second signal", async () => {
    const w = await setup(mailbox, { ...spam, confidence: 0.99 });
    const stranger = "visitor" + "@partner.invalid";
    await w.seed(stranger, "pass", "Thursday meeting", "Can we meet after lunch?");
    const fresh = await w.svc.suggest(w.ctx, { senders: [stranger] });
    expect(fresh.suggestions[0]).toMatchObject({
      destination: "ohmail/Quarantine",
      spam: true,
      decision: "no",
      modelConfidence: 0.99,
      confidence: 0.99,
    });
    expect(fresh.suggestions[0]).not.toHaveProperty("holdReason");
  });

  it("rechecks previously bought high-confidence Spam without asking again", async () => {
    const w = await setup();
    const stranger = "visitor" + "@partner.invalid";
    const messageId = await w.seed(stranger, "pass", "Thursday meeting", "Can we meet after lunch?");
    const verdict = { ...spam, confidence: 0.99 };
    const id = await storeScreenerSuggestion(w.db, {
      ...verdict,
      accountId: w.accountId,
      messageId,
      senderReason: "none",
      snapshot: { ...verdict, decision: "no" },
    });
    const expected = { destination: "ohmail/Screener", decision: "hold", spam: false };
    expect((await w.svc.list(w.ctx)).items[0]?.aiSuggestion).toMatchObject(expected);
    expect(await materializeScreenerSuggestion(w.ctx.db, w.accountId, id)).toMatchObject(expected);
    expect(w.inputs).toHaveLength(0);
  });

  it("keeps an invoice question in Ohbox and recognizes a direct invoice", async () => {
    const w = await setup(mailbox, {
      destination: "ohmail/Receipts",
      spam: false,
      confidence: 0.99,
      rationale: "The subject mentions an invoice.",
    });
    const billing = "billing" + "@workshop.invalid";
    await w.seed(colleague, "pass", "Can we talk about the invoice on Thursday?");
    await w.seed(billing, "pass", "Invoice #741", "Payment is due in thirty days.");
    const result = await w.svc.suggest(w.ctx, { senders: [colleague, billing] });
    expect(result.suggestions.map(({ destination }) => destination)).toEqual(["INBOX", "ohmail/Receipts"]);
  });

  it("keeps a newsletter discussion in Ohbox and recognizes a direct newsletter", async () => {
    const w = await setup(mailbox, {
      destination: "ohmail/News",
      spam: false,
      confidence: 0.99,
      rationale: "The subject mentions a newsletter.",
    });
    const announcements = "announcements" + "@workshop.invalid";
    await w.seed(colleague, "pass", "Can we talk about the newsletter on Thursday?");
    await w.seed(announcements, "pass", "Workshop newsletter", "This month's workshop updates.");
    const result = await w.svc.suggest(w.ctx, { senders: [colleague, announcements] });
    expect(result.suggestions.map(({ destination }) => destination)).toEqual(["INBOX", "ohmail/News"]);
  });

  it("tells the classifier when the account wrote to another address on the sending domain", async () => {
    const verdict: ClassifierResult = {
      destination: "INBOX",
      spam: false,
      confidence: 0.92,
      rationale: "A work message.",
    };
    const w = await setup(mailbox, verdict);
    const sender = "colleague" + "@partner.invalid";
    await w.db.insert(mailboxFolders).values({
      accountId: w.accountId,
      mailboxId: w.mailboxId,
      folder: "Sent",
      uidvalidity: 1n,
      uidnext: 2n,
    });
    const sentId = await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: mailbox,
      folder: "Sent",
      date: now,
    });
    await w.db
      .update(messages)
      .set({
        toAddresses: [{ name: null, address: "contact" + "@partner.invalid" }],
      })
      .where(eq(messages.id, sentId));
    await w.db.insert(messageInstances).values({
      accountId: w.accountId,
      mailboxId: w.mailboxId,
      messageId: sentId,
      folder: "Sent",
      uidvalidity: 1n,
      uid: 1,
    });
    await w.seed(sender, "pass");
    await w.svc.suggest(w.ctx, { senders: [sender] });
    expect(w.inputs[0]?.senderFacts ?? "").toContain(
      "this account wrote to an address on the sender's domain",
    );
  });
});
