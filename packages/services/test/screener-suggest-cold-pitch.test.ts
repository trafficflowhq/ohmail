import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import {
  accountOfMailbox, accountOfMessage, accounts, mailboxFolders, mailboxes, messageBodies, messageInstances, messages,
  routingDecisions, SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_STATUS,
} from "@trafficflow/db";
import type { ClassifierPort, ClassifierInput, ClassifierResult } from "@trafficflow/core";
import { fakeSpendPort } from "./helpers/spend-port-fake.js";
import { ScreenerService } from "../src/index.js";
import { materializeScreenerSuggestion } from "../src/dto/screener-suggestion.js";
import { makeSuggestionCtx, seedMessage, FakeAdapter } from "./helpers.js";
import { PLANE_PRICING } from "./helpers/plane-pricing.js";

/**
 * A COLD SALES PITCH SENT AS A MAILING IS JUNK, NOT A LETTER FOR THE PERSON TO REVIEW.
 *
 * The shape that was left at "Needs you": a stranger's sales offer, written with a personal
 * salutation, sent through a bulk-sending service with a List-Unsubscribe header, to a mailbox
 * that never wrote to the sender or read their mail. The model answered Spam, as its instructions
 * say for cold outreach, and the sender check turned that answer into a hold because none of its
 * hard signals fired. The distribution headers with no relationship are that evidence now.
 *
 * A Spam answer of 90 percent and more is the answer, for whatever stranger's letter it was given:
 * nothing in the account speaks for that sender. Under 90 percent the controls stay with the
 * person: a stranger's personal letter without distribution headers and a transactional notice
 * never become Spam on such an answer alone. A reply to the account's own mail never does.
 */
const NOW = new Date(Date.UTC(2026, 11, 14, 12));
const SPAM: ClassifierResult = {
  destination: "ohmail/Quarantine", confidence: 0.93, spam: true, rationale: "Unsolicited sales offer from a stranger.",
};
/** The same answer from a model that is less sure. */
const LIKELY_SPAM: ClassifierResult = { ...SPAM, confidence: 0.85 };
const IS_SPAM = { decision: "no", destination: "ohmail/Quarantine", spam: true };

class FixedClassifier implements ClassifierPort {
  seen: ClassifierInput[] = [];
  constructor(private readonly result: ClassifierResult) {}
  async classify(i: ClassifierInput): Promise<ClassifierResult> {
    this.seen.push(i);
    return this.result;
  }
}

async function world(result: ClassifierResult = SPAM) {
  const w = await makeSuggestionCtx(NOW);
  await w.db.insert(accounts).values({ id: w.accountId, name: "screener-cold-pitch" });
  const classifier = new FixedClassifier(result);
  const credits = fakeSpendPort({ verdict: "ok", charged: true, attempt: "1" });
  return { ...w, classifier, svc: new ScreenerService({ adapter: new FakeAdapter(), classifier, credits, pricing: PLANE_PRICING }) };
}

type World = Awaited<ReturnType<typeof world>>;

interface Letter {
  from: string;
  fromName?: string;
  subject: string;
  snippet: string;
  headers?: Record<string, string[]>;
}

/** A letter this account sent from its Sent folder to `to`. */
async function sent(w: World, to: string, subject: string): Promise<void> {
  const at = new Date(Date.UTC(2026, 11, 10, 9));
  await w.db.update(mailboxes).set({ createdAt: new Date(Date.UTC(2026, 10, 1)) }).where(eq(mailboxes.id, w.mailboxId));
  await w.db.insert(mailboxFolders).values({
    mailboxId: w.mailboxId, accountId: accountOfMailbox(w.mailboxId), folder: "Sent", uidvalidity: 7n, uidnext: 9n,
  });
  const [copy] = await w.db.insert(messages).values({
    accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: "h", dedupKey: "sent:cold-pitch-1",
    subject, fromAddress: "mila@lichtgrat.example", messageIdHeader: "sent-1@own.example.test",
    date: at, arrivedAt: at, toAddresses: [{ name: null, address: to }], nativeLocator: { folder: "Sent", ref: "7:1" },
  }).returning();
  await w.db.insert(messageInstances).values({
    accountId: w.accountId, mailboxId: w.mailboxId, messageId: copy!.id, folder: "Sent", uidvalidity: 7n, uid: 1, isPrimary: true,
  });
}

