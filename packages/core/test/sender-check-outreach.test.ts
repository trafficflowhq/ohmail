import { expect, it } from "vitest";
import { classifierHeaderFacts } from "../src/classify-prompt.js";
import { recheckScreenerSnapshot, suggestionAdvice } from "../src/screener-advice.js";
import {
  capSuggestion, senderCheck, senderFacts, SOFT_CEILING, storedSuggestionReason, type CheckedSuggestion,
} from "../src/sender-check.js";

type Letter = {
  subject: string; snippet: string; count?: number; fromName?: string; local?: string; group?: boolean;
};
const recap = {
  subject: "Re: Design workshop",
  snippet: "Hello team, I wrote a recap of our planning session and the milestones we chose for spring.",
  count: 6, group: true,
};
const letters: Record<string, Letter> = {
  "Apollo quick question": { subject: "Quick question",
    snippet: "Hi Rowan, I noticed your studio is growing fast. We help teams book more meetings with outbound. Open to a short call next week?" },
  "fake reply": { subject: "Re: your email deliverability",
    snippet: "Hi Rowan, following up on my note below. I work with founders on cold email deliverability. Are you the right person to talk to?" },
  "sequence bump": { subject: "Re: Quick question",
    snippet: "Hi Rowan, just following up and bumping this to the top of your inbox. I think we could add real value. Any thoughts?" },
  "Lemlist first line": { subject: "Your studio and our platform",
    snippet: "Hey Rowan, loved your recent post about privacy. I'm reaching out because our platform helps apps grow their user base. Worth a chat?" },
  recruiter: { subject: "Senior role",
    snippet: "Hi Rowan, I'm a recruiter. I have a senior engineering role that matches your profile. Are you open to a quick chat this week?" },
  "SEO guest post": { subject: "Collaboration for your blog",
    snippet: "Hi there, I loved your article and I'd like to offer a guest post with a do-follow link on your blog. Let me know your rates." },
  "German agency": { subject: "Ihre App",
    snippet: "Hallo Rowan, ich bin von einer Agentur. Wir entwickeln Apps und Websites. Hätten Sie diese Woche Zeit für ein kurzes Gespräch?" },
  "last sequence step": { subject: "Re: Studio growth",
    snippet: "Hi Rowan, I haven't heard back so I'll assume the timing isn't right. If I should reach out to someone else, let me know." },
  "executive impersonation": { subject: "Are you available?", fromName: "Rowan Bird",
    snippet: "Hi, are you available? I need you to handle a confidential task for me today. Reply with your mobile number." },
  "Adobe lure": { subject: "Someone shared a document with you",
    snippet: "Hi, I have shared a document with you via Adobe Document Cloud. https://" + "files.example/open View document" },
  "document link alone": { subject: "Documents", snippet: "Hi, please see https://" + "files.example/share/document" },
  "named recap": { ...recap, fromName: "Robin Fern" },
  "dotted mailbox": recap,
  "plain mailbox": { ...recap, local: "rfern" },
  "no greeting": { ...recap, subject: "Workshop follow-up", snippet: "Thanks all for coming. Below a short summary of the next steps and owners." },
  "German reply": { ...recap, count: 4, subject: "AW: Projektstart",
    snippet: "Hallo zusammen, vielen Dank für das Gespräch. Anbei eine kurze Zusammenfassung unserer Besprechung." },
  introduction: { ...recap, count: 2, subject: "Re: Introduction",
    snippet: "Hi Rowan, thanks Lee for the intro. I'd love to learn more about your studio. Does Thursday work?" },
  "new colleague": { ...recap, count: 8, subject: "Re: Team lunch Friday", snippet: "Count me in, see you all there!" },
  "large group": { ...recap, count: 11, group: false },
  "blind copy": { ...recap, count: 0, group: false },
  "service notice": { subject: "Your trial ends in three days", local: "no-reply", fromName: "Studio App",
    snippet: "Your trial ends in three days. Upgrade to keep your projects." },
};

function check({ subject, snippet, count = 1, local = "robin.fern", fromName }: Letter) {
  return senderCheck({
    subject, snippet, fromName, fromAddress: [local, "workshop.example"].join("@"),
    screening: {
      mailboxAddress: ["rowan.bird", "atelier.example"].join("@"), directRecipientCount: count,
      writtenToDomain: false, providerSpam: false, domainInOhbox: false, headers: classifierHeaderFacts({}, false),
    },
  });
}

const decline: CheckedSuggestion = {
  topic: "work", destination: "ohmail/Screened", confidence: 0.85, spam: false, rationale: "Unsolicited outreach.",
};
const spam: CheckedSuggestion = {
  topic: "promotion", destination: "ohmail/Quarantine", confidence: 0.95, spam: true, rationale: "Cold sales outreach.",
};

it("distinguishes a one-to-one request from a sales pitch by the same named sender", () => {
  const sender = { subject: "Your website", fromName: "Robin Fern", count: 1 };
  const note = check({ ...sender, snippet: "Hello Rowan, I noticed the workshop dates changed. Can I still attend on Friday?" });
  const pitch = check({ ...sender, snippet: "Hello Rowan, we help brands and startups grow their search traffic. I would love to send you a free audit of your website." });
  expect(capSuggestion(decline, note, undefined, true)).toEqual(decline);
  expect(capSuggestion({ ...decline, topic: "personal" }, note, undefined, true)).toMatchObject({
    destination: "INBOX", confidence: SOFT_CEILING, reasonCode: "personal_letter",
  });
  expect(pitch.personalLetter).toBeUndefined();
  expect(pitch.salesPitch).toBe(true);
  const personal = { ...decline, topic: "personal" } as const;
  expect(capSuggestion(personal, pitch)).toEqual(personal);
  expect(capSuggestion(spam, pitch)).toEqual({ ...spam, confidence: SOFT_CEILING });
  expect(capSuggestion(spam, pitch, undefined, true)).toEqual(spam);
  expect(capSuggestion(decline, pitch)).toEqual(decline);
});

