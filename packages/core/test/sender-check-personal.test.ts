import { describe, expect, it } from "vitest";
import { classifierHeaderFacts, SCREENING_PREFIX } from "../src/classify-prompt.js";
import { recheckScreenerSnapshot, suggestionAdvice, suggestionDecision } from "../src/screener-advice.js";
import {
  capSuggestion, denyMayRuleTheAddress, screeningSignalsForQuestion, senderCheck, senderFacts, storedSuggestionReason,
  type CheckedSuggestion, type ScreeningEvidence,
} from "../src/sender-check.js";

const screening: ScreeningEvidence = {
  mailboxAddress: ["reader", "atelier.example"].join("@"),
  writtenToDomain: false, providerSpam: false, domainInOhbox: false,
  headers: classifierHeaderFacts({}, false), directRecipientCount: 4,
};
const letter = {
  fromAddress: ["robin.fern", "orchard.example"].join("@"),
  subject: "Re: Workshop timetable",
  snippet: "Hello team, I have put together the notes from our call. We agreed to start at noon.",
  screening,
};
const screened: CheckedSuggestion = {
  destination: "ohmail/Screened", topic: "other", spam: false, confidence: 0.6,
  rationale: "Leave this in the Screener for a decision.",
};
const personal = { destination: "INBOX", confidence: 0.5, reasonCode: "personal_letter", spam: false, rationale: "" };

