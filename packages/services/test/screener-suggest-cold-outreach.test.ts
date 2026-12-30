import { describe, it, expect, onTestFinished, vi } from "vitest";
import { carryDialect } from "@trafficflow/db/dialect";
import { randomUUID } from "node:crypto";
import { SHARED_PROVIDER_DOMAINS } from "@trafficflow/core/rule-order";
import { eq } from "drizzle-orm";
import {
  accountOfMailbox, accountOfMessage, accounts, accountSettings, mailboxFolders, mailboxes, messageBodies, messageInstances, messages, routingDecisions, rules, threads,
  changeScreenerLearning, recordScreenerChoice, ADVISORY_HOLD_REASONS as STORED_ADVISORY_HOLD_REASONS, readScreenerAdvice, storeScreenerSuggestion,
} from "@trafficflow/db";
import type { ClassifierPort, ClassifierInput, ClassifierResult } from "@trafficflow/core";
import { ADVISORY_HOLD_REASONS, SCREENING_PREFIX, coerceScreeningResult } from "@trafficflow/core/mail";
import { fakeSpendPort } from "./helpers/spend-port-fake.js";
import { ScreenerService } from "../src/index.js";
import { materializeScreenerSuggestion } from "../src/dto/screener-suggestion.js";
import { makeSuggestionCtx, seedMessage, FakeAdapter } from "./helpers.js";
import { PLANE_PRICING } from "./helpers/plane-pricing.js";

/**
 * A STRANGER'S SALES PITCH IS SPAM ADVICE, WHETHER IT CAME THROUGH A MAILING TOOL OR ONE TO ONE.
 *
 * The shape that was left at "Needs you": a personal-looking sender at a small company writes for
 * the first time, greets politely, introduces themselves and the team's service for companies,
 * points to examples on the website and to a link where the first step (an analysis of the
 * reader's company) can be started, and signs with a name. The model answers Spam, as its
 * instructions say for cold sales outreach. With an unsubscribe header the mailing signal let that
 * answer stand; without one (many pitches are sent one to one) the sender check held it. The
 * pitch's own shape, an offer of the sender's services together with a sales step aimed at the
 * reader's business, now lets the Spam answer stand as advice, below every automatic filing bar.
 *
 * The controls get the same Spam answer, the worst case: a first contact about a real matter, a
 * prospective client asking for the reader's services, a job application, a reply to the
 * account's own letter, a sender whose mail was read before, a mailing-list post and an invoice
 * stay as they were.
 */
const NOW = new Date(Date.UTC(2026, 11, 14, 18));
const SPAM: ClassifierResult = {
  destination: "ohmail/Quarantine", confidence: 0.92, spam: true, rationale: "A stranger's sales offer.",
};

class FixedClassifier implements ClassifierPort {
  seen: ClassifierInput[] = [];
  constructor(private readonly result: ClassifierResult) {}
  async classify(input: ClassifierInput): Promise<ClassifierResult> {
    this.seen.push(input);
    return this.result;
  }
}

async function world(result: ClassifierResult = SPAM) {
  const w = await makeSuggestionCtx(NOW);
  await w.db.insert(accounts).values({ id: w.accountId, name: "screener-cold-outreach" });
  const credits = fakeSpendPort({ verdict: "ok", charged: true, attempt: "1" });
  const classifier = new FixedClassifier(result);
  const svc = new ScreenerService({
    adapter: new FakeAdapter(), classifier, credits, pricing: PLANE_PRICING,
  });
  return { ...w, svc, classifier };
}

type World = Awaited<ReturnType<typeof world>>;

interface Letter {
  from: string;
  fromName?: string;
  subject: string;
  text: string;
  headers?: Record<string, string[]>;
}

async function hold(w: World, letter: Letter): Promise<string> {
  const id = await seedMessage(w.db, w.accountId, w.mailboxId, {
    from: letter.from, fromName: letter.fromName ?? null, subject: letter.subject, snippet: letter.text.slice(0, 200),
  });
  await w.db.insert(messageBodies).values({
    messageId: id, accountId: accountOfMessage(id), text: letter.text, headers: letter.headers ?? {},
  });
  return id;
}

/** A letter this account sent from its Sent folder to `to`. */
async function sent(w: World, to: string, subject: string): Promise<void> {
  const at = new Date(Date.UTC(2026, 11, 10, 9));
  await w.db.update(mailboxes).set({ createdAt: new Date(Date.UTC(2026, 10, 1)) }).where(eq(mailboxes.id, w.mailboxId));
  await w.db.insert(mailboxFolders).values({
    mailboxId: w.mailboxId, accountId: accountOfMailbox(w.mailboxId), folder: "Sent", uidvalidity: 7n, uidnext: 9n,
  });
  const [copy] = await w.db.insert(messages).values({
    accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: "h", dedupKey: "sent:cold-outreach-1",
    subject, fromAddress: "mila@lichtgrat.example", messageIdHeader: "sent-1@own.example.test",
    date: at, arrivedAt: at, toAddresses: [{ name: null, address: to }], nativeLocator: { folder: "Sent", ref: "7:1" },
  }).returning();
  await w.db.insert(messageInstances).values({
    accountId: w.accountId, mailboxId: w.mailboxId, messageId: copy!.id, folder: "Sent", uidvalidity: 7n, uid: 1, isPrimary: true,
  });
}

