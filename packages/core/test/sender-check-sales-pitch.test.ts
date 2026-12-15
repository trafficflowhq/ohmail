import { describe, expect, it } from "vitest";
import { salesPitchText } from "../src/campaign-mail.js";
import { classifierHeaderFacts, coerceScreeningResult } from "../src/classify-prompt.js";
import { recheckScreenerSnapshot, screenerAdviceSnapshot, suggestionDecision } from "../src/screener-advice.js";
import {
  BILLING_ADVISORY_REASON, capSuggestion, senderCheck, SOFT_CEILING, SPAM_HOLD_REASON,
  storedSuggestionReason, type CheckedSuggestion,
} from "../src/sender-check.js";

/**
 * A STRANGER'S SALES PITCH BACKS THE MODEL'S SPAM ANSWER, AS ADVICE ONLY, HEADERS OR NOT. The words
 * must offer the writer's own service to businesses AND ask for a sales step aimed at the reader's
 * business; a writer asking for the reader's services, applying for a job or sending an invoice is
 * no pitch. The fact never turns another answer into Spam, and a relationship outranks it.
 */
const PITCHES: Array<[string, string]> = [
  ["German, a studio's analysis link",
    "Zusammenarbeit mit Ihrem Unternehmen. Guten Tag, ich bin Lea und gehöre zu einem kleinen Studio, das "
    + "Erklärfilme für Unternehmen produziert. Arbeitsproben finden Sie auf unserer Website. Als ersten Schritt "
    + "erstellen wir eine kurze Analyse Ihres Unternehmens, die Sie hier anfordern können: studio.example/start"],
  ["German, an agency offering a free consultation",
    "Mehr Anfragen über Ihre Website. Guten Tag, wir helfen Handwerksbetrieben und Firmen, online gefunden zu "
    + "werden. Gerne biete ich Ihnen ein kostenloses Erstgespräch an. Freundliche Grüsse, Jonas Weber"],
  ["English, a call to book",
    "Quick question. Hi, I'm Priya from a small agency that builds booking pages for companies like yours. "
    + "Would you be open to a 15-minute call next week? Best, Priya"],
  ["German typed without umlauts",
    "Guten Tag, wir erstellen Erklaervideos fuer KMUs. Gerne biete ich Ihnen ein kostenloses Erstgespraech an."],
  ["German, an analysis for small businesses",
    "Guten Tag, unser Team baut Websites für KMUs. Starten Sie hier die Analyse Ihrer Website."],
  ["English, a free audit",
    "Your website. Hello, we help brands and startups grow their search traffic. Examples are on our website. "
    + "I would love to send you a free audit of your website. Cheers, Tom"],
];

const NOT_PITCHES: Array<[string, string]> = [
  ["an answer to the reader's web-form enquiry",
    "Ihre Anfrage. Vielen Dank für Ihre Anfrage über unser Kontaktformular. Wir begleiten KMU bei der "
    + "Digitalisierung. Gerne biete ich Ihnen ein kostenloses Erstgespräch für Ihr Unternehmen an."],
  ["an answer to the reader's enquiry in English",
    "Your enquiry. Thank you for your enquiry. We help companies like yours with bookkeeping. As requested, "
    + "here is how a free consultation works; a 15-minute call is enough."],
  ["a client describing its business and arranging an appointment",
    "Anfrage neue Website. Wir produzieren Möbel für Hotels und Restaurants und würden gerne mit Ihnen "
    + "zusammenarbeiten. Gerne vereinbaren wir einen Termin."],
  ["an agency hiring a freelancer",
    "Project inquiry. We are a small agency that builds websites for companies. We'd love to work with you. "
    + "Could we schedule a call this week?"],
  ["a recruiter with a quick call",
    "Your role. We help startups and founders hire engineers. Would you be open to a quick call?"],
  ["a helpdesk reply booking a walkthrough",
    "Your question. Our team helps companies like yours move their data. Your export is fixed. Book a call "
    + "with our onboarding team."],
  ["a newsletter with a free trial",
    "Product update. We help businesses track their numbers. Start your free trial or book a demo."],
  ["a welcome after a sign-up",
    "Welcome aboard! We help small businesses send invoices in minutes. Click here to get started."],
  ["an unsolicited application",
    "Initiativbewerbung. Ich gestalte seit Jahren für Firmen. Ich würde gerne mit Ihnen zusammenarbeiten. "
    + "Eine kostenlose Probe sende ich gerne."],
  ["a question about a real matter",
    "Frage zu Ihrem Vortrag. Guten Tag, darf ich die Grafik aus Ihrem Vortrag in meiner Masterarbeit zitieren? "
    + "Freundliche Grüsse, Ruth Okafor"],
  ["a consultant's question that names companies",
    "Question about your library. Hi, I advise companies on accessibility and wonder whether your library "
    + "supports screen readers. Thanks, Ruth"],
  ["a prospective client asking for a quote",
    "Anfrage Vereinsfilm. Guten Tag, wir suchen jemanden, der für unser Jubiläum einen Film erstellt. Beispiele "
    + "unserer Anlässe finden Sie auf unserer Website. Gerne vereinbaren wir einen Termin."],
  ["a prospective client booking a call",
    "Help with our video. Hi, we are a bakery and we're looking for someone who makes videos for businesses. "
    + "Could you send us a quote? Happy to book a call."],
  ["a job application",
    "Bewerbung. Ich habe fünf Jahre als Assistent für Unternehmen gearbeitet und bewerbe mich auf Ihre "
    + "Ausschreibung. Gerne vereinbaren wir einen Termin."],
  ["a supplier's invoice",
    "Ihre Rechnung. Anbei erhalten Sie die Rechnung. Wir drucken für Unternehmen in der ganzen Schweiz und "
    + "beraten Sie gerne kostenlos bei Ihrem nächsten Auftrag; hier jetzt bestellen."],
];

