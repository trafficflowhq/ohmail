import { describe, expect, it } from "vitest";
import { classifierHeaderFacts, classifyUserPayload, coerceScreeningResult } from "../src/classify-prompt.js";
import { capSuggestion, claimedIdentity, denyMayRuleTheAddress, isAdvisoryHoldReason,
  senderCheck, senderCheckAll, senderFacts, storedSuggestionReason, type ScreeningEvidence, type SenderCheckInput } from "../src/sender-check.js";
import { recheckScreenerSnapshot, screenerAdviceSnapshot } from "../src/screener-advice.js";

const address = (domain: string) => ["sender", domain].join("@");
const link = "https://" + "acrobat.adobe.com/id/urn:document:notice";
const subject = "Wichtige Mitteilung";
const stranger = {
  fromAddress: address("office.example"), fromName: "Alex", authVerdict: "pass", subject,
  snippet: `Guten Tag, bitte beachten Sie die wichtige Mitteilung: ${link} Freundliche Grüsse`,
};
const relay = {
  ...stranger, fromAddress: address("adobe.com"), fromName: "Alex (via Adobe Acrobat)",
  snippet: `Alex hat ein Dokument für Sie freigegeben. Wichtige Mitteilung.pdf Öffnen (${link})`,
};
function check(input: SenderCheckInput, over: Partial<ScreeningEvidence> = {}) {
  return senderCheck({ ...input, screening: {
    mailboxAddress: address("practice.example"), writtenToDomain: false, providerSpam: false,
    headers: classifierHeaderFacts({}, false), previouslyRead: false, domainInOhbox: false, ...over,
  } });
}
const inbox = coerceScreeningResult({ destination: "INBOX", confidence: 0.82, rationale: "A personal notice.", topic: "personal" });
const spam = coerceScreeningResult({ destination: "ohmail/Quarantine", confidence: 0.95, rationale: "A suspicious link.", topic: "security" });

describe("a shared document from a stranger", () => {
  it.each([
    ["service", check(relay)],
    ["service without visible link", check({ ...relay, snippet: "Open the document" })],
    ["other mail at the service", check(relay, { domainInOhbox: true, senderHistory: true })],
    ["unsubscribe", check(relay, { headers: { ...classifierHeaderFacts({}, false), listUnsubscribe: true } })],
    ["company", check(stranger)],
    ["personal", check({ ...stranger, fromAddress: address("freemail.example") })],
    ["shared provider", check({ ...stranger, fromAddress: address("gmx.ch") })],
    ["lookalike", check({ ...stranger, fromName: "Adobe Acrobat" })],
  ] as const)("bounds share advice and preserves independent Spam findings for %s", (kind, signals) => {
    expect(senderFacts(signals)).toContain("shared document");
    for (const model of [inbox, spam]) {
      for (const automatic of [false, true]) {
        const result = capSuggestion(model, signals, undefined, automatic);
        if (automatic && model.spam && signals.impersonation) {
          expect(result).toMatchObject({ destination: "ohmail/Quarantine", spam: true, confidence: 0.95,
            reasonCode: "brand_mismatch", letterOnly: true });
          expect(result.advisory).toBeFalsy();
          expect(storedSuggestionReason(result)).toBe("model_impersonation");
          continue;
        }
        expect(result).toMatchObject({
          destination: model.destination, spam: model.spam, confidence: 0.5, reasonCode: "share_link", advisory: true,
        });
        expect(result.spamHold).toBeUndefined();
        const reason = storedSuggestionReason(result);
        expect(reason).toBe("share_link");
        expect(isAdvisoryHoldReason(reason)).toBe(true);
        expect(denyMayRuleTheAddress(reason)).toBe(false);
        const snapshot = screenerAdviceSnapshot(result, signals, "people_and_replied", model);
        const display = recheckScreenerSnapshot(snapshot, result.rationale, signals, reason);
        if (!model.spam) {
          expect(snapshot.decision).toBe("yes");
          expect(display).toMatchObject({ decision: "yes", reasonCode: reason, confidence: 0.5 });
        } else if (["service", "service without visible link", "other mail at the service", "unsubscribe"].includes(kind)) {
          // The address belongs to the authenticated company, but is not its share notification address.
          expect(snapshot.decision).toBe("hold");
          expect(display).toMatchObject({ decision: "hold", holdReason: "protected", holdDetail: "notice", spam: false, confidence: 0 });
        } else {
          expect(snapshot.decision).toBe("no");
          expect(display).toMatchObject({ decision: "no", spam: true, confidence: 0.95 });
          expect(display).not.toHaveProperty("holdReason");
        }
      }
    }
  });

  it("checks the actual host and all the other text without disclosing the link in the facts", () => {
    const payload = classifyUserPayload({
      from: { name: relay.fromName, address: relay.fromAddress }, subject, snippet: relay.snippet, headersDigest: "", fewShot: [],
    });
    expect(payload.snippet).toContain("acrobat.adobe.com");
    for (const host of ["drive.google.com", "docs.google.com", "www.dropbox.com", "docusign.net", "we.tl",
      "wetransfer.com", "onedrive.live.com", "tenant.sharepoint.com", "1drv.ms"]) {
      const signals = check({ ...stranger, snippet: "Open (https://" + host + "/document)" });
      expect(senderFacts(signals)).toContain("shared document");
      expect(senderFacts(signals)).not.toContain(host);
      expect(capSuggestion({ ...inbox, confidence: 0.3 }, signals).confidence).toBe(0.3);
    }
    for (const text of [link + ".unrelated " + link, "https://" + "drive.google.com.example/file",
      "https://" + "example.org/?next=acrobat.adobe.com", "We went over the plans together. ".repeat(9) + link]) {
      expect(capSuggestion(inbox, check(stranger, { campaignText: text }))).toEqual(inbox);
    }
  });

  it("keeps established relationships and authenticated colleagues out of the warning", () => {
    expect(capSuggestion(inbox, check(stranger)).reasonCode).toBe("share_link");
    const correspondent = { ...check(stranger), correspondent: { sentAt: new Date(0).toISOString() } };
    for (const signals of [correspondent, check({ ...stranger, acceptedConversation: { via: "kept" } }),
      check(stranger, { mailboxAddress: ["colleague", "office.example"].join("@") })]) {
      expect(senderFacts(signals)).not.toContain("shared document");
      expect(capSuggestion(spam, signals)).toMatchObject({ destination: "INBOX", spam: false });
      expect(capSuggestion(inbox, signals).confidence).toBe(inbox.confidence);
    }
    expect(capSuggestion(inbox, check(stranger, { senderHistory: true }))).toEqual(inbox);
  });

  it.each([
    ["Adobe Acrobat", "Adobe", "adobe-documentcloud.example", ["adobe.com", "adobesign.com", "echosign.com"]],
    ["Adobe", "Adobe", "docs-portal.example", ["adobe.com"]],
    ["WeTransfer", "WeTransfer", "docs-portal.example", ["wetransfer.com"]],
  ] as const)("checks the %s identity separately from the document", (fromName, brand, domain, genuine) => {
    const input = { ...stranger, fromName, fromAddress: address(domain) };
    expect(claimedIdentity(input)?.brand).toBe(brand);
    expect(claimedIdentity({ ...input, fromName: "Alex", subject: fromName + ": " + subject })?.brand).toBe(brand);
    expect(check({ ...input, subject: subject + " – bitte sofort prüfen" }).impersonation?.brand).toBe(brand);
    for (const real of genuine) expect(claimedIdentity({ ...input, fromAddress: address(real) })).toBeUndefined();
  });
});

