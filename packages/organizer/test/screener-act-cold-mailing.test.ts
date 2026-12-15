import { describe, expect, it } from "vitest";
import {
  capSuggestion,
  classifierHeaderFacts,
  coerceScreeningResult,
  screenerAdviceSnapshot,
  senderCheck,
  storedSuggestionReason,
} from "@trafficflow/core/mail";
import { plannedDecision, SCREENER_ACT_DENY_BAR } from "../src/screener-auto-act.js";

/**
 * A MAILING'S SPAM ADVICE IS NEVER FILED AUTOMATICALLY. The model's Spam answer on a stranger's
 * mailing may stand as advice the person sees, but it stays below the automatic filing bar: a
 * first newsletter issue or a welcome mail after a sign-up the model cannot see must never be filed
 * to Spam with a standing rule for every later issue. A mailing-list post keeps the review state.
 */
const spam = coerceScreeningResult({
  destination: "ohmail/Quarantine",
  confidence: 0.95,
  rationale: "Unsolicited.",
});
const UNSUBSCRIBE = { "list-unsubscribe": ["<https://mailer.example.test/u/1>"] };

interface Letter {
  from: string;
  subject: string;
  snippet: string;
  headers: Record<string, string[]>;
}

function advise(letter: Letter) {
  const signals = senderCheck({
    fromAddress: letter.from,
    subject: letter.subject,
    snippet: letter.snippet,
    authVerdict: "pass",
    screening: {
      mailboxAddress: "mila@lichtgrat.example.test",
      writtenToDomain: false,
      providerSpam: false,
      previouslyRead: false,
      headers: classifierHeaderFacts(letter.headers, false),
    },
  });
  const capped = capSuggestion(spam, signals);
  const snapshot = screenerAdviceSnapshot(capped, signals, "people_and_replied");
  const plan = plannedDecision(
    letter.from,
    {
      id: "s1",
      messageId: "m1",
      destination: snapshot.destination,
      confidence: snapshot.confidence,
      authVerdict: "pass",
      mailboxAddress: "mila@lichtgrat.example.test",
      senderReason: storedSuggestionReason(capped),
      subject: letter.subject,
    },
    { deny: SCREENER_ACT_DENY_BAR },
    false,
  );
  return { snapshot, plan };
}

describe("mailings the model calls Spam are never filed or ruled automatically", () => {
  it.each<[string, Letter]>([
    [
      "a first newsletter issue",
      {
        from: "redaktion@wochenblick.example.test",
        subject: "Die Neuheiten der Woche",
        snippet: "Hallo, hier sind die Themen dieser Woche.",
        headers: UNSUBSCRIBE,
      },
    ],
    [
      "a welcome mail after a sign-up",
      {
        from: "hello@brightloom.example.test",
        subject: "Welcome to Brightloom",
        snippet: "Thanks for signing up. Here is how to get started.",
        headers: UNSUBSCRIBE,
      },
    ],
    [
      "a shipping notice",
      {
        from: "versand@shop.example.test",
        subject: "Dein Paket ist unterwegs",
        snippet: "Sendungsverfolgung: dein Paket kommt morgen.",
        headers: UNSUBSCRIBE,
      },
    ],
    [
      "a password reset",
      {
        from: "no-reply@accounts.example.test",
        subject: "Reset your password",
        snippet: "Someone asked to reset the password for your account.",
        headers: { precedence: ["bulk"] },
      },
    ],
    [
      "a ticket reply",
      {
        from: "support@helpdesk.example.test",
        subject: "Re: [Ticket 4471] Login problem",
        snippet: "Hello, we have looked into your login problem.",
        headers: { precedence: ["bulk"] },
      },
    ],
    [
      "a mailing-list post",
      {
        from: "anna@community.example.test",
        subject: "Meetup next Thursday",
        snippet: "Who is coming to the meetup?",
        headers: { ...UNSUBSCRIBE, "list-id": ["<meetup.community.example.test>"] },
      },
    ],
  ])("%s", (_label, letter) => {
    const { snapshot, plan } = advise(letter);
    expect(plan).toBeNull();
    expect(snapshot.confidence).toBeLessThan(SCREENER_ACT_DENY_BAR);
  });

  it("a mailing-list post with a Spam answer keeps the review state", () => {
    const { snapshot } = advise({
      from: "anna@community.example.test",
      subject: "Meetup next Thursday",
      snippet: "Who is coming to the meetup?",
      headers: { ...UNSUBSCRIBE, "list-id": ["<meetup.community.example.test>"] },
    });
    expect(snapshot).toMatchObject({ decision: "hold", destination: "ohmail/Screener" });
  });

  it("a cold sales pitch shows Spam advice and is not filed", () => {
    const { snapshot, plan } = advise({
      from: "jana.berger@mg.gutschein-aktion.example.test",
      subject: "Ihre Marke als Partner unserer bundesweiten Januar-Aktion",
      snippet: "Sehr geehrter Herr Lindqvist, für Ihre Branche ist noch ein Partnerplatz frei.",
      headers: UNSUBSCRIBE,
    });
    expect(snapshot).toMatchObject({ decision: "no", destination: "ohmail/Quarantine", spam: true });
    expect(plan).toBeNull();
  });
});

describe("advisory holds are never acted on, whichever reason stores them", () => {
  it.each(["billing_advisory", "spam_hold"])(
    "a row stored under %s plans nothing, even at a confident Spam",
    (reason) => {
      const plan = plannedDecision(
        "lea@bildwerk-studio.example",
        {
          id: "s1",
          messageId: "m1",
          destination: "ohmail/Quarantine",
          confidence: 0.95,
          authVerdict: "pass",
          mailboxAddress: "mila@lichtgrat.example.test",
          senderReason: reason,
          subject: "Zusammenarbeit",
        },
        { deny: SCREENER_ACT_DENY_BAR },
        false,
      );
      expect(plan).toBeNull();
    },
  );
});