describe("salesPitchText", () => {
  it.each(PITCHES)("reads a pitch: %s", (_label, text) => {
    expect(salesPitchText(text)).toBe(true);
  });

  it.each(NOT_PITCHES)("reads no pitch in %s", (_label, text) => {
    expect(salesPitchText(text)).toBe(false);
  });
});

const spam = coerceScreeningResult({ destination: "ohmail/Quarantine", confidence: 0.92, rationale: "Cold sales offer." });
const PITCH = PITCHES[0]![1];

function check(opts: { previouslyRead?: boolean; readFromDomain?: boolean; writtenToDomain?: boolean; snippet?: string } = {}) {
  return senderCheck({
    fromAddress: "lea@studio.example",
    fromName: "Lea Fankhauser",
    subject: "Zusammenarbeit mit Ihrem Unternehmen",
    snippet: opts.snippet ?? PITCH.slice(0, 200),
    screening: {
      mailboxAddress: "mila@lichtgrat.example.test",
      writtenToDomain: opts.writtenToDomain ?? false,
      providerSpam: false,
      previouslyRead: opts.previouslyRead ?? false,
      readFromDomain: opts.readFromDomain ?? false,
      headers: classifierHeaderFacts({}, false),
      campaignText: opts.snippet ?? PITCH,
    },
  });
}

const decision = (s: CheckedSuggestion) => suggestionDecision(s.destination, s.spam, s.rationale, "people_and_replied");

describe("a stranger's pitch the model calls Spam, without distribution headers", () => {
  it("keeps the Spam answer as advice below every automatic bar", () => {
    const capped = capSuggestion(spam, check());
    expect(capped).toMatchObject({ destination: "ohmail/Quarantine", spam: true, confidence: SOFT_CEILING });
    expect(decision(capped)).toBe("no");
  });

  it("holds it when the person read the sender's mail before", () => {
    expect(decision(capSuggestion(spam, check({ previouslyRead: true })))).toBe("hold");
  });

  it("holds it when the person read mail from another address at the sender's domain", () => {
    expect(decision(capSuggestion(spam, check({ readFromDomain: true })))).toBe("hold");
  });

  it("holds it when the account wrote to the sender's domain", () => {
    expect(decision(capSuggestion(spam, check({ writtenToDomain: true })))).toBe("hold");
  });

  it("holds a personal letter without the pitch's words", () => {
    expect(decision(capSuggestion(spam, check({ snippet: NOT_PITCHES[2]![1] })))).toBe("hold");
  });

  it("reaches the Ohbox for a correspondent", () => {
    const signals = { ...check(), correspondent: { sentAt: "earlier" } };
    expect(capSuggestion(spam, signals)).toMatchObject({ destination: "INBOX", spam: false });
  });

  it("never turns the model's other answer into Spam", () => {
    const inbox = coerceScreeningResult({ destination: "INBOX", confidence: 0.7, rationale: "A person writing." });
    expect(capSuggestion(inbox, check())).toMatchObject({ destination: "INBOX", spam: false });
  });
});