const UNSUBSCRIBE = {
  "list-unsubscribe": ["<https://send.bildwerk-studio.example/u/k7>, <mailto:abmelden@bildwerk-studio.example>"],
  "list-unsubscribe-post": ["List-Unsubscribe=One-Click"],
};

const GERMAN_PITCH: Letter = {
  from: "lea.fankhauser@bildwerk-studio.example",
  fromName: "Lea Fankhauser",
  subject: "Zusammenarbeit mit Ihrem Unternehmen",
  text: "Guten Tag\n\nIch bin Lea und gehöre zu einem kleinen Studio, das Erklärfilme für Unternehmen in "
    + "der Schweiz und in Deutschland produziert. Sie müssen dafür nichts drehen: Wir arbeiten mit den "
    + "Bildern und Texten, die Sie schon haben.\n\nArbeitsproben finden Sie auf unserer Website unter "
    + "«Referenzen». Als ersten Schritt erstellen wir eine kurze Analyse Ihres Unternehmens, die Sie hier "
    + "anfordern können: bildwerk-studio.example/start\n\nFreundliche Grüsse\nLea Fankhauser\nbildwerk-studio.example",
};

const ENGLISH_PITCH: Letter = {
  from: "sam.whitfield@northlight-films.example",
  fromName: "Sam Whitfield",
  subject: "We would love to work with you",
  text: "Hello,\n\nI'm Sam and I work in a small team that creates explainer videos for companies in the UK "
    + "and across Europe. No filming is needed: we work from the material your business already has.\n\n"
    + "You can find examples on our website under 'Work'. The first step is a free analysis of your company, "
    + "which you can start here: northlight-films.example/get-started\n\nKind regards,\nSam Whitfield\nnorthlight-films.example",
};

/** An address at a shared mail provider, built at run time: fixtures name no real provider's mailbox. */
const atSharedProvider = (local: string): string => [local, "gmail.com"].join("@");

const decided = { decision: "no", destination: "ohmail/Quarantine", spam: true };
const held = { decision: "hold", destination: "ohmail/Screener", spam: false };

