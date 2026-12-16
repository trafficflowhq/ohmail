import { expect, it } from "vitest";
import { FakeRepo } from "./fakes.js";
import { planChange } from "../src/pipeline.js";
import * as shares from "../src/document-share.js";
import type { Rule } from "../src/rules.js";

const alex = ["alex", "studio.example"].join("@");
const sam = ["sam", "studio.example"].join("@");
const held = "ohmail/Screener";
const spam = "ohmail/Quarantine";
const dropbox = ["no-reply", "dropbox.com", "Dropbox", "Alex shared a folder with you"];
const transfer = ["noreply", "wetransfer.com", "WeTransfer", "Alex sent you files via WeTransfer"];
const drive = ["drive-shares-noreply", "google.com", "Google Drive"];
const cases = [
  dropbox,
  transfer,
  drive,
  ["drive-shares-dm-noreply", "google.com", "Google Drive"],
  ["comments-noreply", "docs.google.com", "Google Docs"],
  ["message", "adobe.com", "Adobe Acrobat"],
  ["adobesign", "adobesign.com", "Adobe Sign"],
  ["echosign", "echosign.com", "EchoSign"],
  ["noreply", "mail.hellosign.com", "Dropbox Sign"],
  ["no-reply", "sharepointonline.com", "SharePoint"],
  ["no-reply-sharepointonline", "team.onmicrosoft.com", "SharePoint"],
  ["noreply", "mail.onedrive.com", "OneDrive"],
  ["noreply", "box.com", "Box"],
  ["no-reply", "box.com", "Box"],
  ["no-reply", "dropbox.com", "Dropbox Transfer", "Alex sent you a Dropbox Transfer"],
  ...[
    "docusign.net",
    "eumail.docusign.net",
    "camail.docusign.net",
    "aumail.docusign.net",
    "docusign.com",
  ].map((host) => ["dse", host, "DocuSign"]),
  ...["dse_demo", "dse_na" + 3].map((local) => [local, "docusign.net", "DocuSign"]),
];
function allow(kind: Rule["kind"], match: string): Rule {
  return {
    kind,
    match,
    id: match,
    enabled: true,
    destination: "INBOX",
    effect: "allow",
    priority: 0,
    provenance: "manual",
    subjectContains: null,
  };
}
async function arrive(
  [local, host, brand, subject = "Please review this document"]: string[],
  options: {
    reply?: string[];
    dkim?: string;
    signer?: string;
    backlog?: boolean;
    spf?: string;
    dmarc?: string;
    name?: string;
    learned?: string;
    direct?: boolean;
    trust?: boolean;
    unknown?: boolean;
    evidence?: "missing" | "untrusted" | "partial";
    relationship?: "contact" | "rule" | "written" | "own" | "domain";
    body?: string;
  } = {},
) {
  const address = [local, host].join("@");
  const repo = Object.assign(new FakeRepo(), {
    hasWrittenTo: async (_: string, a: string) =>
      a === alex || (options.relationship === "written" && a === address),
  });
  if (!options.unknown) {
    repo.senders.add(address);
    repo.rules.push(allow("sender", address));
  }
  if (options.relationship === "contact") repo.senders.add(address);
  if (options.relationship === "rule") repo.rules.push(allow("sender", address));
  if (options.relationship === "domain") repo.rules.push(allow("domain", host!));
  for (const service of options.learned?.split(",") ?? [])
    repo.rules.push(allow("share", service + ":" + alex));
  const report =
    "mx.example; dmarc=" +
    (options.dmarc ?? "pass") +
    " header.from=" +
    host +
    "; dkim=" +
    (options.dkim ?? "pass") +
    " header.d=" +
    (options.signer ?? host) +
    "; spf=pass smtp.mailfrom=" +
    (options.spf ?? "bounce." + host);
  const raw = Buffer.from(
    [
      "From: " + (options.name ?? (options.direct ? "Alex" : brand)) + " <" + address + ">",
      ...(options.reply ?? [alex]).map((v) => "Reply-To: " + v),
      "X-Mailgun-Variables: " + JSON.stringify({ on_behalf_of_email: alex }),
      ...(options.trust === false ? ["Authentication-Results: bad.example; dmarc=pass"] : []),
      ...(options.evidence === "missing"
        ? []
        : ["Authentication-Results: " + (options.evidence === "partial" ? "mx.example; spf=pass" : report)]),
      "Subject: " + subject,
      "",
      options.body ?? "Requested by " + alex + " https://app.box.com/s/example",
    ].join("\r\n"),
  );
  const plan = await planChange(
    { type: "create", locator: { folder: "INBOX", ref: "1:1" }, raw, internalDate: new Date(1) },
    {
      repo,
      accountId: "account",
      mailboxId: "mailbox",
      trustedAuthservIds: new Set(options.evidence === "untrusted" ? [] : ["mx.example"]),
      ownAddresses: new Set(options.relationship === "own" ? [["me", host].join("@")] : []),
      ...(options.backlog ? { screeningCutoff: new Date(2) } : {}),
    },
  );
  return plan.new?.desired;
}

