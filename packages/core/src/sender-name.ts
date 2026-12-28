/**
 * WHOSE NAME THE CONNECT FORM SHOWS BEFORE ANYBODY TYPED ONE: the rule behind what stands in its field. It only ever
 * fills a field a person sees; no server writes a name by it. Pure, and light enough for a page.
 */
import { isSharedProviderDomain } from "./rule-order.js";
import { isRobotAddress } from "./seed-filters.js";

// The four invisible break controls: zero width space, discretionary hyphen, word joiner and the
// byte order mark that stands in for a word joiner. Meaningful joiners stay: they change the letters.
const INVISIBLE_BREAK_CONTROLS = /[\u200b\u00ad\u2060\ufeff]/gu;

/** A display name without the characters that read as nothing on screen. */
export function withoutNameBreaks(value: string): string {
  return value.replace(INVISIBLE_BREAK_CONTROLS, "");
}

/** Generic service words a display name wears; never evidence of a claimed ORGANISATION. */
export const GENERIC_NAME_TOKENS: ReadonlySet<string> = new Set([
  "support", "kundensupport", "kundendienst", "kundenservice", "service", "team", "info",
  "news", "newsletter", "noreply", "no-reply", "mail", "mailer", "admin", "administrator",
  "account", "accounts", "konto", "billing", "invoice", "rechnung", "abrechnung", "buchhaltung",
  "security", "sicherheit", "notification", "notifications", "benachrichtigung", "hilfe", "help",
  "office", "kontakt", "contact", "shop", "store", "sales", "verkauf", "marketing",
]);

/** `Zoë` and `zoe` are one word. */
const fold = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const words = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * DOES THE ADDRESS ITSELF SAY THIS NAME? One of its words, alone or run together with another word or initial of the
 * name: `anna`, `berger.a`, `aberger`, `annab`, `bergeranna`. Digits are nobody's name; `releases` does not say Lea.
 */
export function addressSaysName(local: string, name: string): boolean {
  const named = words(name).filter((word) => word.length > 1);
  const pieces = new Set(named.flatMap((word) => [word, word[0]!]));
  return fold(local).split(/[^\p{L}]+/u).some((part) => named.some((word) => word.length > 2 && (
    part === word
    || (part.startsWith(word) && pieces.has(part.slice(word.length)))
    || (part.endsWith(word) && pieces.has(part.slice(0, -word.length)))
  )));
}

/** At a provider private people use, an address that is neither a role nor a machine's is one person's. */
function privateAddress(address: string, local: string): boolean {
  return isSharedProviderDomain(address.slice(address.lastIndexOf("@") + 1).toLowerCase()) && !isRobotAddress(address)
    && !words(local).some((word) => GENERIC_NAME_TOKENS.has(word));
}

/**
 * Does the account's own name go with `address`? Where the address itself says it, and for an account's first mailbox
 * at a provider private people use. Any other address (a shared `praxis@`, a pseudonym, a further mailbox) gets none:
 * a name left out can be added, one that went out cannot be taken back.
 * `first`: only while the account has no other mailbox.
 */
export function ownNameSuits(address: string, name: string): "always" | "first" | "never" {
  const at = address.lastIndexOf("@");
  if (at < 1) return "never";
  const local = address.slice(0, at);
  if (addressSaysName(local, name)) return "always";
  return privateAddress(address, local) ? "first" : "never";
}
