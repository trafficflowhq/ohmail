import type { AuthMethodResult } from "./sender-headers.js";

interface Relay {
  service: string;
  domains: string[];
  senders: string[];
  policy: "google" | "pair" | "never";
  notificationOnly?: boolean;
  brand?: RegExp;
}

// Only the exact notification senders can nominate a sharer. A name can only restrict access.
export const RELAYS: Relay[] = [
  // Google Drive and Docs notification senders, checked separately against Sent.
  {
    service: "Google Drive",
    domains: ["google.com"],
    senders: ["drive-shares-dm-noreply", "drive-shares-noreply"],
    policy: "google",
    notificationOnly: true,
    brand: /\bgoogle (?:docs|drive)\b/i,
  },
  {
    service: "Google Docs",
    domains: ["docs.google.com"],
    senders: ["comments-noreply"],
    policy: "google",
    notificationOnly: true,
  },
  // help.dropbox.com/account-access/verify-email and Sublime's abuse_dropbox_unsolicited_reply-to.
  {
    service: "Dropbox",
    domains: ["dropbox.com", "dropboxmail.com"],
    senders: ["no-reply"],
    policy: "pair",
    brand: /\bdropbox(?: transfer| sign)?\b/i,
  },
  // No documented sharer field for Transfer, even if the notification uses the same sender.
  {
    service: "Dropbox Transfer",
    domains: ["dropbox.com", "dropboxmail.com"],
    senders: ["transfer"],
    policy: "never",
  },
  // wetransfer.com/help-center/accounts/why-account-needed-to-send and AusCERT's transfer analysis.
  {
    service: "WeTransfer",
    domains: ["wetransfer.com"],
    senders: ["noreply"],
    policy: "pair",
    brand: /\bwetransfer\b/i,
  },
  // IRONSCALES: genuine Adobe infrastructure phishing. The profile name is free text.
  {
    service: "Adobe Acrobat",
    domains: ["adobe.com"],
    senders: ["message", "mail"],
    policy: "never",
    brand: /\badobe(?: acrobat(?: sign)?| document cloud| sign)?\b/i,
  },
  // helpx.adobe.com/sign/help/description-userid-statuses.html includes unverified users.
  {
    service: "Adobe Sign",
    domains: ["adobesign.com", "echosign.com", "echosign.eu"],
    senders: ["adobesign", "echosign"],
    policy: "never",
    brand: /\b(?:adobesign|echosign)\b/i,
  },
  // developers.docusign.com envelopeEmailSettings allows an arbitrary replyEmailAddressOverride.
  {
    service: "DocuSign",
    notificationOnly: true,
    domains: ["docusign.net", "docusign.com"],
    senders: ["dse", "dse_demo", "dse_na", "dse_jpmail"],
    policy: "never",
    brand: /\bdocusign\b/i,
  },
  // Microsoft Support, Changes to the address used to send notification email from SharePoint.
  {
    service: "SharePoint",
    domains: ["sharepointonline.com", "sharepoint.com", "onmicrosoft.com"],
    senders: ["no-reply", "no-reply-sharepointonline"],
    policy: "never",
    brand: /\bsharepoint\b/i,
  },
  {
    service: "OneDrive",
    domains: ["onedrive.com", "onedrive.live.com", "microsoft.com"],
    senders: ["noreply", "no-reply"],
    policy: "never",
    brand: /\bonedrive\b/i,
  },
  // IRONSCALES HelloSign payroll notices and detection.fyi abuse_hellosign_sus_names.
  {
    service: "Dropbox Sign",
    domains: ["hellosign.com"],
    senders: ["noreply"],
    policy: "never",
    brand: /\bhellosign\b/i,
  },
  // support.box.com/hc/en-us/articles/46488395369747. Invite text is supplied by the sender.
  {
    service: "Box",
    domains: ["box.com"],
    senders: ["noreply", "no-reply"],
    policy: "never",
    brand: /\bbox\b/i,
  },
  { service: "Canva", domains: ["canva.com"], senders: [], policy: "never" },
];

function under(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith("." + domain));
}

export const SHARE_RELAYS = [...new Set(RELAYS.flatMap((r) => r.domains))];
// The queue SQL compares these same space-delimited words in the subject and body preview.
export const SHARE_MARKS = [".", ",", ":", "!", "?", "(", ")", "[", "]", "\t", "\n", "\r", "\u00a0"];
export const SHARE_PHRASES = [
  "geteilt",
  "freigegeben",
  "freigabe",
  "sent you files",
  "sent you a file",
  "via wetransfer",
  "hat dir dateien",
  "requested your signature",
  "signature requested",
  "please sign",
  "review and sign",
  "review this document",
  "please docusign",
  "zur unterschrift",
  "bitte unterschreiben",
  "invited you to",
  "access request",
  "wants to share",
  "invites you to",
  "view document",
  "open document",
  "dokument öffnen",
];
function words(value: string): string {
  let text = value.toLowerCase();
  for (const mark of SHARE_MARKS) text = text.replaceAll(mark, " ");
  return " " + text + " ";
}
// Dropbox also sends activity counts. The invitation reads “shared <title> with you”.
// Match inside a single field, so the preview cannot complete an unrelated subject.
function dropboxInvitation(text: string): boolean {
  const shared = text.indexOf(" shared ");
  return shared >= 0 && text.includes(" with you ", shared + " shared".length);
}