describe("personal mail at first contact", () => {
  const direct = {
    ...letter, fromName: "Robin Fern", subject: "Saturday at the workshop",
    snippet: "Hi Rowan, I can bring the spare easel on Saturday. Will you be there by ten?",
    screening: { ...screening, directRecipientCount: 1 },
  };
  const firm = { ...screened, topic: "personal", confidence: 0.99, rationale: "Unfamiliar sender." } as const;

  it("suggests the Ohbox for a direct note without borrowing a decline's filing authority", () => {
    const signals = senderCheck(direct);
    const advice = capSuggestion(firm, signals, undefined, true);
    expect(advice).toEqual(personal);
    expect(denyMayRuleTheAddress(storedSuggestionReason(advice))).toBe(false);
    expect(signals.personalLetter).toBeUndefined();
    expect(senderFacts(signals)).toContain("alone in To");
    expect(senderFacts(signals)).not.toContain("personal letter");
    expect(senderFacts(signals)).not.toContain("small group");
    expect(capSuggestion(firm, signals, "none", true)).toEqual(firm);
    expect(capSuggestion(screened, signals, null).destination).toBe("ohmail/Screener");
    for (const topic of ["newsletter", "promotion", "webinar", "work", "other"] as const) {
      const decline = { ...firm, topic };
      expect(capSuggestion(decline, signals, undefined, true)).toEqual(decline);
    }
    expect(capSuggestion({ ...firm, topic: "family" }, signals)).toEqual(personal);
    expect(capSuggestion(screened, signals).destination).toBe("ohmail/Screener");
  });

  it("defers a direct note to the written bar and learned decisions", () => {
    const signals = senderCheck(direct);
    expect(capSuggestion(firm, screeningSignalsForQuestion(signals, " ", {}))).toEqual(personal);
    const correction = { suggested: "INBOX", chosen: firm.destination, topic: "other" };
    for (const checked of [
      screeningSignalsForQuestion(signals, "Only people I know.", {}),
      screeningSignalsForQuestion(signals, undefined, { learnedWords: "Decline workshop invitations." }),
      screeningSignalsForQuestion(signals, undefined, { recentCorrections: [correction] }),
    ]) {
      expect(checked.personalLetter).toBeUndefined();
      expect(capSuggestion(firm, checked)).toEqual(firm);
    }
  });

  it("requires a named person and unmarked direct mail", () => {
    expect(capSuggestion(firm, senderCheck(direct))).toEqual(personal);
    for (const changes of [
      { bulkSender: true }, { listPost: true }, { calendar: true }, { providerSpam: true },
      ...(["listId", "listUnsubscribe", "listPrecedence", "bulk", "autoSubmitted"] as const)
        .map(field => ({ headers: { ...screening.headers, [field]: true } })),
    ]) {
      const signals = senderCheck({ ...direct, screening: { ...direct.screening, ...changes } });
      expect(signals.personalLetter).toBeUndefined();
      expect(capSuggestion(firm, signals).destination).not.toBe("INBOX");
    }
    for (const changes of [
      { fromName: "Support Team" }, { authVerdict: "fail" }, { subject: "Fwd: Saturday" },
      { subject: "Order confirmation" }, { subject: "Black Friday" }, { subject: "Quick question" },
      { subject: "Are you available?" }, { fromName: null, fromAddress: ["rfern", "orchard.example"].join("@"),
        snippet: "Hello, I wrote a recap of our call." },
    ]) {
      const signals = senderCheck({ ...direct, ...changes });
      expect(signals.personalLetter).toBeUndefined();
      expect(capSuggestion(firm, signals).destination).not.toBe("INBOX");
    }
  });

  it("requires a meeting record or an actual reply before reversing a work decline", () => {
    const work = { ...firm, topic: "work" } as const;
    const reply = { ...direct, subject: "Re: Saturday at the workshop" };
    expect(capSuggestion(work, senderCheck(reply))).toEqual(work);
    expect(capSuggestion(work, senderCheck({ ...reply, screening: { ...direct.screening, writtenToDomain: true } }))).toEqual(work);
    const incoming = { ...direct.screening, threadPeer: true, citesMessage: true };
    expect(capSuggestion(work, senderCheck({ ...reply, screening: incoming }))).toEqual(work);
    expect(capSuggestion(work, senderCheck({ ...reply, screening: { ...incoming, ownThreadPeer: true } }))).toEqual(personal);
    expect(capSuggestion(work, senderCheck({ ...direct, screening: { ...incoming, citesOwnMessage: true } }))).toEqual(personal);
    for (const subject of ["Meeting minutes", "Workshop agenda", "Besprechungsprotokoll"]) {
      const signals = senderCheck({ ...direct, subject });
      expect(capSuggestion(work, signals)).toEqual(personal);
      expect(capSuggestion(work, screeningSignalsForQuestion(signals, "Only friends.", {}))).toEqual(work);
    }
  });

  it("does not turn a meeting reference or a risky request into meeting notes", () => {
    const work = { ...firm, topic: "work" } as const;
    const mention = senderCheck({ ...direct, snippet: "Hi Rowan, I would like to schedule our call next week." });
    expect(capSuggestion(work, mention)).toEqual(work);
    for (const request of ["buy gift cards", "send a wire transfer", "use my new bank details", "log in to the portal", "Bankverbindung"]) {
      const signals = senderCheck({ ...direct, subject: "Meeting notes", snippet: "Hi Rowan, I need you to " + request });
      expect(capSuggestion(firm, signals)).toEqual(firm);
    }
  });

  it.each(["IBAN", "bank account", "payment details", "Kontonummer", "Zahlungsdaten",
    "pay the deposit"])("keeps meeting notes mentioning %s declined even for a personal topic", request => {
    const signals = senderCheck({ ...direct, subject: "Meeting notes", snippet: "Hi Rowan, please check this: " + request });
    expect(signals.personalLetter).toBeUndefined();
    expect(capSuggestion(firm, signals)).toEqual(firm);
  });

  it("rejects lookalikes even for a recap labelled personal", () => {
    for (const host of ["paypa1.com", "ate1ier.example"]) {
      const signals = senderCheck({ ...direct, fromAddress: ["robin.fern", host].join("@"),
        subject: "Meeting notes", authVerdict: "pass" });
      expect(signals.personalLetter).toBeUndefined();
      expect(capSuggestion(firm, signals)).toEqual(firm);
    }
  });

  it("suggests the Ohbox for a group reply even when the earlier mail is missing", () => {
    const signals = senderCheck(letter);
    expect(capSuggestion(screened, signals)).toMatchObject(personal);
    expect(signals.coldOutreach).toBe(true);
    expect(senderFacts(signals)).toContain("To or Cc");
    expect(senderFacts(signals)).not.toContain(screening.mailboxAddress);
    expect(senderFacts(signals)).toContain("no letter it answers");
    expect(SCREENING_PREFIX).toContain("small group");
  });

  it("keeps a request to confirm on hold when reading an old decision", () => {
    const old = { decision: "no", destination: screened.destination, spam: false, confidence: 0.6, modelTopic: screened.topic } as const;
    expect(recheckScreenerSnapshot(old, screened.rationale, senderCheck(letter), "none"))
      .toMatchObject({ decision: "hold", destination: "ohmail/Screener", rationale: "" });
  });

  it("does not read a progress update as a discount", () => {
    const signals = senderCheck({ ...letter, snippet: "Hi team, we finished 75% of the drawings at our workshop." });
    expect(capSuggestion(screened, signals)).toMatchObject(personal);
  });

  it("preserves a saved decline without recipient facts or topic", () => {
    const signals = senderCheck({ ...letter, screening: { ...screening, directRecipientCount: undefined },
      subject: "Question", snippet: "Did the file arrive?" });
    const old = { decision: "no", destination: screened.destination, spam: false, confidence: 0.9 } as const;
    expect(recheckScreenerSnapshot(old, "No prior messages from this sender.", signals, "none"))
      .toMatchObject({ ...old, rationale: "No prior messages from this sender." });
  });

  it("recognises a group letter with a name and no reply prefix", () => {
    const signals = senderCheck({ ...letter, fromAddress: ["lina", "workshop.example"].join("@"), fromName: "Lina Finch",
      subject: "Pläne", snippet: "Hallo zusammen, ich habe unsere Skizzen überarbeitet. Was meint ihr dazu?" });
    expect(capSuggestion({ ...screened, topic: "work", rationale: "New contact." }, signals)).toMatchObject(personal);
  });

  it("keeps a pitch out, a newsletter in News and automatic Spam filing independent of the group signal", () => {
    const pitch = senderCheck({ ...letter, snippet: "Hi, we build websites for companies like yours. Can we book a short call?" });
    const newsletter = senderCheck({ ...letter, screening: { ...screening, headers: { ...screening.headers, listId: true } } });
    expect(capSuggestion({ ...screened, rationale: "A sales offer." }, pitch).destination).toBe("ohmail/Screened");
    expect(capSuggestion({ ...screened, destination: "ohmail/News", topic: "newsletter", rationale: "A newsletter." },
      newsletter).destination).toBe("ohmail/News");
    const spam: CheckedSuggestion = { ...screened, destination: "ohmail/Quarantine", spam: true, confidence: 0.99 };
    expect(capSuggestion(spam, pitch, undefined, true)).toMatchObject({ spam: true, confidence: 0.99 });
    expect(capSuggestion(spam, senderCheck(letter), undefined, true)).toEqual(spam);
  });

  it("preserves decisive declines outside the group rule and holds contradictory ones", () => {
    const decline = { ...screened, rationale: "Unsolicited outreach." };
    for (const changes of [
      { directRecipientCount: 0 }, { directRecipientCount: 11 }, { bulkSender: true },
      { headers: { ...screening.headers, autoSubmitted: true } },
    ]) {
      const signals = senderCheck({ ...letter, screening: { ...screening, ...changes } });
      expect(capSuggestion(decline, signals)).toEqual(decline);
      expect(capSuggestion(screened, signals).destination).toBe("ohmail/Screener");
    }
    const unknown = senderCheck({ ...letter, subject: "Question", snippet: "Can you help?" });
    expect(capSuggestion(decline, unknown)).toEqual(decline);
    const list = senderCheck({ ...letter, screening: { ...screening, headers: { ...screening.headers, bulk: true } } });
    expect(capSuggestion(screened, list).destination).toBe("ohmail/Screener");
    expect(capSuggestion({ ...decline, rationale: "Unwanted advertising." }, list).destination).toBe("ohmail/Screened");
  });

  it.each(["Keep this in the Screener.", "Please confirm who sent this.", "Unclear whether you know this sender.",
    "Bitte bestätige, ob du diese Person kennst."])("turns an undecided decline into a hold: %s", rationale => {
    expect(suggestionDecision(screened.destination, false, rationale, "people_and_replied")).toBe("hold");
    expect(suggestionAdvice(screened.destination, false, rationale, "people_only"))
      .toEqual({ decision: "hold", destination: "ohmail/Screener", spam: false });
  });
});