describe("a stranger's sales pitch the model calls Spam", () => {
  it.each([
    ["German, with an unsubscribe header", { ...GERMAN_PITCH, headers: UNSUBSCRIBE }],
    ["German, sent one to one", GERMAN_PITCH],
    ["English, with an unsubscribe header", { ...ENGLISH_PITCH, headers: UNSUBSCRIBE }],
    ["English, sent one to one", ENGLISH_PITCH],
    // A sending service that also stamps a list marker is still one sender's pitch.
    ["German, with a list marker", { ...GERMAN_PITCH, headers: { ...UNSUBSCRIBE, "list-id": ["<kunden.bildwerk-studio.example>"] } }],
  ])("%s is Spam advice, bought and on the next read", async (_label, letter: Letter) => {
    const w = await world();
    await hold(w, letter);
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(res.suggestions[0]).toMatchObject(decided);
    // Advice the person sees, never confident enough for automatic filing (0.9) or a sender rule.
    expect(res.suggestions[0]!.confidence).toBeLessThan(0.9);
    const page = await w.svc.list(w.ctx, {});
    expect(page.items[0]!.aiSuggestion).toMatchObject(decided);
  });

  it("a pitch the model declines as unwanted stays screened out, not left for review", async () => {
    const w = await world({ destination: "ohmail/Screened", confidence: 0.8, spam: false, rationale: "Unwanted offer." });
    await hold(w, GERMAN_PITCH);
    const res = await w.svc.suggest(w.ctx, { senders: [GERMAN_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject({ decision: "no", destination: "ohmail/Screened", spam: false });
  });
});

describe("first contacts that still wait for the person when the model says Spam", () => {
  it.each([
    ["a stranger's question about a real matter", {
      from: "ruth.okafor@private-mail.example",
      subject: "Frage zu Ihrem Vortrag",
      text: "Guten Tag\n\nIch habe Ihren Vortrag in Bern gehört und eine Frage zu den Folien: Darf ich die "
        + "Grafik zur Zustellung in meiner Masterarbeit zitieren?\n\nFreundliche Grüsse\nRuth Okafor",
    }],
    ["a prospective client asking for the reader's services", {
      from: "vorstand@turnverein-aarberg.example",
      subject: "Anfrage für einen Vereinsfilm",
      text: "Guten Tag\n\nWir sind ein Turnverein und suchen jemanden, der für unser Jubiläum einen kurzen Film "
        + "erstellt. Beispiele unserer Anlässe finden Sie auf unserer Website. Könnten Sie uns ein Angebot "
        + "machen? Gerne vereinbaren wir einen Termin.\n\nFreundliche Grüsse\nDer Vorstand",
    }],
    ["a prospective client writing in English", {
      from: "hannah.cole@private-mail.example",
      subject: "Help with our launch video",
      text: "Hi,\n\nwe are a two-person bakery and we're looking for someone to make a short video for our "
        + "shop opening. Could you send us a quote? Happy to book a call.\n\nThanks,\nHannah",
    }],
    ["a job application", {
      from: "tobias.renner@private-mail.example",
      subject: "Bewerbung als Projektassistent",
      text: "Sehr geehrte Damen und Herren\n\nIch habe fünf Jahre als Assistent für Unternehmen in der "
        + "Region gearbeitet und bewerbe mich auf Ihre Ausschreibung. Gerne vereinbaren wir einen Termin für "
        + "ein Gespräch.\n\nFreundliche Grüsse\nTobias Renner",
    }],
    ["a mailing-list post", {
      from: "anna@community.example",
      subject: "Meetup next Thursday",
      text: "Who is coming to the meetup? Bring your questions and your laptop.",
      headers: { ...UNSUBSCRIBE, "list-id": ["<meetup.community.example>"] },
    }],
    ["a supplier's invoice", {
      from: "buchhaltung@druckerei-nord.example",
      subject: "Ihre Rechnung für den Auftrag vom Dezember",
      text: "Guten Tag\n\nAnbei erhalten Sie die Rechnung für Ihren Druckauftrag. Wir drucken für Unternehmen "
        + "in der ganzen Schweiz.\n\nFreundliche Grüsse",
      headers: UNSUBSCRIBE,
    }],
  ])("%s is held", async (_label, letter: Letter) => {
    const w = await world();
    await hold(w, letter);
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(res.suggestions[0]).toMatchObject(held);
  });

  it("a reply from a company the account wrote to reaches the Ohbox, sales words or not", async () => {
    const w = await world();
    await sent(w, GERMAN_PITCH.from, "Anfrage Erklärfilm");
    await hold(w, { ...GERMAN_PITCH, subject: "Re: Anfrage Erklärfilm" });
    const res = await w.svc.suggest(w.ctx, { senders: [GERMAN_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject({ decision: "yes", destination: "INBOX", reasonCode: "correspondent" });
  });

  it("a newsletter from a sender whose mail the person read before is held", async () => {
    const w = await world();
    await hold(w, { ...ENGLISH_PITCH, headers: UNSUBSCRIBE });
    await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: ENGLISH_PITCH.from, subject: "Our autumn showreel", snippet: "Here is what we made this autumn.",
      folder: "INBOX", unread: false,
    });
    const res = await w.svc.suggest(w.ctx, { senders: [ENGLISH_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject(held);
  });
});

/*
 * GENUINE FIRST CONTACTS THAT SAY WHAT THEIR OWN COMPANY DOES. Each describes its business and uses
 * an everyday step (a call, an appointment, "work with you", "get started"), but proposes nothing
 * aimed at the reader's own business. The model's Spam answer is held for them, as before.
 */
const EVERYDAY: Array<[string, Letter]> = [
  ["a client asking for an offer, describing its business", {
    from: "peter.meier@moebel-meier.example", subject: "Anfrage neue Website",
    text: "Guten Tag\n\nWir sind ein kleiner Betrieb und produzieren Möbel für Hotels und Restaurants. Für unsere neue "
      + "Website würden wir gerne mit Ihnen zusammenarbeiten. Könnten Sie uns eine Offerte senden? Gerne vereinbaren wir "
      + "einen Termin.\n\nFreundliche Grüsse\nPeter Meier",
  }],
  ["a price inquiry", {
    from: "info@treuhand-seeland.example", subject: "Preisanfrage",
    text: "Guten Tag, wir unterstützen Unternehmen in der Region bei der Buchhaltung und möchten unsere Website "
      + "erneuern. Was würde das kosten? Gerne können wir einen Termin vereinbaren. Freundliche Grüsse",
  }],
  ["an agency hiring a freelancer", {
    from: "nora@pixelhaus-agency.example", subject: "Project inquiry",
    text: "Hi,\n\nwe are a small agency that builds websites for companies in Zurich. We'd love to work with you on a "
      + "client project in January. What are your rates? Could we schedule a call this week?\n\nBest, Nora",
  }],
  ["a supplier's new contact", {
    from: "sandra.huber@druckerei-nord.example", subject: "Ihre neue Ansprechpartnerin",
    text: "Guten Tag\n\nIch bin ab Januar Ihre neue Ansprechpartnerin bei der Druckerei Nord. Wir drucken seit 30 Jahren "
      + "für Unternehmen in der ganzen Schweiz und freuen uns auf die weitere Zusammenarbeit. Gerne vereinbaren wir einen "
      + "Termin, um Ihre Aufträge für das nächste Jahr zu besprechen.\n\nFreundliche Grüsse\nSandra Huber",
  }],
  ["a recruiter about a posted role", {
    from: "leo@talentbridge.example", subject: "Your engineering role",
    text: "Hi,\n\nI saw your engineering role. We help startups and founders hire engineers, and I have two strong "
      + "candidates. Would you be open to a quick call?\n\nBest, Leo",
  }],
  ["a partner answering a proposal in a new letter", {
    from: atSharedProvider("partner.reply"), subject: "Your proposal",
    text: "Hi,\n\nthanks for the proposal you sent last week. We help brands with distribution and we'd love to work "
      + "with you on this. Can we book a call to go through the numbers?\n\nBest, Ana",
  }],
  ["a journalist", {
    from: "mia@founders-podcast.example", subject: "Interview request",
    text: "Hello,\n\nI'm a journalist and I produce a weekly podcast for founders. I'd love to feature your product. "
      + "Would you be up for a 20-minute call next week?\n\nThanks, Mia",
  }],
  ["a journalist writing in German", {
    from: "redaktion@wirtschaftsblatt.example", subject: "Anfrage Interview",
    text: "Guten Tag\n\nIch schreibe als Journalistin für Unternehmen und Gründer und würde gerne mit Ihnen "
      + "zusammenarbeiten für einen Artikel. Hätten Sie Zeit für ein kurzes Gespräch? Wir könnten einen Termin vereinbaren.",
  }],
  ["a freelancer offering to work together", {
    from: "sofia@texte-sofia.example", subject: "Zusammenarbeit",
    text: "Guten Tag\n\nIch bin freiberufliche Texterin und schreibe seit acht Jahren für Unternehmen und Agenturen. "
      + "Ich würde gerne mit Ihnen zusammenarbeiten. Arbeitsproben finden Sie auf meiner Website.\n\nHerzliche Grüsse\nSofia",
  }],
  ["an unsolicited application", {
    from: "grafik@studio-lena.example", subject: "Initiativbewerbung Grafik",
    text: "Guten Tag\n\nIch bin Grafikerin und gestalte seit Jahren für Firmen. Ich würde gerne mit Ihnen "
      + "zusammenarbeiten.\n\nGrüsse",
  }],
  ["a helpdesk reply", {
    from: "support@acme-helpdesk.example", subject: "[Ticket 4821] Your question about exports",
    text: "Hi,\n\nthanks for reaching out to Acme support. Our team helps companies like yours move their data. Your "
      + "export is now fixed. If you'd like a walkthrough, book a call with our onboarding team.\n\nBest, Acme Support",
  }],
  ["a subscribed newsletter with a list marker", {
    from: "news@numbersapp.example", subject: "December product update",
    text: "This month: new reports. We help businesses track their numbers in one place. Start your free trial or book "
      + "a demo with our team. Read more on our blog.",
    headers: { ...UNSUBSCRIBE, "list-id": ["<news.numbersapp.example>"] },
  }],
  ["a consultant answering the reader's web-form enquiry", {
    from: "beratung@kmu-digital.example", subject: "Ihre Anfrage",
    text: "Guten Tag\n\nVielen Dank für Ihre Anfrage über unser Kontaktformular. Wir begleiten KMU bei der "
      + "Digitalisierung. Gerne biete ich Ihnen ein kostenloses Erstgespräch für Ihr Unternehmen an.\n\n"
      + "Freundliche Grüsse\nMarc Imhof",
  }],
  ["a welcome after a trial sign-up", {
    from: "hello@ledgerly.example", subject: "Welcome to Ledgerly",
    text: "Welcome aboard! We help small businesses send invoices in minutes. Click here to get started with your account.",
  }],
];

describe("genuine first contacts in a business's own words, when the model says Spam", () => {
  it.each(EVERYDAY)("%s is held", async (_label, letter) => {
    const w = await world();
    await hold(w, letter);
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(res.suggestions[0]).toMatchObject(held);
  });
});

describe("a pitch from a company the person already reads", () => {
  it("is held when mail from another address at the same domain was read", async () => {
    const w = await world();
    await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: "rechnung@bildwerk-studio.example", subject: "Rechnung November", snippet: "Anbei die Rechnung.",
      folder: "INBOX", unread: false,
    });
    await hold(w, GERMAN_PITCH);
    const res = await w.svc.suggest(w.ctx, { senders: [GERMAN_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject(held);
  });

  it("is still Spam advice when the read mail is from someone else at a shared mail provider", async () => {
    const w = await world();
    await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: atSharedProvider("read.before"), subject: "Fotos vom Wochenende", snippet: "Hier sind die Fotos.",
      folder: "INBOX", unread: false,
    });
    const from = atSharedProvider("studio.pitch");
    await hold(w, { ...GERMAN_PITCH, from });
    const res = await w.svc.suggest(w.ctx, { senders: [from] });
    expect(res.suggestions[0]).toMatchObject(decided);
  });
});

describe("a pitch already held before the check knew its shape", () => {
  /** The advice a purchase stored when the check still held the model's Spam answer. */
  async function storedHold(w: World, letter: Letter): Promise<string> {
    const messageId = await hold(w, letter);
    return storeScreenerSuggestion(w.db as never, {
      accountId: w.accountId, messageId, destination: "ohmail/Screener", confidence: 0, rationale: "", spam: false,
      senderReason: "billing_advisory",
      snapshot: { decision: "hold", destination: "ohmail/Screener", spam: false, confidence: 0 },
    });
  }

  it("reads back as Spam advice on the page and in the sync delta, and is not filed", async () => {
    const w = await world();
    const rowId = await storedHold(w, GERMAN_PITCH);
    const page = await w.svc.list(w.ctx, {});
    expect(page.items[0]!.aiSuggestion).toMatchObject(decided);
    expect(page.items[0]!.aiSuggestion!.confidence).toBeLessThan(0.9);
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, rowId)).toMatchObject(decided);
    // The stored row is unchanged: confidence 0 is what automatic filing reads.
    const [row] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.id, rowId));
    expect(row).toMatchObject({ destination: "ohmail/Screener", confidence: 0 });
  });

  it("stays held for a letter that is no pitch", async () => {
    const w = await world();
    const rowId = await storedHold(w, EVERYDAY[0]![1]);
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(held);
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, rowId)).toMatchObject(held);
  });

  it("stays held for a company the account wrote to, on the page and in the sync delta", async () => {
    const w = await world();
    await sent(w, "info@bildwerk-studio.example", "Anfrage Erklärfilm");
    const rowId = await storedHold(w, GERMAN_PITCH);
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(held);
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, rowId)).toMatchObject(held);
  });
});