it.each(cases)(
  "holds broken signatures even with an address rule and rejects impostors for %s on %s",
  async (local, host, brand, subject) => {
    const sample = [local, host, brand, subject];
    const google = host.endsWith("google.com");
    expect
      .soft(
        await arrive(sample, {
          learned: brand === "WeTransfer" ? "dropbox" : "dropbox,wetransfer",
          name: brand === "Adobe Acrobat" ? alex + " via Adobe Acrobat" : brand,
        }),
      )
      .toBe(google || brand === "Dropbox" ? "INBOX" : held);
    expect.soft(await arrive(sample, { dkim: "fail" })).toBe(held);
    expect.soft(await arrive(sample, { dmarc: "none" })).toBe(held);
    expect.soft(await arrive([local, "files.example", brand, subject], { unknown: true })).toBe(spam);
  },
);
it.each([dropbox, transfer])(
  "only a previously chosen service and single address pass on %s at %s",
  async (local, host, brand, subject) => {
    const sample = [local, host, brand, subject];
    const learned = brand.toLowerCase();
    const name = "Alex via " + brand;
    expect.soft(await arrive(sample, { name })).toBe(held);
    expect
      .soft(await arrive(sample, { name, learned, reply: ["Alex <" + alex.toUpperCase() + ">"] }))
      .toBe("INBOX");
    expect
      .soft(await arrive(sample, { name, learned: learned === "dropbox" ? "wetransfer" : "dropbox" }))
      .toBe(held);
    for (const reply of [
      [],
      [sam],
      [alex, sam],
      [alex, alex],
      [alex + ", " + sam],
      [[local, host].join("@")],
    ]) {
      expect.soft(await arrive(sample, { name, learned, reply })).toBe(held);
    }
    expect.soft(await arrive(["other", host, brand, subject], { name, learned })).toBe(held);
    expect.soft(await arrive(sample, { learned, trust: false })).not.toBe("INBOX");
  },
);
it("requires Dropbox envelope alignment and never treats a transfer as a file share", async () => {
  expect.soft(await arrive(dropbox, { learned: "dropbox" })).toBe("INBOX");
  expect.soft(await arrive(dropbox, { learned: "dropbox", spf: "notdropbox.com" })).toBe(held);
  expect
    .soft(await arrive([...dropbox.slice(0, 3), "Alex sent a transfer"], { learned: "dropbox" }))
    .toBe(held);
});
it.each([
  ["dropbox-mail.test", "Alex", "Dropbox"],
  ["docusign-secure.test", "Alex", "DocuSign"],
  ["wetransfer.com.bad.test", "Alex", "WeTransfer"],
  ["sharepoint-experts.example", "SharePoint Experts", "SharePoint"],
  ["box.com.bad.test", "Alex", "Box"],
])("requires failed alignment or a posing name on %s", async (host, person, brand) => {
  const sender = ["notice", host, person];
  expect.soft(await arrive(sender, { unknown: true })).toBe(held);
  expect.soft(await arrive(sender, { unknown: true, dmarc: "fail", dkim: "fail" })).toBe(spam);
  expect.soft(await arrive(sender, { unknown: true, name: brand })).toBe(spam);
});
it("keeps a shop using its own name distinct from a Box impersonator", async () => {
  const shop = ["sales", "box-shop.example", "Box Shop"];
  expect.soft(await arrive(shop, { unknown: true })).toBe(held);
  expect.soft(await arrive(shop, { unknown: true, name: "BOX" })).toBe(held);
  expect.soft(await arrive(shop, { unknown: true, name: "Alex via Box" })).toBe(spam);
  expect.soft(await arrive(["notice", "files.example", "Box"], { unknown: true })).toBe(spam);
});
it("does not file a claim in the subject alone as Spam", async () => {
  expect
    .soft(await arrive(["notice", "bad.test", "Alex", "Adobe Acrobat: Review your file"], { unknown: true }))
    .toBe(held);
  expect.soft(await arrive(["alex", "studio.example", "Alex", "Our Dropbox training"])).toBe("INBOX");
});
it.each(["SharePoint", "DocuSign"])(
  "keeps authenticated direct %s mail on the ordinary path",
  async (brand) => {
    const sample = [
      "alex",
      brand === "SharePoint" ? "studio.example" : "sign.studio.example",
      brand,
      brand + " shared a document",
    ];
    expect.soft(await arrive(sample, { name: "Alex via " + brand })).toBe("INBOX");
    expect.soft(await arrive(sample, { name: "Alex via " + brand, dkim: "fail", dmarc: "fail" })).toBe(held);
    expect.soft(await arrive(sample, { direct: true, unknown: true })).toBe(held);
  },
);
it("recognises relays without a via name while keeping invoices separate", () => {
  for (const [local, host, brand, subject] of cases) {
    expect
      .soft(shares.isRelayShare([local, host].join("@"), brand, subject ?? "Please review this document"))
      .toBe(true);
  }
  expect(shares.isRelayShare(["message", "adobe.com"].join("@"), "Adobe Billing", "Your invoice")).toBe(
    false,
  );
});

