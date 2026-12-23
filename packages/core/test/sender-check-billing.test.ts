import { describe, expect, it } from "vitest";
import { personalAt } from "../../../test/support/fixture-credentials.js";
import {
  CAP_CONFIDENCE,
  capSuggestion,
  claimedIdentity,
  impersonationFiling,
  senderCheck,
  senderFacts,
  type CheckedSuggestion,
  type SenderCheckInput,
} from "../src/sender-check.js";

const NEWS: CheckedSuggestion = {
  destination: "ohmail/News",
  confidence: 0.72,
  rationale: "An automated billing notice.",
  spam: false,
};
const PHISH: SenderCheckInput = {
  fromAddress: "notices@unrelated.example",
  fromName: "ChatGPT Abrechnungsteam",
  subject: "Letzte Erinnerung: Die Zahlungsmethode ist abgelaufen",
  snippet: "",
  authVerdict: "signed_unaligned",
};

function advice(message: SenderCheckInput) {
  return capSuggestion(NEWS, senderCheck(message));
}

describe("urgency in a billing or account notice claiming a brand", () => {
  it.each([
    { ...PHISH, brand: "OpenAI" },
    {
      ...PHISH,
      fromName: "OpenAI Billing Team",
      subject: "Final reminder: Your payment method expires",
      brand: "OpenAI",
    },
    {
      ...PHISH,
      fromName: "Stripe Billing",
      subject: "Action required: Update your payment method",
      brand: "Stripe",
    },
    { ...PHISH, authVerdict: "aligned", brand: "OpenAI" },
    { ...PHISH, authVerdict: null, brand: "OpenAI" },
  ])("overrides News for the $brand claim with auth $authVerdict", ({ brand, ...letter }) => {
    expect(advice(letter)).toEqual({
      destination: "ohmail/Quarantine",
      confidence: CAP_CONFIDENCE,
      rationale: "",
      spam: true,
      reasonCode: "impersonation",
    });
    expect(claimedIdentity({ ...letter, fromName: letter.fromName ?? null })).toEqual({ brand, via: "name" });
    expect(senderFacts(senderCheck(letter))).toContain(`the sender claims to be ${brand}`);
  });

  it.each([
    {
      label: "an aligned newsletter from the brand",
      fromAddress: personalAt("fixture.news", "email.openai.com"),
      fromName: "ChatGPT Newsletter",
      subject: "The latest product updates",
    },
    {
      label: "a person whose name includes a brand word",
      fromAddress: "alex@studio.example",
      fromName: "Alex Stripe",
    },
    {
      label: "a reseller describing what it bills for",
      fromAddress: "billing@reseller.example",
      fromName: "Northwind Billing for ChatGPT",
    },
    {
      label: "a forwarding service named in From",
      fromAddress: "forward@relay.example",
      fromName: "ChatGPT Abrechnungsteam via Northwind",
    },
    {
      label: "a forwarded copy with a subject prefix",
      fromAddress: "forward@relay.example",
      subject: `WG: ${PHISH.subject}`,
    },
    {
      label: "a service name without an urgent account or payment subject",
      subject: "Neue Funktionen im Dezember",
    },
  ])("distinguishes the direct pressure from $label", ({ label, ...changes }) => {
    const letter = { ...PHISH, ...changes, authVerdict: "aligned" };
    expect(advice(letter).destination).toBe("ohmail/News");
    expect(claimedIdentity({ ...letter, fromName: letter.fromName ?? null })).toBeUndefined();
    expect(advice({ ...PHISH, authVerdict: "aligned" }).spam).toBe(true);
  });
});