describe("a pitch held because its sender was read, after that letter is gone", () => {
  it("is stored as the check's own spam hold and reads back as Spam advice", async () => {
    const w = await world();
    const readId = await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: GERMAN_PITCH.from, subject: "Alt", snippet: "alt", folder: "INBOX", unread: false,
    });
    const heldId = await hold(w, GERMAN_PITCH);
    const res = await w.svc.suggest(w.ctx, { senders: [GERMAN_PITCH.from] });
    expect(res.suggestions[0]).toMatchObject(held);
    const [row] = await w.db.select({ senderReason: routingDecisions.senderReason, confidence: routingDecisions.confidence })
      .from(routingDecisions).where(eq(routingDecisions.messageId, heldId));
    expect(readScreenerAdvice(row!.senderReason).senderReason).toBe("spam_hold");
    await w.db.update(messages).set({ deletedAt: new Date(NOW.getTime()) }).where(eq(messages.id, readId));
    const page = await w.svc.list(w.ctx, {});
    expect(page.items[0]!.aiSuggestion).toMatchObject(decided);
    expect(row!.confidence).toBe(0);
  });
});

it("the database refuses automatic action on the same advisory reasons the sender check stores", () => {
  expect([...STORED_ADVISORY_HOLD_REASONS]).toEqual([...ADVISORY_HOLD_REASONS]);
});