it("keeps a cold follow-up out of the Ohbox even when sent to one person", () => {
  const signals = check({ subject: "Letzte Frage", fromName: "Robin Fern",
    snippet: "Hallo Rowan, ich wollte wissen, ob du noch interessiert bist." });
  expect(signals.coldOutreach).toBe(true);
  expect(capSuggestion(decline, signals)).toEqual(decline);
  expect(capSuggestion(spam, signals, undefined, true)).toMatchObject(spam);
});

it.each(Object.entries(letters))("keeps the model and filing boundaries for %s", (_, letter) => {
  const signals = check(letter);
  const reply = /^(?:Re|AW):/u.test(letter.subject);
  expect(Boolean(signals.personalLetter)).toBe(!!letter.group);
  expect(Boolean(signals.coldOutreach)).toBe(reply);
  expect(signals.protectedSender).toBeUndefined();
  if (reply) expect(senderFacts(signals)).toContain("no letter it answers");

  for (const topic of ["promotion", "work"] as const) {
    const proposal = { ...spam, topic };
    const supported = topic === "promotion" || reply;
    const manual = capSuggestion(proposal, signals);
    const auto = capSuggestion(proposal, signals, undefined, true);
    if (supported) {
      expect(manual).toMatchObject({ ...proposal, confidence: SOFT_CEILING });
      expect(auto).toMatchObject(proposal);
      expect(Boolean(auto.letterOnly)).toBe(!reply);
    } else {
      expect(manual).toMatchObject({ spamHold: true, destination: "ohmail/Screener" });
      expect(auto).toEqual(manual);
    }
  }

  const inbox: CheckedSuggestion = { ...decline, destination: "INBOX", confidence: 0.7, rationale: "A direct note." };
  expect(capSuggestion(inbox, signals)).toEqual(inbox);
  for (const topic of ["promotion", "work", "job", "security", "banking", "government", "other"] as const) {
    const review = topic === "other";
    const answer = review
      ? { ...decline, topic, confidence: 0.6, rationale: "Leave this in the Screener until you decide." }
      : { ...decline, topic };
    for (const auto of [false, true]) {
      const result = capSuggestion(answer, signals, undefined, auto);
      if (letter.group && (topic === "work" || topic === "other")) {
        expect(result).toEqual({ destination: "INBOX", confidence: SOFT_CEILING, spam: false, rationale: "", reasonCode: "personal_letter" });
      } else if (review) {
        expect(result).toMatchObject({ destination: "ohmail/Screener", confidence: 0, rationale: "" });
      } else {
        expect(result).toEqual(answer);
        expect(storedSuggestionReason(result)).toBe("none");
        expect(suggestionAdvice(result.destination, false, result.rationale, "people_and_replied").decision).toBe("no");
      }
    }
  }
  for (const verdict of [decline, spam]) {
    const snapshot = { decision: "no", destination: verdict.destination, spam: verdict.spam, confidence: verdict.confidence,
      modelConfidence: verdict.confidence, modelSpam: verdict.spam, modelTopic: verdict.topic } as const;
    expect(recheckScreenerSnapshot(snapshot, verdict.rationale, signals, "none")).toMatchObject({
      decision: "no", destination: verdict.destination, spam: verdict.spam, confidence: verdict.confidence, rationale: verdict.rationale,
    });
  }
});

it.each(["bumping this", "following up", "circling back", "quick question", "did you get a chance",
  "I haven't heard back", "handle a confidential task", "I shared a document with you via Adobe"])(
  "does not rescue a sequence or lure copied to colleagues: %s", words => {
    const signals = check({ ...recap, snippet: "Hi all, " + words + ". I hope we can talk." });
    expect(capSuggestion(decline, signals)).toEqual(decline);
    expect(capSuggestion(spam, signals, undefined, true)).toEqual(spam);
  },
);

it("a Spam answer held for a word becomes a plain hold once the account knows the sender", () => {
  const stranger = { senderDomain: "yearplan.example", urgency: false, newCompanyDomain: true } as const;
  const held = { decision: "hold", destination: "ohmail/Screener", spam: false, confidence: 0,
    modelConfidence: 0.97, modelSpam: true, modelTopic: "work", modelDestination: "ohmail/Quarantine" } as const;
  for (const known of [{ correspondent: { sentAt: "2026-05-02" } }, { writtenToDomain: true }, { protectedSender: true, familiarSender: true }] as const) {
    const now = recheckScreenerSnapshot(held, "", { ...stranger, ...known }, "spam_hold");
    expect(now).toMatchObject({ decision: "hold", confidence: 0 });
    expect(now).not.toHaveProperty("modelSpam");
  }
});

it.each(["Fwd: Invitation: Planning meeting", "WG: Deine Rechnung"])("a forwarded subject alone makes nobody familiar: %s", (subject) => {
  const signals = check({ ...recap, subject });
  expect(signals).toMatchObject({ protectedSender: true });
  expect(signals).not.toHaveProperty("familiarSender");
});