it.each(["auth", "campaign", "provider", "urgent", "lookalike"])("retains stronger Spam evidence for %s", kind => {
  const input = { ...stranger, subject: "Document for you", snippet: "Please review " + link };
  const brand = { ...input, fromName: "Dropbox", fromAddress: address("dropbox-files.example") };
  const signals = kind === "campaign"
    ? senderCheckAll(["one", "two", "three"].map(d => ({ ...input, fromAddress: address(d + ".example") })))[0]!
    : kind === "provider" ? check(input, { providerSpam: true })
    : kind === "auth" ? check({ ...input, authVerdict: "fail" })
    : check({ ...brand, subject: kind === "urgent" ? "Payment failed: invoice overdue" : input.subject });
  expect(senderFacts(signals)).toContain("shared document");
  const answer = capSuggestion(spam, signals, undefined, true);
  expect(answer).toMatchObject({ destination: "ohmail/Quarantine", confidence: 0.95, spam: true });
  expect(answer.advisory).toBeFalsy();
  expect(storedSuggestionReason(answer)).toBe(({ auth: "auth_fail", campaign: "campaign", provider: "none",
    urgent: "impersonation", lookalike: "model_impersonation" })[kind]);
  if (["auth", "campaign", "urgent"].includes(kind)) {
    expect(capSuggestion(inbox, signals)).toMatchObject({ destination: "ohmail/Quarantine", confidence: 0.9 });
  }
});

it.each([
  ["Acrobat Gymnastics Club", "gym.example"], ["Circus Acrobat School", "school.example"],
  ["Adobe Marketo Engage", "marketo.com"], ["Adobe Commerce", "magento.com"],
])("does not flag %s as an Adobe forgery", (fromName, domain) => {
  expect(claimedIdentity({ fromAddress: address(domain), fromName, subject: "Acrobat class" })).toBeUndefined();
});

it("uses Adobe context in a lookalike domain for a bare Acrobat name", () => {
  expect(claimedIdentity({ ...stranger, fromName: "Acrobat", fromAddress: address("adobe-notices.example") })?.brand).toBe("Adobe");
});

it("keeps a Spam answer as advice for a held relay even if its service has history", () => {
  const history = { knownSharer: true, senderHistory: true };
  const held = check(relay, history);
  expect(senderFacts(held)).not.toContain("same custom domain");
  expect(senderFacts(held)).toContain("new sender");
  expect(capSuggestion(spam, held)).toMatchObject({ destination: "ohmail/Quarantine", spam: true,
    confidence: 0.5, reasonCode: "share_link", advisory: true });
});

it.each(["personal", "promotion"] as const)("keeps independent %s mailing evidence scoped to the letter", topic => {
  const subject = topic === "personal" ? "One last question" : "Document for you";
  const signals = check({ ...stranger, subject, snippet: "Please review " + link });
  expect(signals.shareLink).toBe(true);
  const model = { ...spam, topic };
  const ordinary = capSuggestion(model, check({ ...stranger, subject, snippet: "Please review" }), undefined, true);
  expect(ordinary).toMatchObject({ letterOnly: true, spam: true, confidence: 0.95 });
  expect(capSuggestion(model, signals, undefined, true)).toEqual(ordinary);
});

it("does not treat a conversation with the relay or its own domain as proof for a new sharer", () => {
  const conversation = check({ ...relay, acceptedConversation: { via: "kept" } });
  const sameDomain = check(relay, { mailboxAddress: ["me", "adobe.com"].join("@") });
  for (const signals of [conversation, sameDomain]) {
    expect.soft(capSuggestion(spam, signals)).toMatchObject({ destination: "ohmail/Quarantine", confidence: 0.5,
      reasonCode: "share_link", advisory: true });
  }
});
