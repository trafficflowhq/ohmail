import { isRelayShare } from "../src/document-share.js";
import { describe, expect, it } from "vitest";
import { effectForDestination, evaluateRules, type Rule } from "../src/rules.js";
import { claimedIdentity } from "../src/sender-check.js";
import type { NormalizedMessage } from "../src/types.js";

function gate(domain: string, name: string, over: Partial<Rule> | null, inferred = false) {
  const address = ["notify", domain].join("@");
  const subject = "Wichtige Mitteilung";
  const msg: NormalizedMessage = {
    canonical: { messageIdHeader: null, bodyHash: "share" }, subject, from: { name, address }, to: [],
    date: null, headers: {}, textBody: "Open document", htmlBody: null, hasAttachments: false, attachments: [],
  };
  const destination = over?.destination ?? "INBOX";
  const rule: Rule = {
    id: "rule", kind: "sender", match: address, destination, effect: effectForDestination(destination),
    priority: 0, provenance: "promoted", enabled: true, subjectContains: null, ...over,
  };
  return evaluateRules({
    msg, rules: over ? [rule] : [], ownAddresses: new Set(),
    knownSenders: { addresses: new Set([address]), inferred: new Set(inferred ? [address] : []), lists: new Map() },
    auth: "pass", ohboxPolicy: "people_and_replied",
    identity: claimedIdentity({ fromName: name, fromAddress: address, subject }) ?? null,
  });
}

describe("a service relays documents for different people", () => {
  it.each([
    ["adobe.com", "Adobe Acrobat"], ["drive-shares-dm-noreply.google.com", "Google Drive"],
    ["dropboxmail.com", "Dropbox"], ["docusign.net", "DocuSign"], ["wetransfer.com", "WeTransfer"],
    ["mail.onedrive.com", "OneDrive"], ["sharepointonline.com", "SharePoint"],
  ])("screens each share through %s even after admitting the service", (domain, service) => {
    const name = `Alex (via ${service})`;
    for (const rule of [{}, { kind: "domain", match: domain }, { subjectContains: "Invoice" }, null] as const) {
      expect(gate(domain, name, rule)).toMatchObject({ destination: "ohmail/Screener", matchedRuleId: null });
    }
    expect(gate(domain, name, { destination: "ohmail/Screened" }).destination).toBe("ohmail/Screened");
  });

  it("keeps invoices and real contacts admitted while holding lookalikes at inferred contacts", () => {
    expect(gate("adobe.com", "Alex via Adobe Acrobat", {}).destination).toBe("ohmail/Screener");
    expect(gate("adobe.com", "Adobe Billing", {}).destination).toBe("INBOX");
    expect(gate("freemail.example", "Alex", { provenance: "seeded-from-sent" }).destination).toBe("INBOX");
    expect(gate("freemail.example", "Alex", null).source).toBe("unclear");
    for (const name of ["Adobe Acrobat", "Dropbox", "WeTransfer"]) {
      expect(gate("docs-portal.example", name, null, true).destination).toBe("ohmail/Screener");
    }
  });
});