it("does not promote a copied brand on an unrelated sender or an ambiguous notification", async () => {
  expect.soft(await arrive(["alex", "files.example", "DocuSign"], { unknown: true })).toBe(spam);
  expect.soft(await arrive(["alex", "files.example", "SharePoint"], { unknown: true })).toBe(spam);
  expect.soft(await arrive(["alex", "files.example", "Alex via Dropbox"], { unknown: true })).toBe(spam);
  expect
    .soft(
      await arrive(["other", "dropbox.com", "Dropbox", "Alex shared a folder with you"], {
        learned: "dropbox",
      }),
    )
    .toBe(held);
  expect
    .soft(
      await arrive(["no-reply", "dropbox.com", "Dropbox Sign", "Alex shared a folder with you"], {
        learned: "dropbox",
      }),
    )
    .toBe(held);
});

it("does not turn an invoice-shaped share or a second notification mailbox into consent", async () => {
  const sample = ["no-reply", "dropbox.com", "Dropbox", "Your invoice shared with you"];
  expect(await arrive(sample)).toBe(held);
  expect(await arrive(["no-reply", "dropbox.com", "Dropbox", "Your invoice"], { learned: "dropbox" })).toBe(
    "INBOX",
  );
});
it("keeps the actual Google notification senders exact even in a subdomain", async () => {
  expect(await arrive(["drive-shares-noreply", "fake.google.com", "Alex via Google Drive"])).toBe(held);
  expect(
    await arrive(["comments-noreply", "docs.google.com", "Google Docs"], { dkim: "none", dmarc: "pass" }),
  ).toBe(held);
});