describe("a stored hold of the model's Spam answer, read again", () => {
  const heldNow = capSuggestion(spam, check({ previouslyRead: true }));
  const snapshot = screenerAdviceSnapshot(heldNow, check({ previouslyRead: true }), "people_and_replied");

  it("is the advisory hold the check stores", () => {
    expect(snapshot).toMatchObject({ decision: "hold", destination: "ohmail/Screener", confidence: 0 });
  });

  it("shows Spam advice at the ceiling once the pitch's sender is a stranger on today's evidence", () => {
    expect(recheckScreenerSnapshot(snapshot, "", check(), BILLING_ADVISORY_REASON))
      .toMatchObject({ decision: "no", destination: "ohmail/Quarantine", spam: true, confidence: SOFT_CEILING });
  });

  it.each([
    ["the sender is still read", check({ previouslyRead: true }), BILLING_ADVISORY_REASON],
    ["the letter is no pitch", check({ snippet: NOT_PITCHES[2]![1] }), BILLING_ADVISORY_REASON],
    ["the hold came from another reason", check(), "none"],
  ] as const)("stays a hold when %s", (_label, signals, reason) => {
    expect(recheckScreenerSnapshot(snapshot, "", signals, reason)).toMatchObject({ decision: "hold" });
  });

  it("stays a hold for a correspondent", () => {
    const signals = { ...check(), correspondent: { sentAt: "earlier" } };
    expect(recheckScreenerSnapshot(snapshot, "", signals, BILLING_ADVISORY_REASON).decision).not.toBe("no");
  });
});

describe("the sender check's own hold of a Spam answer has its own stored reason", () => {
  it("stores the hold as a spam hold, and a brand claim's hold as a billing advisory", () => {
    expect(storedSuggestionReason(capSuggestion(spam, check({ previouslyRead: true })))).toBe(SPAM_HOLD_REASON);
    // A brand's name from an address that is not the brand's: held as a brand advisory.
    const brand = senderCheck({
      fromAddress: "service@pp-helper.example", fromName: "PayPal", subject: "Ihre Nachricht",
      snippet: "Wir melden uns zu Ihrem Konto.", authVerdict: "pass",
    });
    expect(storedSuggestionReason(capSuggestion(spam, brand))).toBe(BILLING_ADVISORY_REASON);
  });

  it("re-shows a spam hold as Spam advice even beside a soft claim; the older shared reason stays a hold", () => {
    const heldNow = capSuggestion(spam, check({ previouslyRead: true }));
    const snapshot = screenerAdviceSnapshot(heldNow, check({ previouslyRead: true }), "people_and_replied");
    const claimed = { ...check(), brandMismatch: { claimed: "acme" } };
    expect(recheckScreenerSnapshot(snapshot, "", claimed, SPAM_HOLD_REASON)).toMatchObject({ decision: "no", spam: true });
    expect(recheckScreenerSnapshot(snapshot, "", claimed, BILLING_ADVISORY_REASON)).toMatchObject({ decision: "hold" });
  });
});

describe("a first letter with no earlier exchange", () => {
  it.each([
    ["AW: Mika?", "Können wir sprechen?"],
    ["Fwd: New project", "Can we talk?"],
    ["A thought", "Just following up on this."],
    ["Quick note", "Are you still interested?"],
    ["Before I go", "One last question about your plans."],
    ["Nachfrage", "Besteht noch Interesse?"],
    ["Zum Jahresende", "Letzte Frage zum Quartal."],
    ["Black Friday sale", "Browse the collection."],
    ["Weihnachten im Laden", "Unser Geschenk für Sie."],
    ["Winter", "Heute 25 % günstiger."],
  ])("uses %s only to support advice for strangers", (subject, snippet) => {
    const input = {
      fromAddress: "post@rowboats.example", subject, snippet,
      screening: {
        mailboxAddress: "reader@harbour.example", writtenToDomain: false, providerSpam: false,
        headers: classifierHeaderFacts({}, false),
      },
    };
    const signals = senderCheck(input);
    if (subject.startsWith("Fwd:")) {
      expect(signals.strangerReply).toBeUndefined();
      expect(signals.coldOutreach).toBeUndefined();
      expect(capSuggestion(spam, signals)).toMatchObject({ spam: false, spamHold: true, confidence: 0 });
    } else {
      expect(capSuggestion(spam, signals)).toMatchObject({ spam: true, confidence: SOFT_CEILING });
    }
    for (const tie of [{ previouslyRead: true }, { readFromDomain: true }, { writtenToDomain: true }]) {
      expect(decision(capSuggestion(spam, senderCheck({ ...input, screening: { ...input.screening, ...tie } })))).toBe("hold");
    }
    for (const prefix of ["Invoice", "Quittung"]) {
      expect(decision(capSuggestion(spam, senderCheck({ ...input, snippet: prefix + " " + snippet })))).toBe("hold");
    }
  });
});