const followUp: Letter = {
  from: "mira@birchworks.example", subject: "Re: Joris?",
  text: "Zum Abschluss noch eine Frage: Wäre eine Vergütung pro Abschluss später denkbar? Viele Grüße, Mira, Birkenbüro",
};
const promotion: Letter = {
  from: "post@lanternshop.example", subject: "Zu Weihnachten sparen Sie 22 % auf Lampen",
  text: "Entdecken Sie unsere Winterkollektion.", headers: { "list-id": ["<winter.lanternshop.example>"] },
};

describe("the screening question and the advice that comes back", () => {
  it.each([
    ["a supposed reply", followUp, "work", decided],
    ["a promotion called junk", promotion, "promotion", decided],
    ["a promotion called News", promotion, "newsletter", { decision: "yes", destination: "ohmail/News", spam: false }],
    ["a model judgement without pitch words", { ...followUp, subject: "Expansion", text: "Reach more regions with us." }, "promotion", decided],
  ] as const)("keeps %s as advice only", async (_label, letter, topic, expected) => {
    expect(SCREENING_PREFIX).toContain("cold sales");
    expect(SCREENING_PREFIX).toContain("promotional bulk");
    const w = await world(coerceScreeningResult({ ...expected, topic, confidence: 0.98, rationale: "Commercial outreach." }));
    const id = await hold(w, letter);
    const [thread] = await w.db.insert(threads).values({ accountId: w.accountId }).returning();
    await w.db.update(messages).set({ threadId: thread!.id }).where(eq(messages.id, id));
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(w.classifier.seen.map(input => input.subject)).toEqual([letter.subject]);
    expect.soft(res.suggestions[0]).toMatchObject(expected);
    const [row] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    expect.soft(readScreenerAdvice(row!.senderReason).snapshot).toMatchObject(expected);
    expect.soft(row!.confidence).toBeLessThan(0.9);
    const page = await w.svc.list(w.ctx, {});
    expect.soft(page.items[0]!.aiSuggestion).toMatchObject(expected);
    expect.soft(await materializeScreenerSuggestion(w.db as never, w.accountId, row!.id)).toMatchObject(expected);
    expect(await w.db.select().from(rules)).toHaveLength(0);
  });

  it.each([followUp, promotion])("recovers the earlier Spam answer for $subject without another purchase", async letter => {
    const w = await world();
    const messageId = await hold(w, letter);
    const rowId = await storeScreenerSuggestion(w.db as never, {
      accountId: w.accountId, messageId, destination: "ohmail/Screener", confidence: 0, rationale: "", spam: false,
      senderReason: "spam_hold", snapshot: { ...held, decision: "hold", destination: "ohmail/Screener", confidence: 0 },
    });
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(decided);
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, rowId)).toMatchObject(decided);
    expect(w.classifier.seen).toHaveLength(0);
  });

  it("withdraws the advice when a thread peer or a previously read list issue arrives", async () => {
    for (const letter of [followUp, promotion]) {
      const w = await world();
      const id = await hold(w, letter);
      const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
      expect(res.suggestions[0]).toMatchObject(decided);
      const peer = await seedMessage(w.db, w.accountId, w.mailboxId, {
        from: letter.from, subject: "Earlier", snippet: "Earlier issue", folder: "INBOX", unread: letter === followUp,
      });
      if (letter === followUp) {
        const [thread] = await w.db.insert(threads).values({ accountId: w.accountId }).returning();
        for (const messageId of [id, peer]) await w.db.update(messages).set({ threadId: thread!.id }).where(eq(messages.id, messageId));
      }
      expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(held);
    }
  });
});