export const NOTIFICATIONS = RELAYS.flatMap((relay) =>
  relay.domains.flatMap((domain) =>
    relay.senders
      .filter(
        (local) =>
          domain !== "microsoft.com" &&
          (domain !== "onmicrosoft.com" || local === "no-reply-sharepointonline"),
      )
      .map((local) => ({ relay, domain, local })),
  ),
);

export function notification(address: string) {
  const [local, host] = address.split("@");
  return NOTIFICATIONS.find(
    (n) =>
      (local === n.local || (n.local === "dse_na" && local?.startsWith(n.local))) &&
      host &&
      under(host, [n.domain]),
  )?.relay;
}

export function shareRelay(
  fromAddress: string,
  fromName: string | null | undefined,
  subject = "",
  snippet: string | (() => string) = "",
): Relay | undefined {
  const address = fromAddress.trim().toLowerCase().replace(/\.$/, "");
  const host = address.split("@")[1];
  if (!host || !under(host, SHARE_RELAYS)) return;
  const sender = notification(address);
  // A comment or signature request can have just a document title.
  if (sender?.notificationOnly) return sender;
  const name = words(fromName ?? "");
  const title = words(subject);
  const preview = words(typeof snippet === "string" ? snippet : snippet());
  const text = title + preview;
  const via = name.includes(" via ");
  const dropbox = under(host, ["dropbox.com", "dropboxmail.com"]);
  if (dropbox && (name + text).includes(" transfer "))
    return RELAYS.find((r) => r.service === "Dropbox Transfer");
  const shared = dropbox ? dropboxInvitation(title) || dropboxInvitation(preview) : text.includes(" shared ");
  if (
    !via &&
    (!(sender || dropbox) || (!shared && !SHARE_PHRASES.some((phrase) => text.includes(" " + phrase + " "))))
  )
    return;
  if (dropbox && (name + text).includes(" dropbox sign "))
    return RELAYS.find((r) => r.service === "Dropbox Sign");
  return sender ?? RELAYS.find((r) => under(host, r.domains));
}

export function isRelayShare(
  fromAddress: string,
  fromName: string | null | undefined,
  subject = "",
  snippet: string | (() => string) = "",
): boolean {
  return shareRelay(fromAddress, fromName, subject, snippet) !== undefined;
}

export function shareLabel(match: string): string {
  const at = match.indexOf(":");
  const service = RELAYS.find((r) => r.policy === "pair" && r.service.toLowerCase() === match.slice(0, at));
  return service ? match.slice(at + 1) + " (" + service.service + ")" : match;
}

