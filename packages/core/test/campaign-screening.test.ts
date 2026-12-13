import { describe, expect, it } from "vitest";
import { classifierHeaderFacts, coerceScreeningResult } from "../src/classify-prompt.js";
import { commitChange, planChange, UNMETERED_STORAGE_CAP } from "../src/pipeline.js";
import { suggestionDecision } from "../src/screener-advice.js";
import { capSuggestion, CAP_CONFIDENCE, senderCheck } from "../src/sender-check.js";
import { FakeRepo } from "./fakes.js";

const sender = "bulletin@park-group.example";
const petition = "Rettet den Stadtwald. Schon 18 420 Unterschriften. Jetzt Petition unterschreiben!";
const receipt = "Die Zahlung ist eingegangen. Im Anhang finden Sie Ihren Beleg.";
const headers = { "list-id": ["<updates.park-group.example>"] };

function check(subject: string, snippet: string, previouslyRead = false) {
  return senderCheck({
    fromAddress: sender,
    subject,
    snippet,
    screening: {
      mailboxAddress: "team@office.example",
      writtenToDomain: false,
      providerSpam: false,
      previouslyRead,
      headers: classifierHeaderFacts(headers, false),
    },
  });
}

async function deliver(repo: FakeRepo, subject: string, body: string, withListHeader = true) {
  const raw = Buffer.from([
    "From: " + sender,
    "To: team@office.example",
    ...(withListHeader ? ["List-Id: <updates.park-group.example>"] : []),
    "Content-Type: text/plain; charset=utf-8",
    "Subject: " + subject,
    "",
    body,
  ].join("\r\n"));
  const deps = { repo, accountId: "account", mailboxId: "mailbox" };
  const plan = await planChange({ type: "create", locator: { folder: "INBOX", ref: "1:5" }, raw }, deps);
  return commitChange(plan, { ...deps, storageCap: UNMETERED_STORAGE_CAP });
}

describe("first-contact campaigns", () => {
  const spam = coerceScreeningResult({ destination: "ohmail/Quarantine", confidence: 0.99, spam: false });
  const malformed = coerceScreeningResult({ destination: "Spam", confidence: "0.99", spam: true });

  it.each([
    ["Thank you for your purchase", "Order confirmation. Payment received. Donate now.", "ohmail/Receipts"],
    ["Vielen Dank für Ihren Einkauf", "Ihre Bestellung ist unterwegs. Die Rechnung liegt bei. Jetzt spenden.", "ohmail/Receipts"],
    ["Ihr Antrag wurde genehmigt", "Der Bescheid steht im Serviceportal bereit. Jetzt spenden.", "ohmail/News"],
    ["An update for you", "Your application has been approved. View the notice in your government portal. Donate now.", "ohmail/News"],
  ])("protects transactional mail at ingest and on review for %s", async (subject, body, destination) => {
    const repo = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => false });
    expect.soft((await deliver(repo, subject, body)).action).toEqual({ type: "move", to: "ohmail/Screener" });
    const advice = coerceScreeningResult({ destination, confidence: 0.99, rationale: "Confirmation" });
    expect.soft(capSuggestion(advice, check(subject, body))).toEqual(advice);
    expect(capSuggestion(spam, check(subject, body))).toMatchObject({ destination, spam: false });
  });

  it.each([
    "What advice would you give today to a first-time volunteer?",
    "Spenden Sie den Helfern Applaus!",
  ])("requires a fundraising context for ambiguous requests like %s", async (question) => {
    const repo = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => false });
    expect.soft(capSuggestion(malformed, check("Volunteer workshop", question))).toEqual(malformed);
    expect((await deliver(repo, "Volunteer workshop", question)).action)
      .toEqual({ type: "move", to: "ohmail/Screener" });
    expect(capSuggestion(malformed, check("Help our fundraiser", "Give today to fund a new shelter.")))
      .toMatchObject({ destination: "ohmail/Quarantine", spam: true });
  });

  it("finds the signing request in the middle of a longer mailing", async () => {
    const repo = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => false });
    const section = "Der Wald ist für alle da. ".repeat(105);
    const body = section + petition + " " + section;
    expect((await deliver(repo, "Ein Wald für morgen", body)).action)
      .toEqual({ type: "move", to: "ohmail/Quarantine" });
  });

  it("preserves and corroborates Spam advice on a single unsolicited petition mailing", () => {
    expect(spam.spam).toBe(true);
    expect(capSuggestion(spam, check("Ein Wald für morgen", petition))).toMatchObject({
      destination: "ohmail/Quarantine", spam: true, confidence: 0.99,
    });
  });

  it("resolves a malformed model result with campaign evidence and otherwise keeps it for review", () => {
    expect(malformed).toMatchObject({ destination: "ohmail/Screener", confidence: 0, spam: false });
    const ordinary = capSuggestion(malformed, check("Ein Wald für morgen", "Wir treffen uns am Samstag."));
    expect(suggestionDecision(ordinary.destination, ordinary.spam, ordinary.rationale, "people_and_replied")).toBe("hold");
    expect(capSuggestion(malformed, check("Ein Wald für morgen", petition))).toMatchObject({
      destination: "ohmail/Quarantine", spam: true, confidence: CAP_CONFIDENCE,
    });
  });

  it("recommends News when a reader has opened this newsletter before", () => {
    expect(capSuggestion(spam, check("Ein Wald für morgen", petition, true))).toMatchObject({
      destination: "ohmail/News", spam: false,
    });
  });

  it("keeps an order confirmation out of Spam even with a campaign appeal in its footer", () => {
    const result = capSuggestion(spam, check("Bestellbestätigung", receipt + " " + petition));
    expect(result).toMatchObject({ destination: "ohmail/Receipts", spam: false });
  });

  it("files an unsolicited campaign letter to Spam without a classifier", async () => {
    const repo = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => false });
    expect((await deliver(repo, "Ein Wald für morgen", petition)).action).toEqual({
      type: "move", to: "ohmail/Quarantine",
    });
    const noListHeader = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => false });
    expect((await deliver(noListHeader, "Ein Wald für morgen", petition + " Newsletter abbestellen.", false)).action)
      .toEqual({ type: "move", to: "ohmail/Quarantine" });
    const read = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => true });
    expect((await deliver(read, "Ein Wald für morgen", petition)).action).toEqual({
      type: "move", to: "ohmail/Screener",
    });
  });

  it("keeps a known newsletter in News and a new government service notice out of Spam", async () => {
    const fresh = Object.assign(new FakeRepo(), { hasCampaignSenderHistory: async () => false });
    expect((await deliver(fresh, "Ihr Steuerbescheid ist verfügbar", petition)).action).toEqual({
      type: "move", to: "ohmail/Screener",
    });
    const repo = new FakeRepo();
    repo.senders.add(sender);
    expect((await deliver(repo, "Ein Wald für morgen", petition)).action).toEqual({
      type: "move", to: "ohmail/News",
    });
  });
});