describe("billing pressure using a company outside the dictionary", () => {
  const unknown = {
    ...PHISH,
    fromName: "Velunora Zahlungsteam",
    subject: "Velunora: Ihre Zahlungsart ist abgelaufen",
    authVerdict: "aligned",
  };
  it.each(["fail", "signed_unaligned"])("recommends review of an urgent mismatch with auth %s", (authVerdict) => {
    const signals = senderCheck({ ...unknown, authVerdict });
    const model = { ...NEWS, destination: "ohmail/Quarantine" as const, spam: true, confidence: 0.99 };
    for (const proposed of [NEWS, model]) {
      expect(capSuggestion(proposed, signals)).toMatchObject({
        destination: "ohmail/Quarantine", confidence: 0.7, spam: true, reasonCode: "impersonation",
      });
    }
    expect(senderFacts(signals)).toContain("the billing or account claim does not match the sending domain");
    expect(senderFacts(signals)).not.toContain("Velunora");
  });

  it("treats a lookalike of a known domain as evidence independent of its own alignment", () => {
    expect(advice({ ...unknown, fromAddress: "office@paypa1.com" })).toMatchObject({
      destination: "ohmail/Quarantine", confidence: 0.7, spam: true,
    });
  });

  it.each([
    {
      fromName: "Linden Werkstatt Abrechnung",
      fromAddress: "office@lw-zh.example",
      subject: "Letzte Erinnerung: Ihre Rechnung ist überfällig",
    },
    {
      fromName: "Nordlicht Marktplatz Billing",
      fromAddress: "office@nm-shop.example",
      subject: "Final reminder: Your subscription payment expired",
    },
    {
      fromName: "Amelie Apple",
      subject: "Amelie Apple: Urgent reminder for your overdue invoice",
    },
  ])("leaves the aligned first-contact invoice from $fromName alone", (changes) => {
    expect(advice({ ...unknown, ...changes }).destination).toBe("ohmail/News");
  });

  it.each(["Billing Department", "Abteilung Abrechnung", "BillingTeam"])(
    "does not infer an organisation from the job title %s",
    (fromName) => {
      const letter = { ...unknown, fromName, authVerdict: "signed_unaligned" };
      expect(senderCheck(letter).billingImpersonation).toBeUndefined();
      expect(advice(letter).destination).toBe("ohmail/News");
    },
  );

  it.each([
    { fromName: "Nordlicht Marktplatz Billing", fromAddress: "office@nordmarkt.example" },
    { fromName: "Northlight Harbor Billing", fromAddress: "office@northa.example" },
  ])("recognizes a contracted company name even when alignment is missing ($fromName)", (company) => {
    const letter = { ...unknown, ...company, authVerdict: "signed_unaligned" };
    expect(advice(letter).destination).toBe("ohmail/News");
  });

  it.each(["aligned", "unavailable", null])("keeps urgent billing advice out of Spam without positive evidence (%s)", (authVerdict) => {
    const letter = { ...unknown, authVerdict };
    expect(advice(letter).destination).toBe("ohmail/News");
    expect(capSuggestion({ ...NEWS, destination: "ohmail/Quarantine", confidence: 0.99, spam: true },
      senderCheck(letter))).toMatchObject({ destination: "ohmail/Screener", spam: false });
  });

  it.each([
    { fromName: "Amelie Apple", subject: "Action required: Your payment method expired" },
    {
      fromAddress: "alex.walker@studio.example",
      fromName: "Alex Walker",
      subject: "Alex Walker: Final reminder to update your payment method",
    },
    { fromName: "Bergwiese Marketplace Billing for ChatGPT" },
    { fromName: "Inbox Relay via Velunora" },
    { subject: `Re: Fwd: ${unknown.subject}` },
    { fromAddress: "renewal@notices.velunora.example" },
    { fromName: "Schreinerei Bergwiese GmbH", subject: "Zahlungserinnerung: Ihre Rechnung ist überfällig" },
  ])("distinguishes a legitimate sender from the unrelated claim (%#)", (changes) => {
    expect(advice({ ...unknown, ...changes }).destination).toBe("ohmail/News");
    expect(advice({ ...unknown, authVerdict: "fail" }).spam).toBe(true);
  });
});

it("a company outside the list is never filed for its wording, however urgent the bill", () => {
  const letter = { ...PHISH, fromName: "Bergwiese Hosting Billing", fromAddress: "renewal@notices.velunora.example",
    subject: "Final reminder: your payment method expired" };
  expect(claimedIdentity(letter)).toBeUndefined();
  for (const senderCheck of ["none", "impersonation"]) {
    expect(impersonationFiling({
      letter: { ...letter, senderCheck, senderCheckBrand: null, sensitivityCategory: null, replyTo: [], signatures: [], inKeptConversation: false,
        authVerdict: "fail", passedOn: false, modelSaidSpam: true },
      ties: { own: false, consented: false, correspondent: false, keptBefore: false, listed: false, putBack: false },
    }).file).toBe(false);
  }
});