function recipient(sender: string, reply: readonly string[] | undefined): string | undefined {
  if (reply?.length !== 1 || typeof reply[0] !== "string") return;
  const raw = reply[0].trim();
  const match = /^(?:[^<>@,;]*<([^<>]+)>|([^<>]+))$/.exec(raw);
  const address = (match?.[1] ?? match?.[2])?.trim().toLowerCase();
  if (
    !address ||
    !/^[^@\s<>,;:"()\\]+@[a-z\d.-]+\.[a-z]+$/.test(address) ||
    address === sender ||
    notification(address)
  )
    return;
  return address;
}

type Results = readonly AuthMethodResult[];
const domainOf = (v = "") =>
  v
    .slice(v.lastIndexOf("@") + 1)
    .toLowerCase()
    .replace(/\.$/, "");

// Only an exact service name or an explicit attribution claims the identity.
// In particular, a surname such as Box and an article about Dropbox make no claim.
function impostor(host: string, name: string, results: Results): boolean {
  const attribution = name
    .trim()
    .toLowerCase()
    .split(/(?:^|[\s(\[])via\s+/);
  const display = attribution
    .at(-1)!
    .replace(/[)\]]$/, "")
    .trim();
  const dmarc = results.filter((r) => r.method === "dmarc");
  const report = dmarc.length === 1 ? dmarc[0] : undefined;
  const author = report?.props["header.from"];
  const assessed =
    report && ["pass", "fail", "none"].includes(report.result) && (!author || domainOf(author) === host);
  return RELAYS.some((brand) => {
    if (!brand.brand || under(host, brand.domains)) return false;
    const lookalike =
      brand.service === "Box" ? host.startsWith("box.com.") : brand.brand.test(host.replace(/[.-]/g, " "));
    const posed = brand.brand.exec(display)?.[0] === display;
    if (!lookalike && !posed) return false;
    // Custom sending domains and Exchange user mail are judged as ordinary direct mail.
    if (!lookalike && brand.service === "SharePoint" && attribution.length > 1) return false;
    if (!lookalike && brand.service === "DocuSign") {
      const custom =
        report?.result === "pass" &&
        results.some((r) => {
          const signer = domainOf(r.props["header.d"] ?? r.props["header.i"]);
          return (
            r.method === "dkim" &&
            r.result === "pass" &&
            // A delegated sending subdomain may sign for itself or use its parent's signature.
            (under(signer, brand.domains) ||
              (signer.includes(".") && host.endsWith("." + signer)) ||
              (signer === host && host.split(".").length > 2))
          );
        });
      if (attribution.length > 1 || custom) return false;
    }
    if (
      brand.service === "Adobe Acrobat" &&
      under(host, ["adobesign.com", "echosign.com", "echosign.eu", "marketo.com", "magento.com"])
    )
      return false;
    if (brand.service === "Dropbox" && under(host, ["hellosign.com"])) return false;
    // An authenticated domain may contain a brand word. Only a separate claim can contradict it.
    if (assessed && report.result === "pass") {
      // Box is also a common noun. A shop using its own prefix alone makes no explicit attribution.
      if (brand.service === "Box" && attribution.length === 1 && host.startsWith("box-")) return false;
      return posed;
    }
    return (
      assessed ||
      results.some(
        (r) =>
          r.method === "dkim" &&
          r.result === "fail" &&
          under(domainOf(r.props["header.d"] ?? r.props["header.i"]), brand.domains),
      )
    );
  });
}

export function sharePairMatch(service: string, address: string) {
  return service.toLowerCase() + ":" + address.toLowerCase();
}

export function shareVerdict(
  from: string,
  name: string | null | undefined,
  subject: string,
  reply: readonly string[] | undefined,
  results: Results,
  snippet: string | (() => string) = "",
) {
  if (!results.length) return {};
  const address = from.trim().toLowerCase();
  const host = domainOf(address);
  const relay = shareRelay(address, name, subject, snippet);
  if (!relay) return impostor(host, name ?? "", results) ? { forged: true } : {};
  if (relay.policy === "never") return {};
  const dmarc = results.filter((r) => r.method === "dmarc");
  if (dmarc.length !== 1 || dmarc[0]!.result !== "pass") return {};
  const author = dmarc[0]!.props["header.from"];
  if (author && domainOf(author) !== host) return {};
  const signatures = results.filter((r) => r.method === "dkim");
  const signed = signatures.some((r) => {
    const signer = domainOf(r.props["header.d"] ?? r.props["header.i"]);
    return (
      r.result === "pass" && (signer === host || (host === "docs.google.com" && signer === "google.com"))
    );
  });
  if (!relay.senders.some((local) => address === local + "@" + relay.domains[0])) return {};
  const sharer = recipient(address, reply);
  if (!sharer) return {};
  if (relay.policy === "google") return signatures.length && !signed ? {} : { google: sharer };
  if (!signed) return {};
  if (
    relay.service === "Dropbox" &&
    ((!dropboxInvitation(words(subject)) && !/\b(?:geteilt|freigegeben|freigabe)\b/i.test(subject)) ||
      !results.some(
        (r) =>
          r.method === "spf" &&
          r.result === "pass" &&
          under(domainOf(r.props["smtp.mailfrom"]), ["dropbox.com"]),
      ))
  )
    return {};
  return {
    pair: { service: relay.service, address: sharer, match: sharePairMatch(relay.service, sharer) },
  };
}

// Only document hosts on platforms that also serve unrelated mail and websites.
export const SHARE_HOSTS = [
  "acrobat.adobe.com",
  "documentcloud.adobe.com",
  "adobesign.com",
  "echosign.com",
  "drive.google.com",
  "docs.google.com",
  "dropbox.com",
  "dropboxusercontent.com",
  "hellosign.com",
  "app.box.com",
  "docusign.com",
  "docusign.net",
  "wetransfer.com",
  "we.tl",
  "onedrive.live.com",
  "1drv.ms",
  "sharepoint.com",
  "sharepointonline.com",
];

/** Read a single web link locally. A service name in the path or username is not the host. */
export function mostlyShareLink(text: string): boolean {
  const links = text.match(/https?:\/\/[^\s<>"']+/gi);
  if (links?.length !== 1 || text.replace(links[0]!, "").trim().length >= 200) return false;
  const link = links[0]!;
  let end = link.length;
  while (end > 0 && ").,;!]".includes(link[end - 1]!)) end--;
  try {
    const host = new URL(link.slice(0, end)).hostname.toLowerCase().replace(/\.$/, "");
    return under(host, SHARE_HOSTS);
  } catch {
    return false;
  }
}
