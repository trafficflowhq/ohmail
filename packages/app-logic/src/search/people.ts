/**
 * THE PEOPLE A TEXT MEANS, from the address book: a name or an address that starts with it, nearest first (the name
 * starts with it, a later word of the name does, the address or its domain does), and from three letters on one that
 * holds it anywhere. Nothing typed: everybody, the most mail first. The book is the shell's, which leaves the account's
 * own addresses out.
 */
import { rankOf as activity, senderKey, type AddressBookEntry, type SearchHit } from "@ohmail/client-engine";
import { displayAddress } from "../text/idn.js";

/** A person on the resting screen, with counts from the messages this device holds. */
export interface RestingSearchPerson {
  readonly person: AddressBookEntry;
  readonly from: number;
  readonly to: number;
}

/** A text as NFC, with every whitespace run folded to one space and the final sigma met as plain sigma. */
function foldText(s: string): string {
  return s.toLowerCase().normalize("NFC").replaceAll("ς", "σ").trim().replace(/\s+/g, " ");
}

/**
 * A name on top of that as a keyboard may spell it: ß as ss, a curled apostrophe as the straight one, a dotted capital
 * İ as a plain i. Never an address: two domains differ in just that.
 */
function foldName(s: string): string {
  return foldText(s).replaceAll("ß", "ss").replaceAll("\u2019", "'").replaceAll("i\u0307", "i");
}

/** The text is one whole address of the book: nearer than any name prefix. */
const EXACT_ADDRESS = -1;

function foldQuery(t: string) {
  const domainStart = t.lastIndexOf("@") + 1;
  return {
    readableQuery: t.slice(0, domainStart) + t.slice(domainStart).normalize("NFC"),
    q: foldName(t),
    nameInfix: [...foldText(t).replaceAll("i\u0307", "i")].length >= 3,
    addressInfix: [...t.normalize("NFC")].length >= 3,
  };
}

/** How near a person is to the text: −1 is the exact address, 0 the nearest name, null not meant at all. */
function rankOf(
  p: Pick<AddressBookEntry, "name" | "address">,
  t: string,
  query: ReturnType<typeof foldQuery>,
): number | null {
  const { q, nameInfix, addressInfix, readableQuery } = query;
  const address = p.address.toLowerCase();
  if (address === t) return EXACT_ADDRESS;
  // The book stores the punycode form; the search shows the readable one, so match it as a second spelling.
  const readable = address.includes("xn--") ? displayAddress(p.address).toLowerCase() : null;
  // Letter for letter here: folded, two Greek domains that differ in their last letter alone would be one.
  if (readable === readableQuery) return EXACT_ADDRESS;
  const name = p.name.toLowerCase();
  const typedAddress = t.includes("@") && !/\s/.test(t);
  const folded = typedAddress ? name : foldName(p.name);
  const typedName = typedAddress ? t : q;
  if (name.startsWith(t) || folded.startsWith(typedName)) return 0;
  if (name.split(/\s+/).some((w) => w.startsWith(t)) || folded.includes(" " + typedName)) return 1;
  const domain = address.slice(address.lastIndexOf("@") + 1);
  if (address.startsWith(t) || domain.startsWith(t)) return 2;
  if (
    (nameInfix && (name.includes(t) || folded.includes(typedName))) ||
    (addressInfix && address.includes(t))
  )
    return 3;
  if (readable === null) return null;
  const shown = t.includes("@") ? readable : readable.slice(readable.lastIndexOf("@") + 1);
  if (shown.startsWith(readableQuery)) return 2;
  if (addressInfix && shown.includes(readableQuery)) return 3;
  return null;
}

/** Keep the longest spelling that finds a person. */
function meant(text: string, book: readonly Pick<AddressBookEntry, "name" | "address">[]): string {
  let t = text.trim().toLowerCase();
  while (/[,;.]$/.test(t)) {
    const query = foldQuery(t);
    if (book.some((p) => rankOf(p, t, query) !== null)) break;
    const shorter = t.slice(0, -1).trimEnd();
    if (shorter === "") break;
    t = shorter;
  }
  return t;
}

/**
 * THE ONE PERSON A FINISHED `from:` OR `to:` MEANS, or null where it is not exactly one: a whole address in the book,
 * else the one entry at the nearest rank, and only while no other entry carries that name.
 */
export function onePersonMeant(text: string, book: readonly AddressBookEntry[]): AddressBookEntry | null {
  const t = meant(text, book);
  if (t === "") return null;
  const query = foldQuery(t);
  let best: AddressBookEntry | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  let atBest = 0;
  for (const p of book) {
    const rank = rankOf(p, t, query);
    if (rank === EXACT_ADDRESS) return p;
    if (rank === null || rank > bestRank) continue;
    if (rank < bestRank) {
      best = p;
      bestRank = rank;
      atBest = 1;
    } else atBest++;
  }
  return best !== null && atBest === 1 && !sharesName(best, book) ? best : null;
}

/** Another entry of the book carries this one's name. */
export function sharesName(
  p: { readonly address: string; readonly name: string | null },
  book: readonly AddressBookEntry[],
): boolean {
  const name = (p.name ?? "").toLowerCase();
  if (name === "") return false;
  const folded = foldName(name);
  const address = p.address.toLowerCase();
  for (const other of book) {
    if (foldName(other.name) === folded && other.address.toLowerCase() !== address) return true;
  }
  return false;
}

export function peopleFor<T extends Pick<AddressBookEntry, "name" | "address" | "count" | "lastAt">>(
  text: string,
  book: readonly T[],
  allowTrailingPunctuation = true,
): T[] {
  const t = allowTrailingPunctuation ? meant(text, book) : text.trim().toLowerCase();
  const query = foldQuery(t);
  const now = Date.now();
  const ranked: { p: T; rank: number; activity: number }[] = [];
  for (const p of book) {
    const rank = t === "" ? 0 : rankOf(p, t, query);
    if (rank !== null) ranked.push({ p, rank, activity: activity(p, now) });
  }
  return ranked
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        b.activity - a.activity ||
        b.p.lastAt - a.p.lastAt ||
        a.p.address.localeCompare(b.p.address),
    )
    .map((x) => x.p);
}

/** Rank the existing address book by actual From and To/Cc appearances in the mirror. */
export function restingPeople(
  book: readonly AddressBookEntry[],
  messages: readonly SearchHit["message"][],
): RestingSearchPerson[] {
  const byAddress = new Map(book.map((person) => [senderKey(person.address), { person, from: 0, to: 0 }]));
  for (const message of messages) {
    const sender = byAddress.get(senderKey(message.from?.address ?? ""));
    if (sender) sender.from++;
    const recipients = new Set(
      [...(message.to ?? []), ...(message.cc ?? [])].map((p) => senderKey(p.address)),
    );
    for (const address of recipients) {
      const recipient = byAddress.get(address);
      if (recipient) recipient.to++;
    }
  }
  return [...byAddress.values()]
    .filter((entry) => entry.from + entry.to > 0)
    .sort(
      (a, b) =>
        b.from + b.to - (a.from + a.to) ||
        a.person.name.localeCompare(b.person.name) ||
        a.person.address.localeCompare(b.person.address),
    );
}
