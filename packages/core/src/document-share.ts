/** A service authenticates its own mailer, not the person who uploaded each document. */
export const SHARE_RELAYS = [
  "adobe.com", "adobesign.com", "echosign.com", "google.com", "dropbox.com", "dropboxmail.com",
  "docusign.com", "docusign.net", "wetransfer.com", "onedrive.com", "onedrive.live.com",
  "sharepoint.com", "sharepointonline.com", "microsoft.com", "hellosign.com", "box.com", "canva.com",
] as const;

function under(host: string, domains: readonly string[]): boolean {
  return domains.some(domain => host === domain || host.endsWith("." + domain));
}

// Only these Google notifications can nominate a recipient for the separate Sent check.
// A matching subject or display name can hold mail but can never grant admission.
export const GOOGLE_SHARES = [
  ["drive-shares-dm-noreply", "google.com"],
  ["drive-shares-noreply", "google.com"],
  ["comments-noreply", "docs.google.com"],
] as const;

/** Match a notification sender together with a sharing subject, never an invoice by address alone. */
export const SHARE_NOTICES: readonly [string, string, string][] = [
  ["no-reply", "sharepointonline.com", " shared "],
  ["no-reply", "sharepointonline.com", " geteilt"],
  ["noreply", "wetransfer.com", " via wetransfer"],
  ["noreply", "mail.hellosign.com", "requested your signature"],
  ["noreply", "box.com", " shared "],
];

export function isRelayShare(fromAddress: string, fromName: string | null | undefined, subject = ""): boolean {
  const address = fromAddress.trim().toLowerCase().replace(/\.$/, "");
  const at = address.lastIndexOf("@");
  if (at <= 0 || !under(address.slice(at + 1), SHARE_RELAYS)) return false;
  if (GOOGLE_SHARES.some(([local, host]) => address === local + "@" + host)) return true;
  if (fromName && /(?:^|[\s(\[])via\s/i.test(fromName)) return true;
  return SHARE_NOTICES.some(([local, host, phrase]) =>
    address === local + "@" + host && subject.toLowerCase().includes(phrase));
}

/** Only one unambiguous mailbox on a dedicated authenticated notification can be checked. */
export function googleShareRecipient(service: string, reply: readonly string[] | undefined): string | undefined {
  const sender = service.trim().toLowerCase();
  if (reply?.length !== 1 || !GOOGLE_SHARES.some(([local, host]) => sender === local + "@" + host)) return undefined;
  const raw = reply[0]!.trim();
  const match = /^(?:[^<>@,;]*<([^<>]+)>|([^<>]+))$/.exec(raw);
  const address = (match?.[1] ?? match?.[2])?.trim().toLowerCase();
  if (!address || !/^[^@\s<>,;:"()\\]+@[a-z\d.-]+\.[a-z]+$/.test(address) || address === sender) return undefined;
  return address;
}

// Only document hosts on platforms that also serve unrelated mail and websites.
const SHARE_HOSTS = [
  "acrobat.adobe.com", "documentcloud.adobe.com", "adobesign.com", "echosign.com",
  "drive.google.com", "docs.google.com", "dropbox.com", "dropboxusercontent.com",
  "hellosign.com", "app.box.com", "docusign.com", "docusign.net", "wetransfer.com", "we.tl", "onedrive.live.com",
  "1drv.ms", "sharepoint.com", "sharepointonline.com",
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