const colleague = ["alex", "design.example"].join("@");
const service = ["drive-shares-dm-noreply", "google.com"].join("@");
const adobe = ["message", "adobe.com"].join("@");
const docs = ["comments-noreply", "docs.google.com"].join("@");
const own = ["me", "design.example"].join("@");
it.each([
  [adobe, "Alex Test via Adobe Acrobat"],
  [service, "Alex Test (via Google Drive)"],
  [docs, "Alex Test via Shared Folder (Google Docs)"],
  [["no-reply", "microsoft.com"].join("@"), "Alex Test via OneDrive"],
])("never takes the name or a contact or rule alone as proof for %s", (address, name) => {
  const knownSenders = { addresses: new Set([colleague]), inferred: new Set<string>(), lists: new Map(),
    names: new Map([["alex test", colleague]]) };
  const rule: Rule = { id: "person", kind: "sender", match: colleague, destination: "INBOX",
    effect: "allow", priority: 0, provenance: "promoted", enabled: true, subjectContains: null };
  for (const reply of [undefined, [colleague], ["invalid"], [address], [colleague, service], [["other", "elsewhere.example"].join("@")]]) {
    const msg: NormalizedMessage = {
      canonical: { messageIdHeader: null, bodyHash: "share" }, subject: "Budget", from: { address, name }, to: [],
      date: null, headers: reply ? { "reply-to": reply } : {}, textBody: "", htmlBody: null, hasAttachments: false, attachments: [],
    };
    for (const rules of [[], [rule]]) {
      expect.soft(evaluateRules({ msg, rules, ownAddresses: new Set(), knownSenders,
        auth: "pass", ohboxPolicy: "people_and_replied", identity: null }).destination).toBe("ohmail/Screener");
    }
  }
});
it("recognizes signature and document notifications without granting every service message access", () => {
  expect(gate("mail.hellosign.com", "Alex via Dropbox Sign", {}).destination).toBe("ohmail/Screener");
  expect(gate("box.com", "Alex via Box", {}).destination).toBe("ohmail/Screener");
  expect(gate("canva.com", "Alex via Canva", {}).destination).toBe("ohmail/Screener");
});

it.each([
  ["no-reply", "sharepointonline.com", "Alex shared a file with you"],
  ["noreply", "wetransfer.com", "Alex sent you files via WeTransfer"],
  ["noreply", "mail.hellosign.com", "Alex has requested your signature"],
  ["noreply", "box.com", "Alex shared a file with you"],
])("distinguishes sharing notifications at %s on %s from ordinary mail", (local, domain, subject) => {
  const address = [local, domain].join("@");
  expect(isRelayShare(address, "Alex", subject)).toBe(true);
  expect(isRelayShare(address, "Accounts", "Your invoice")).toBe(false);
});

it("requires actual Sent mail to an external sharer on an authenticated Google notification", async () => {
  const { FakeRepo } = await import("./fakes.js");
  const { planChange } = await import("../src/pipeline.js");
  const cited = ["accepted", "practice.example"].join("@");
  async function arrive(from: string, name: string, written: boolean, sameDomain = false, pass = true, reply = colleague) {
    const raw = Buffer.from([
      "From: " + name + " <" + from + ">",
      "Reply-To: Alex Test <" + reply + ">",
      "In-Reply-To: <" + cited + ">",
      "Authentication-Results: mx.example; dmarc=" + (pass ? "pass" : "fail"),
      "Subject: Shared plans", "", "Please review.",
    ].join("\r\n"));
    const repo = Object.assign(new FakeRepo(), {
      hasWrittenTo: async (_account: string, author: string) => written && author === colleague,
      isCorrespondent: async () => null,
      acceptedConversation: async () => ({ via: "kept" as const, corroboration: "named" as const,
        threadId: "thread", citedMessageId: "accepted", namedBy: "participant" }),
    });
    const plan = await planChange({ type: "create", locator: { folder: "INBOX", ref: "1:1" }, raw }, {
      repo, accountId: "account", mailboxId: "mailbox", trustedAuthservIds: new Set(["mx.example"]),
      ownAddresses: new Set(sameDomain ? [own] : []),
    });
    expect(plan.new?.authVerdict).toBe(pass ? "pass" : "fail");
    return plan.new?.desired;
  }
  for (const [from, name] of [[service, "Alex via Google Drive"], [docs, "Google Docs"]] as const) {
    expect.soft(await arrive(from, name, true)).toBe("INBOX");
    expect.soft(await arrive(from, name, false)).toBe("ohmail/Screener");
    expect.soft(await arrive(from, name, true, true)).toBe("ohmail/Screener");
    expect.soft(await arrive(from, name, true, false, false)).toBe("ohmail/Screener");
    expect.soft(await arrive(from, name, true, false, true, service)).toBe("ohmail/Screener");
  }
  expect.soft(await arrive(adobe, "Alex via Adobe Acrobat", true)).toBe("ohmail/Screener");
  expect.soft(await arrive(["other", "google.com"].join("@"), "Alex via Google Drive", true)).toBe("ohmail/Screener");
});