it("keeps allowed mail mentioning services in the inbox", async () => {
  const sample = ["alex", "studio.example", "Alex"];
  expect.soft(await arrive([...sample, "Box of samples"])).toBe("INBOX");
  expect.soft(await arrive([...sample, "Dropbox training on Friday"])).toBe("INBOX");
  expect.soft(await arrive([...sample, "Alex sent you a document via WeTransfer"])).toBe("INBOX");
  expect.soft(await arrive([...sample, "Document shared with you on Google Drive"])).toBe("INBOX");
});
it("leaves old correspondence before the screening cutoff in place", async () => {
  expect(await arrive(["notice", "dropbox-mail.test", "Dropbox"], { unknown: true, backlog: true })).toBe(
    "INBOX",
  );
});
it("accepts an organisation signing its own DocuSign sending subdomain", async () => {
  expect(
    await arrive(["alex", "sign.studio.example", "Alex via DocuSign"], { signer: "studio.example" }),
  ).toBe("INBOX");
});
it("screens a transfer on an unfamiliar Dropbox notification mailbox", async () => {
  expect(await arrive(["delivery", "dropbox.com", "Dropbox Transfer", "Files are waiting"])).toBe(held);
});

it.each([
  ["Alex", "I sent it via Dropbox"],
  ["Alex", "Google Drive folder for the trip"],
  ["Alex", "Re: Dropbox shared folder"],
  ["Alex", "Signed contract document from DocuSign"],
  ["Design Weekly", "Adobe shares new Firefly features"],
  ["Vendor Billing", "Your invoice: document to sign via DocuSign"],
  ["Jane Box", "Lunch on Friday?"],
  ["Box Hill School", "Term dates"],
  ["Dropbox Partner Team", "Renewal"],
  ["SharePoint Experts", "Our offer"],
  ["Alex", "SharePoint: Plans shared with you"],
])("does not turn %s discussing %s into the service", async (name, subject) => {
  const sample = ["person", name === "Jane Box" ? "box-family.example" : "studio.example", name, subject];
  const body = "Alex shared a file with you via SharePoint https://team.sharepoint.com/x";
  expect.soft(await arrive(sample, { unknown: true, body })).toBe(held);
  expect.soft(await arrive(sample, { unknown: true, body, relationship: "rule" })).toBe("INBOX");
});
it.each(["contact", "rule", "domain", "written", "own"] as const)(
  "respects a %s relationship even when a display name matches",
  async (relationship) => {
    const from = ["person", "vendor.example", "Dropbox", "Shared folder on Dropbox"];
    expect(await arrive(from, { unknown: true, relationship })).not.toBe(spam);
    expect(await arrive(dropbox, { unknown: true, relationship, dkim: "fail", learned: "dropbox" })).toBe(
      held,
    );
  },
);
it.each(["missing", "untrusted", "partial"] as const)(
  "keeps %s evidence separate from forgery",
  async (evidence) => {
    for (const sample of [
      drive,
      dropbox,
      transfer,
      ["dse", "docusign.net", "Alex via DocuSign"],
      ["notice", "dropbox-mail.test", "Dropbox"],
    ]) {
      expect.soft(await arrive(sample, { evidence, unknown: true, learned: "dropbox" })).toBe(held);
    }
    expect
      .soft(await arrive(["message", "adobe.com", "Adobe", "Your Adobe ID was updated"], { evidence }))
      .toBe("INBOX");
    expect
      .soft(
        await arrive(["alex", "studio.example", "Alex", "Google Drive folder for the trip"], { evidence }),
      )
      .toBe("INBOX");
  },
);
it("requires trusted service evidence for a pair and never learns from another signer", async () => {
  expect.soft(await arrive(dropbox, { learned: "dropbox", trust: false })).toBe(held);
  expect.soft(await arrive(dropbox, { learned: "dropbox", signer: "dropbox.com.evil.example" })).toBe(held);
  expect
    .soft(await arrive(["no-reply", "mail.dropbox.com", "Dropbox", dropbox[3]!], { learned: "dropbox" }))
    .toBe(held);
  expect
    .soft(
      await arrive(["no-reply", "dropbox-mail.test", "Dropbox", dropbox[3]!], {
        learned: "dropbox",
        unknown: true,
      }),
    )
    .toBe(spam);
});
it.each([
  ["message", "adobe.com", "Adobe", "Your Adobe invoice is ready"],
  ["mail", "mail.adobe.com", "Adobe", "New in Acrobat"],
  ["no-reply", "dropbox.com", "Dropbox", "New sign-in to your Dropbox account"],
  ["no-reply", "dropbox.com", "Dropbox", "Your Dropbox is full"],
  ["noreply", "box.com", "Box", "Your Box trial ends soon"],
  ["no-reply", "dropbox.com", "Dropbox", "Your unshared files"],
])(
  "applies an address rule to account mail from %s on %s about %s: %s",
  async (local, host, name, subject) => {
    const sample = [local, host, name, subject];
    expect.soft(await arrive(sample, { body: "Manage your account." })).toBe("INBOX");
    expect.soft(await arrive(sample, { body: "Alex shared a folder with you." })).toBe(held);
  },
);
it("uses the Google parent signature for Docs comments only on the exact mailbox", async () => {
  const docs = ["comments-noreply", "docs.google.com", "Alex (Google Docs)", "Plans"];
  expect.soft(await arrive(docs, { signer: "google.com", unknown: true })).toBe("INBOX");
  expect.soft(await arrive(docs, { signer: "google.com", unknown: true, reply: [sam] })).toBe(held);
  expect.soft(await arrive(docs, { signer: "google.com.evil.example", unknown: true })).toBe(held);
});
it.each(["vendor.example", "docusign.net"])(
  "leaves a custom DocuSign sender signed by %s to the normal sender gate",
  async (signer) => {
    const sample = ["dse", "sign.vendor.example", "Vendor via DocuSign", "Please DocuSign: contract"];
    expect.soft(await arrive(sample, { signer })).toBe("INBOX");
    expect.soft(await arrive(sample, { unknown: true, relationship: "domain", signer })).toBe(held);
    expect.soft(await arrive(sample, { unknown: true, signer })).toBe(held);
  },
);
it("keeps a DocuSign custom domain on the sender path even with the service display name", async () => {
  const sample = ["dse", "sign.vendor.example", "DocuSign", "Please DocuSign: contract"];
  expect(await arrive(sample, { unknown: true, signer: "vendor.example" })).toBe(held);
  expect(await arrive(sample, { unknown: true, signer: "docusign.net" })).toBe(held);
});
it("keeps an organisation signing on its exact DocuSign sending subdomain out of Spam", async () => {
  const sample = ["dse", "sign.vendor.example", "DocuSign", "Please DocuSign: contract"];
  expect(await arrive(sample, { unknown: true })).toBe(held);
  expect(await arrive(["dse", "sign.docusign-secure.test", "DocuSign"], { unknown: true })).toBe(spam);
});
it("distinguishes an imitated Box host from a person's surname", async () => {
  expect(await arrive(["files", "box.com.bad.test", "Alex"], { unknown: true, dmarc: "none" })).toBe(spam);
  expect(await arrive(["jane", "box-family.example", "Jane Box"], { unknown: true })).toBe(held);
});

it("keeps Dropbox activity summaries on the sender path and out of pair learning", async () => {
  const activity = [...dropbox.slice(0, 3), "Your weekly activity: 3 files shared"];
  expect.soft(await arrive(activity)).toBe("INBOX");
  expect.soft(await arrive(activity, { unknown: true, learned: "dropbox" })).toBe(held);
  expect
    .soft(await arrive([...dropbox.slice(0, 3), "Weekly activity"], { body: "Files shared this week" }))
    .toBe("INBOX");
  expect.soft(await arrive(activity, { body: 'Alex shared "Plans" with you.' })).toBe(held);
  expect
    .soft(await arrive(activity, { body: 'Alex shared "Plans" with you.', learned: "dropbox" }))
    .toBe(held);
  expect.soft(await arrive([...dropbox.slice(0, 3), 'Alex shared "Plans" with you'])).toBe(held);
});
it("screens a DocuSign envelope with a custom subject even behind a sender rule", async () => {
  expect(await arrive(["dse", "docusign.net", "DocuSign", "Contract"], { body: "Plans" })).toBe(held);
});
