import type { EmailAddress } from "@ohmail/wire";

/** Address grouping for Settings and its erase scope. Preserve stored whitespace. */
export function mailboxAddressKey(address: string): string {
  return address.toLowerCase();
}

/** A host in its one stored spelling: lowercased ASCII (an international name as punycode), or "" for none. */
export function needsActionHost(host: string): string {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h === "" || h.length > 253 || /[\s@/:?#[\]\\%]/.test(h)) return "";
  let ascii: string;
  try {
    ascii = new URL(`http://${h}/`).hostname;
  } catch {
    return "";
  }
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(ascii) ? ascii : "";
}

/** `local@host` with the host in its stored spelling, or null when the address has no readable host. */
export function senderAddressOf(address: string): string | null {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf("@");
  if (at <= 0) return null;
  const host = needsActionHost(a.slice(at + 1));
  return host === "" ? null : `${a.slice(0, at)}@${host}`;
}

/**
 * AN EXCLUSION AS A PERSON TYPED IT, normalised: an address (`name@host`) or a host, lowercased, an
 * international name as punycode, a leading `@` or `www.` dropped. `null` for anything that is neither.
 * A host is kept as typed: it covers itself and every host under it.
 */
export function needsActionExclusionOf(typed: string): string | null {
  const v = typed.trim().toLowerCase().replace(/^@/, "");
  if (v.length === 0 || v.length > 254 || /\s/.test(v)) return null;
  const at = v.indexOf("@");
  // An address is kept whole (its local part may well start "www."); only a bare host loses "www.".
  if (at >= 0) return at === 0 || v.indexOf("@", at + 1) >= 0 ? null : senderAddressOf(v);
  const host = needsActionHost(v.replace(/^www\./, ""));
  return host === "" ? null : host;
}

/** Complete wrapper pairs: a name that starts and ends with one pair loses exactly that pair. */
const NAME_WRAPPERS = new Set(["''", '""', "‘’", "“”", "„“", "‚‘", "«»", "»«", "‹›", "›‹"]);

/** Remove one matching wrapper, leaving apostrophes inside a name alone. */
export function cleanDisplayName(raw: string | null | undefined): string {
  const name = raw?.trim() ?? "";
  if (name.length >= 2 && NAME_WRAPPERS.has(name.charAt(0) + name.charAt(name.length - 1))) return name.slice(1, -1).trim();
  return name;
}

export function avatarLetter(name: string | null | undefined, address = ""): string {
  // A letter with the marks that follow it, so a decomposed accented name keeps its accent; NFC joins them back.
  const letter = /[\p{L}\p{N}]\p{M}*/u;
  return (name?.match(letter)?.[0] ?? address.match(letter)?.[0] ?? "").toUpperCase().normalize("NFC");
}

/** Reuse the stored objects unless a name actually needs cleaning. */
export function cleanPerson(person: EmailAddress): EmailAddress {
  const name = cleanDisplayName(person.name) || null;
  return name === person.name ? person : { ...person, name };
}

export function cleanPeople(people: EmailAddress[]): EmailAddress[] {
  let result = people;
  for (let i = 0; i < people.length; i++) {
    const person = people[i]!;
    const clean = cleanPerson(person);
    if (person === clean) continue;
    if (result === people) result = people.slice();
    result[i] = clean;
  }
  return result;
}

/**
 * DID EVERYBODY ONE'S OWN LETTER WENT TO STAND ON THE LETTER IT NAMES AS ANSWERED? A forward leaves with the same
 * reference an answer does, so the reference alone does not say that its people are one conversation: only then may
 * the people of that letter be written to again, or its words be answered. Nobody at all is no conversation.
 */
export function wentToItsPeople(
  sentTo: readonly { address: string }[],
  letter: {
    from: { address: string };
    to: readonly { address: string }[];
    cc?: readonly { address: string }[];
    replyTo?: readonly { address: string }[];
    authors?: readonly { address: string }[];
  },
  own: ReadonlySet<string>,
): boolean {
  const key = (p: { address: string }) => p.address.trim().toLowerCase();
  const on = new Set([letter.from, ...letter.to, ...(letter.cc ?? []), ...(letter.replyTo ?? []), ...(letter.authors ?? [])].map(key));
  const others = sentTo.map(key).filter((a) => a !== "" && !own.has(a));
  return others.length > 0 && others.every((a) => on.has(a));
}