async function hold(w: World, letter: Letter): Promise<string> {
  const id = await seedMessage(w.db, w.accountId, w.mailboxId, {
    from: letter.from, fromName: letter.fromName ?? null, subject: letter.subject, snippet: letter.snippet,
  });
  await w.db.insert(messageBodies).values({
    messageId: id, accountId: accountOfMessage(id), text: letter.snippet, headers: letter.headers ?? {},
  });
  return id;
}

const MAILING = {
  "list-unsubscribe": ["<https://mg.example.test/u/a1b2c3>, <mailto:unsubscribe@mg.example.test>"],
  "list-unsubscribe-post": ["List-Unsubscribe=One-Click"],
};

const GERMAN_PITCH: Letter = {
  from: "jana.berger@mg.gutschein-aktion.example.test",
  fromName: "Jana Berger | Gutschein Aktion",
  subject: "Ihre Marke als Partner unserer bundesweiten Januar-Aktion",
  snippet: "Sehr geehrter Herr Lindqvist, im Januar startet unsere bundesweite Gutschein-Aktion per Post "
    + "und Endkunden-E-Mail. Für Ihre Branche ist noch ein Partnerplatz frei, den ich Ihrer Marke gerne "
    + "reserviere. Die Teilnahme kostet einmalig einen festen Betrag. Darf ich Ihnen die Unterlagen schicken?",
  headers: MAILING,
};

const ENGLISH_PITCH: Letter = {
  from: "daniel.hart@mg.coupon-drive.example.test",
  fromName: "Daniel Hart",
  subject: "A partner slot for your brand in our nationwide January sale",
  snippet: "Dear Mr Lindqvist, our nationwide January sale reaches shoppers by post and consumer email, "
    + "and we keep one paid partner slot per category. I would like to offer yours to your brand. "
    + "Shall I send you the rates?",
  headers: { ...MAILING, precedence: ["bulk"] },
};

