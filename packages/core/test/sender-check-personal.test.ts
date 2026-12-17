import { describe, expect, it } from "vitest";
import { classifierHeaderFacts, SCREENING_PREFIX } from "../src/classify-prompt.js";
import { recheckScreenerSnapshot, suggestionAdvice, suggestionDecision } from "../src/screener-advice.js";
import { capSuggestion, senderCheck, senderFacts, type CheckedSuggestion, type ScreeningEvidence } from "../src/sender-check.js";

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