describe("Spam from an authenticated sender", () => {
  const answer = coerceScreeningResult({ ...SPAM, topic: "promotion" });
  it.each([true, false])("keeps the filing score only for a stranger, previously written to = %s", async known => {
    const w = await world(answer);
    await w.db.insert(accountSettings).values({ accountId: w.accountId, screenerAutoActAt: NOW })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { screenerAutoActAt: NOW } });
    if (known) await sent(w, followUp.from, "Planning");
    const id = await hold(w, followUp);
    await w.db.update(messages).set({ authVerdict: "pass" }).where(eq(messages.id, id));
    const result = await w.svc.suggest(w.ctx, { senders: [followUp.from] });
    const expected = known
      ? { decision: "yes", destination: "INBOX", spam: false, reasonCode: "correspondent" }
      : { ...decided, confidence: answer.confidence };
    const [row] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    expect(readScreenerAdvice(row!.senderReason).snapshot).toMatchObject({ modelSpam: true, ...expected });
    expect(result.suggestions[0]).toMatchObject(expected);
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(expected);
  });

  it.each([
    ["a dangling reply", { ...followUp, headers: { "in-reply-to": ["<missing@birchworks.example>"] } }],
    ["a shop promotion read outside the Ohbox", { ...promotion, headers: { ...promotion.headers, ...UNSUBSCRIBE } }],
    ["an introduction", { from: "hello@fieldstone.example", subject: "Introductions", text: "Meet our team." }],
    ["a catalogue", { from: "shop@rivers.example", subject: "New stock", text: "See the range." }],
    ["a lead offer", { from: "hello@hills.example", subject: "Prospects", text: "We can find clients." }],
    ["an invitation", { from: "desk@spruce.example", subject: "A preview", text: "View the preview." }],
  ])("retains the model verdict for %s", async (_label, letter: Letter) => {
    const w = await world(answer);
    if (letter.from === promotion.from) {
      for (const folder of ["ohmail/News", "Promotions", "INBOX"]) {
        await seedMessage(w.db, w.accountId, w.mailboxId, {
          from: folder === "INBOX" ? "team@lanternshop.example" : letter.from,
          subject: folder, snippet: "Earlier", folder, unread: false,
        });
      }
    }
    const id = await hold(w, letter);
    await w.db.update(messages).set({ authVerdict: "aligned" }).where(eq(messages.id, id));
    const res = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect.soft(res.suggestions[0]).toMatchObject(decided);
    const [row] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
    expect(readScreenerAdvice(row!.senderReason).snapshot).toMatchObject({
      ...decided, modelSpam: true, modelDestination: answer.destination, modelConfidence: answer.confidence,
    });
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(decided);
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, row!.id)).toMatchObject(decided);
    if (letter.from === promotion.from) expect(w.classifier.seen[0]?.senderFacts).toContain("bulk");
    if (letter.from === followUp.from) expect(w.classifier.seen[0]?.senderFacts).toContain("no letter it answers");
  });

  it.each(["shared provider", "company conversation", "same sender in Ohbox", "company in Ohbox", "cited letter"])(
    "keeps a protected note for confirmation: %s", async shape => {
      // A short note from a public provider only reads like a personal one: the Spam answer is shown, and still files nothing.
      const known = shape !== "shared provider";
      const w = await world(answer);
      const from = shape === "shared provider" ? "note@shared.example" : "team@elmwood.example";
      if (shape === "shared provider") {
        const listed = SHARED_PROVIDER_DOMAINS.has.bind(SHARED_PROVIDER_DOMAINS);
        const providers = vi.spyOn(SHARED_PROVIDER_DOMAINS, "has").mockImplementation(domain => domain === "shared.example" || listed(domain));
        onTestFinished(() => { providers.mockRestore(); });
      }
      const id = await hold(w, {
        from, subject: shape === "shared provider" ? "Saturday" : "Re: Saturday", text: "See you there.",
        headers: shape === "cited letter" ? { references: ["<original@elmwood.example>"] } : {},
      });
      await w.db.update(messages).set({ authVerdict: "aligned" }).where(eq(messages.id, id));
      if (shape !== "shared provider") {
        const peer = await seedMessage(w.db, w.accountId, w.mailboxId, {
          from: shape === "same sender in Ohbox" ? from : "office@elmwood.example", subject: "Saturday",
          snippet: "Earlier", folder: shape === "cited letter" ? "ohmail/News" : "INBOX", unread: true,
        });
        await w.db.update(messages).set({ messageIdHeader: "original@elmwood.example" }).where(eq(messages.id, peer));
        if (shape === "company conversation") {
          const [thread] = await w.db.insert(threads).values({ accountId: w.accountId }).returning();
          for (const mid of [id, peer]) await w.db.update(messages).set({ threadId: thread!.id }).where(eq(messages.id, mid));
        }
      }
      const res = await w.svc.suggest(w.ctx, { senders: [from] });
      const waits = (shown: unknown): void => {
        expect(shown).toMatchObject(known ? { ...held, holdReason: "protected" } : { decision: "hold", modelSpam: true });
        expect(shown).not.toHaveProperty(known ? "modelSpam" : "holdReason");
      };
      waits(res.suggestions[0]);
      const [row] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, id));
      expect(readScreenerAdvice(row!.senderReason)).toMatchObject({ senderReason: "spam_hold", snapshot: { modelSpam: true } });
      /* The row waits for its person and does not call a letter of somebody known spam. */
      for (const shown of [
        (await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion,
        await materializeScreenerSuggestion(w.db as never, w.accountId, row!.id),
      ]) waits(shown);
    },
  );
});