describe("a cold sales pitch sent as a mailing", () => {
  it.each([
    ["German", GERMAN_PITCH],
    ["English", ENGLISH_PITCH],
  ])("the %s pitch is answered as Spam, bought and on the next read", async (_language, letter) => {
    const w = await world();
    await hold(w, letter);
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    // The model's own score, high enough for automatic filing (0.9).
    expect(res.suggestions[0]).toMatchObject({ ...IS_SPAM, confidence: 0.93 });
    expect(w.classifier.seen[0]!.headersDigest).toContain("list-unsubscribe");
    const page = await w.svc.list(w.ctx, {});
    expect(page.items[0]!.aiSuggestion).toMatchObject(IS_SPAM);
  });

  it("a less sure answer is advice the person sees, never sure enough for automatic filing", async () => {
    const w = await world(LIKELY_SPAM);
    await hold(w, ENGLISH_PITCH);
    const res = await w.svc.suggest(w.ctx, { senders: [ENGLISH_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject(IS_SPAM);
    expect(res.suggestions[0]!.confidence).toBeLessThan(0.9);
  });
});

describe("letters that still reach the person or wait for them", () => {
  it.each([
    ["a customer question", {
      from: "ruth.okafor@private-mail.example.test",
      subject: "Question about your consulting hours",
      snippet: "Dear Mr Lindqvist, I found your website and would like to know whether you also advise "
        + "small teams. Could we talk next week?",
    }],
    ["a job application", {
      from: "tobias.renner@private-mail.example.test",
      subject: "Bewerbung als Projektassistent",
      snippet: "Sehr geehrter Herr Lindqvist, mit großem Interesse habe ich Ihre Ausschreibung gelesen und "
        + "sende Ihnen meine Unterlagen.",
    }],
    ["a supplier's invoice sent through a mailing service", {
      from: "billing@mg.druckerei-nord.example.test",
      subject: "Ihre Rechnung für den Auftrag vom Dezember",
      snippet: "Sehr geehrter Herr Lindqvist, anbei erhalten Sie die Rechnung für Ihren Druckauftrag.",
      headers: MAILING,
    }],
  ])("%s is held for the person when the model says Spam", async (_label, letter: Letter) => {
    const likely = await world(LIKELY_SPAM);
    await hold(likely, letter);
    const res = await likely.svc.suggest(likely.ctx, { senders: [letter.from] });
    expect(res.suggestions[0]).toMatchObject({ decision: "hold", destination: "ohmail/Screener", spam: false });
    // At 90 percent and more the answer stands: nobody in this account ever had to do with the sender.
    const sure = await world();
    await hold(sure, letter);
    const said = await sure.svc.suggest(sure.ctx, { senders: [letter.from] });
    expect(said.suggestions[0]).toMatchObject(IS_SPAM);
  });

  it("a supplier's invoice the model files as a receipt keeps that answer", async () => {
    const w = await world({ destination: "ohmail/Receipts", confidence: 0.9, spam: false, rationale: "An invoice." });
    const letter: Letter = {
      from: "billing@mg.druckerei-nord.example.test",
      subject: "Ihre Rechnung für den Auftrag vom Dezember",
      snippet: "Sehr geehrter Herr Lindqvist, anbei erhalten Sie die Rechnung für Ihren Druckauftrag.",
      headers: MAILING,
    };
    await hold(w, letter);
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(res.suggestions[0]).toMatchObject({ decision: "yes", destination: "ohmail/Receipts", spam: false });
  });

  it.each([
    [LIKELY_SPAM, { decision: "yes", destination: "INBOX", reasonCode: "correspondent" }],
    [SPAM, { decision: "hold", destination: "ohmail/Screener", spam: false, holdReason: "correspondent" }],
  ])("a reply to a letter the account sent is never Spam, mailing headers or not", async (answer, advice) => {
    const w = await world(answer);
    await sent(w, "sales@mg.messebau.example.test", "Angebot Messestand");
    await hold(w, {
      from: "sales@mg.messebau.example.test",
      subject: "Re: Angebot Messestand",
      snippet: "Sehr geehrter Herr Lindqvist, vielen Dank für Ihre Anfrage. Anbei unser Angebot.",
      headers: MAILING,
    });
    const res = await w.svc.suggest(w.ctx, { senders: ["sales@mg.messebau.example.test"] });
    expect(res.suggestions[0]).toMatchObject(advice);
  });

  it("a mailing-list post is held for the person when the model says Spam", async () => {
    const w = await world(LIKELY_SPAM);
    const letter: Letter = {
      from: "anna@community.example.test",
      subject: "Meetup next Thursday",
      snippet: "Who is coming to the meetup? Bring your questions.",
      headers: { ...MAILING, "list-id": ["<meetup.community.example.test>"] },
    };
    await hold(w, letter);
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(res.suggestions[0]).toMatchObject({ decision: "hold", destination: "ohmail/Screener", spam: false });
  });

  it("a mailing from a sender whose other letter the person read is held, whatever order they arrived in", async () => {
    const w = await world();
    await hold(w, { ...ENGLISH_PITCH, subject: "This week's picks", snippet: "Hello, here are this week's picks." });
    // Read, and stored after the held letter: the first sync of a new mailbox can store old mail last.
    await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: ENGLISH_PITCH.from, subject: "Last week's picks", snippet: "Hello, here are last week's picks.",
      folder: "INBOX", unread: false,
    });
    const res = await w.svc.suggest(w.ctx, { senders: [ENGLISH_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject({ decision: "hold", destination: "ohmail/Screener", spam: false });
  });

  it("stored Spam advice on a mailing from a domain the account wrote to reads back as a hold", async () => {
    const w = await world();
    await sent(w, "info@messebau.example.test", "Anfrage Messestand");
    const id = await hold(w, {
      from: "news@messebau.example.test",
      subject: "Neuigkeiten aus dem Messebau",
      snippet: "Sehr geehrter Herr Lindqvist, unsere neuen Messestände sind da.",
      headers: MAILING,
    });
    // Advice stored before the sender check guarded Spam answers: the model's raw verdict.
    const [row] = await w.db.insert(routingDecisions).values({
      accountId: w.accountId, messageId: id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: "ohmail/Quarantine", confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS,
    } as never).returning();
    const held = { decision: "hold", destination: "ohmail/Screener", spam: false };
    const page = await w.svc.list(w.ctx, {});
    expect.soft(page.items[0]!.aiSuggestion).toMatchObject(held);
    // The sync delta reads the same stored row the same way.
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, row!.id)).toMatchObject(held);
  });
});
