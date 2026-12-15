import { describe, expect, it } from "vitest";
import { classifierHeaderFacts, coerceScreeningResult } from "../src/classify-prompt.js";
import { recheckScreenerSnapshot, screenerAdviceSnapshot, suggestionDecision } from "../src/screener-advice.js";
import { capSuggestion, senderCheck, SOFT_CEILING, type CheckedSuggestion } from "../src/sender-check.js";

/**
 * MAILING EVIDENCE BACKS THE MODEL'S SPAM ANSWER FOR A STRANGER'S BULK MAIL, AS ADVICE ONLY. An
 * unsubscribe header or a bulk precedence, without a mailing-list marker, on a letter from a sender
 * this mailbox never read or wrote to: the model's Spam answer stands, its confidence capped below
 * every automatic bar. Without that, or with a relationship or a transactional subject, the Spam
 * answer is still held for the person.
 */
const spam = coerceScreeningResult({ destination: "ohmail/Quarantine", confidence: 0.92, rationale: "Cold sales offer." });

const PITCH = {
  fromAddress: "jana.berger@mg.gutschein-aktion.example.test",
  fromName: "Jana Berger",
  subject: "Ihre Marke als Partner unserer bundesweiten Januar-Aktion",
  snippet: "Sehr geehrter Herr Lindqvist, für Ihre Branche ist noch ein Partnerplatz in unserer Aktion frei.",
};

function check(
  headers: Record<string, string[]>,
  opts: { previouslyRead?: boolean; writtenToDomain?: boolean; subject?: string; snippet?: string } = {},
) {
  return senderCheck({
    ...PITCH,
    ...(opts.subject ? { subject: opts.subject } : {}),
    ...(opts.snippet ? { snippet: opts.snippet } : {}),
    screening: {
      mailboxAddress: "mila@lichtgrat.example.test",
      writtenToDomain: opts.writtenToDomain ?? false,
      providerSpam: false,
      previouslyRead: opts.previouslyRead ?? false,
      headers: classifierHeaderFacts(headers, false),
    },
  });
}

const decision = (s: CheckedSuggestion) => suggestionDecision(s.destination, s.spam, s.rationale, "people_and_replied");

describe("a stranger's mailing the model calls Spam", () => {
  it.each([
    ["list-unsubscribe", { "list-unsubscribe": ["<https://mg.example.test/u/1>"] }],
    ["precedence bulk", { precedence: ["bulk"] }],
  ])("keeps the Spam answer with %s, as advice below every automatic bar", (_label, headers) => {
    const capped = capSuggestion(spam, check(headers));
    expect(capped).toMatchObject({ destination: "ohmail/Quarantine", spam: true, confidence: SOFT_CEILING });
    expect(decision(capped)).toBe("no");
  });

  it("keeps a lower model confidence as it was", () => {
    const unsure = { ...spam, confidence: 0.4 };
    expect(capSuggestion(unsure, check({ precedence: ["bulk"] })).confidence).toBe(0.4);
  });

  it("keeps the Spam answer when stored advice is read again", () => {
    const signals = check({ "list-unsubscribe": ["<https://mg.example.test/u/1>"] });
    const snapshot = screenerAdviceSnapshot(capSuggestion(spam, signals), signals, "people_and_replied");
    expect(recheckScreenerSnapshot(snapshot, spam.rationale, signals, "none"))
      .toMatchObject({ decision: "no", destination: "ohmail/Quarantine", spam: true });
  });
});

describe("Spam answers that still wait for the person", () => {
  const headers = { "list-unsubscribe": ["<https://mg.example.test/u/1>"] };

  it.each([
    ["list-id", { "list-id": ["<offers.example.test>"], "list-unsubscribe": ["<https://mg.example.test/u/1>"] }],
    ["precedence list", { precedence: ["list"], "list-unsubscribe": ["<https://mg.example.test/u/1>"] }],
  ])("a mailing-list post marked by %s", (_label, headers) => {
    expect(decision(capSuggestion(spam, check(headers)))).toBe("hold");
  });

  it("a letter without distribution headers", () => {
    expect(decision(capSuggestion(spam, check({})))).toBe("hold");
  });

  it("a mailing from a sender whose mail the person read before", () => {
    expect(decision(capSuggestion(spam, check(headers, { previouslyRead: true })))).toBe("hold");
  });

  it("a mailing from a domain the account wrote to", () => {
    expect(decision(capSuggestion(spam, check(headers, { writtenToDomain: true })))).toBe("hold");
  });

  it.each([
    ["an invoice", "Ihre Rechnung für den Auftrag vom Dezember", "Anbei erhalten Sie die Rechnung."],
    ["an order confirmation", "Thank you for your order", "Your order number is 4471."],
    ["a service notice", "Your application has been approved", "View the notice in the government portal."],
  ])("%s sent through a mailing service", (_label, subject, snippet) => {
    expect(decision(capSuggestion(spam, check(headers, { subject, snippet })))).toBe("hold");
  });
});