describe("personal letters sent directly to a few people", () => {
  const letter = {
    from: ["ash.wren", "loom.example"].join("@"), subject: "Re: Studio rota",
    text: "Hi all, here are my notes from yesterday's meeting. We agreed to swap shifts on Friday.",
    headers: { "in-reply-to": ["<earlier" + "@loom.example>"] },
  };
  const model = {
    destination: "ohmail/Screened", spam: false, topic: "other", confidence: 0.6,
    rationale: "An unfamiliar reply. Wait for confirmation in the Screener.",
  } as const;
  const recipient = (local: string) => ({ name: null, address: [local, "loom.example"].join("@") });
  async function group(headers: Record<string, string[]>, copy: boolean, answer: ClassifierResult = model) {
    const w = await world(answer);
    const id = await hold(w, { ...letter, headers });
    const reader = { name: null, address: ["reader", "atelier.example"].join("@") };
    await w.db.update(mailboxes).set({ address: reader.address }).where(eq(mailboxes.id, w.mailboxId));
    const person = { ...reader, address: reader.address.toUpperCase() };
    await w.db.update(messages).set({
      toAddresses: copy ? [recipient("west")] : [person, recipient("west")],
      ccAddresses: copy ? [recipient("east"), person] : [recipient("east")],
    }).where(eq(messages.id, id));
    return { ...w, id };
  }

  it.each(["To", "Cc"])("checks the mailbox in %s, on purchase, reload and sync", async field => {
    const w = await group(letter.headers, field === "Cc");
    const expected = { decision: "yes", destination: "INBOX", reasonCode: "personal_letter", confidence: 0.5, spam: false };
    const bought = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(bought.suggestions[0]).toMatchObject({ ...expected, rationale: "" });
    expect(w.classifier.seen[0]?.senderFacts).toContain("To or Cc");
    expect(w.classifier.seen[0]?.senderFacts).not.toContain(recipient("east").address);
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject({ ...expected, rationale: "" });
    const [row] = await w.db.select().from(routingDecisions).where(eq(routingDecisions.messageId, w.id));
    expect(await materializeScreenerSuggestion(w.db as never, w.accountId, row!.id)).toMatchObject(expected);
    expect(await w.db.select().from(rules)).toHaveLength(0);
  });

  const firm = { ...model, confidence: 0.97, rationale: "Unwanted outreach." };
  it("only suggests the Ohbox to the sole To recipient and reuses that advice on reload", async () => {
    const reader = recipient("rowan");
    for (const copy of [false, true]) {
      const w = await world({ ...firm, topic: "personal" });
      const id = await hold(w, {
        from: letter.from, fromName: "Ash Wren", subject: "Studio rota",
        text: "Hi Rowan, I can cover your shift this Friday. Could you do mine next week?",
      });
      await w.db.update(mailboxes).set({ address: reader.address }).where(eq(mailboxes.id, w.mailboxId));
      await w.db.update(messages).set({
        toAddresses: copy ? [] : [reader], ccAddresses: copy ? [reader] : [],
      }).where(eq(messages.id, id));
      const expected = copy ? { decision: "no", destination: firm.destination, confidence: firm.confidence }
        : { decision: "yes", destination: "INBOX", reasonCode: "personal_letter", confidence: 0.5 };
      const bought = await w.svc.suggest(w.ctx, { senders: [letter.from] });
      expect(bought.suggestions[0]).toMatchObject(expected);
      expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(expected);
      expect(w.classifier.seen).toHaveLength(1);
      expect(await w.db.select().from(rules)).toHaveLength(0);
    }
  });

  it("checks the reply destination of a direct meeting recap before asking", async () => {
    const reader = recipient("rowan");
    const other = recipient("other").address;
    for (const reply of [[other], [letter.from, other], ["Ash Wren <" + letter.from.toUpperCase() + ">"]]) {
      const w = await world({ ...firm, topic: "personal" });
      const id = await hold(w, { ...letter, subject: "Meeting notes", headers: { "reply-to": reply } });
      await w.db.update(mailboxes).set({ address: reader.address }).where(eq(mailboxes.id, w.mailboxId));
      await w.db.update(messages).set({ toAddresses: [reader] }).where(eq(messages.id, id));
      const bought = await w.svc.suggest(w.ctx, { senders: [letter.from] });
      const matches = reply.length === 1 && reply[0] !== other;
      expect(bought.suggestions[0]?.destination).toBe(matches ? "INBOX" : firm.destination);
      expect(w.classifier.seen).toHaveLength(1);
      const facts = w.classifier.seen[0]!.senderFacts;
      if (matches) expect(facts).toContain("alone in To");
      else expect(facts).toBeUndefined();
      expect(facts ?? "").not.toContain("personal letter");
      expect(facts ?? "").not.toContain(other);
    }
  });

  it("relies on a stored letter for a direct reply, even when the cited domain is ours", async () => {
    const reader = recipient("rowan");
    const reference = recipient("earlier").address;
    for (const found of [false, true]) {
      const w = await world(firm);
      await w.db.update(mailboxes).set({ address: reader.address }).where(eq(mailboxes.id, w.mailboxId));
      if (found) {
        const earlier = await seedMessage(w.db, w.accountId, w.mailboxId, { from: reader.address, folder: "Sent" });
        await w.db.update(messages).set({ messageIdHeader: reference }).where(eq(messages.id, earlier));
      }
      const id = await hold(w, { ...letter, subject: "Re: Saturday", text: "Hi Rowan, I can get there at ten.",
        headers: { "in-reply-to": ["<" + reference + ">"] } });
      await w.db.update(messages).set({ toAddresses: [reader] }).where(eq(messages.id, id));
      const bought = await w.svc.suggest(w.ctx, { senders: [letter.from] });
      expect(bought.suggestions[0]?.destination).toBe(found ? "INBOX" : firm.destination);
    }
  });

  it.each(["alias", "tag", "catch-all", "second mailbox"])("counts delivery to a visible %s", async kind => {
    const alias = {
      name: null, address: [kind === "tag" ? "reader+plans" : "plans", kind === "alias" ? "studio.example" : "atelier.example"].join("@"),
    };
    const headers: Record<string, string[]> = {};
    if (kind === "alias") headers["delivered-to"] = [alias.address];
    if (kind === "catch-all") headers["x-original-to"] = ["<" + alias.address + ">"];
    const w = await group(headers, false, firm);
    if (kind === "second mailbox") await w.db.insert(mailboxes).values({
      accountId: w.accountId, provider: "imap", address: alias.address,
    });
    await w.db.update(messages).set({ toAddresses: [recipient("west")], ccAddresses: [alias] }).where(eq(messages.id, w.id));
    const result = await w.svc.suggest(w.ctx, { senders: [letter.from] });
    expect(result.suggestions[0]).toMatchObject({ decision: "yes", destination: "INBOX", confidence: 0.5, reasonCode: "personal_letter" });
    expect(w.classifier.seen[0]?.senderFacts).not.toContain(alias.address);
  });

  it("does not count the same recipient twice or assume a colleague is an alias", async () => {
    for (const local of ["reader", "colleague"]) {
      const address = [local, "atelier.example"].join("@");
      const w = await group({}, false, firm);
      const direct = { name: null, address };
      await w.db.update(messages).set({
        toAddresses: [direct], ccAddresses: [local === "reader" ? direct : recipient("east")],
      }).where(eq(messages.id, w.id));
      expect((await w.svc.suggest(w.ctx, { senders: [letter.from] })).suggestions[0]).toMatchObject({
        decision: "no", destination: firm.destination, confidence: firm.confidence,
      });
    }
  });

  it.each(["bar", "sender", "domain"])("respects a matching %s decision on purchase and reload", async kind => {
    const w = await group({}, false, firm);
    if (kind === "bar") {
      const ohboxBar = "Only people I have written to.";
      await w.db.insert(accountSettings).values({ accountId: w.accountId, ohboxBar })
        .onConflictDoUpdate({ target: accountSettings.accountId, set: { ohboxBar } });
    } else {
      await changeScreenerLearning(w.db, w, { kind: "notice" }, NOW);
      const prior = kind === "sender" ? [letter.from] : ["first", "second", "third"].map(local => recipient(local).address);
      for (const from of prior) {
        const messageId = await seedMessage(w.db, w.accountId, w.mailboxId, { from, subject: letter.subject, folder: firm.destination });
        await w.db.transaction(tx => recordScreenerChoice(carryDialect(w.db, tx), w, {
          messageId, actionId: randomUUID(), decisionId: randomUUID(), chosen: firm.destination, at: NOW,
        }));
      }
    }
    const svc = new ScreenerService({
      adapter: new FakeAdapter(), classifier: w.classifier, credits: fakeSpendPort({ verdict: "ok", charged: true, attempt: "1", chargedCredits: 1 }),
      pricing: { ...PLANE_PRICING, async quoteScreenerLearning(_accountId, count) { return count; } },
    });
    const result = await svc.suggest(w.ctx, { senders: [letter.from] });
    const asked = w.classifier.seen[0];
    if (kind === "bar") expect(asked?.ohboxBar).toBeTruthy();
    else expect(asked?.learnedWords).toContain("screen out");
    const expected = { decision: "no", destination: firm.destination, confidence: firm.confidence };
    expect(result.suggestions[0]).toMatchObject(expected);
    expect((await w.svc.list(w.ctx, {})).items[0]!.aiSuggestion).toMatchObject(expected);
    expect(asked?.senderFacts).not.toContain("personal letter");
  });

  it("leaves a bulk delivery or an address mentioned only in a display name for review", async () => {
    for (const bulk of [true, false]) {
      const w = await group(bulk ? { "x-sg-eid": ["mailing"] } : {}, false);
      if (!bulk) await w.db.update(messages).set({
        toAddresses: [{ ...recipient("other"), name: ["reader", "atelier.example"].join("@") }],
      }).where(eq(messages.id, w.id));
      const bought = await w.svc.suggest(w.ctx, { senders: [letter.from] });
      expect(bought.suggestions[0]).toMatchObject(held);
      expect(w.classifier.seen[0]?.senderFacts).not.toContain("personal letter");
    }
  });
});
