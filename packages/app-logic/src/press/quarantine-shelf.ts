/**
 * The Quarantine shelf: with "Use folders" on, the Screener's Junk segment lists the provider's
 * Junk live, and the mirror's Spam pile also holds letters the verdict filed there. The server
 * names which pile letters actually sit in ohmail/Quarantine (`JunkSweepWire.held`); the shelf is
 * the mirror's spam rows cut down to those letters, so a release moves only what is listed.
 */

import type { SpamRow } from "../screener/spam-row.js";

/** Each row restricted to its held letters; rows left empty are dropped. Order and `pinned` kept. */
export function quarantineShelf(spam: readonly SpamRow[], held: ReadonlySet<string>): SpamRow[] {
  const out: SpamRow[] = [];
  for (const row of spam) {
    const kept = row.sender.held.filter((m) => held.has(m.id));
    if (kept.length === 0) continue;
    out.push(kept.length === row.sender.held.length ? row : { ...row, sender: { ...row.sender, held: kept } });
  }
  return out;
}

/** The Junk window's filter rule (`junkRowMatches`) over a shelf row: name, address, held subjects. */
export function shelfRowMatches(row: SpamRow, query: string): boolean {
  return senderMatches(row.sender, query);
}

/** One comparison spelling: one case, one NFC form, the final sigma folded to the plain one, ß to ss. */
function comparable(text: string): string {
  return text.toLowerCase().normalize("NFC").replaceAll("ς", "σ").replaceAll("ß", "ss");
}

/** The one rule over both parts of spam: address, optional name, and any held subject. */
export function spamTextMatches(
  from: SpamRow["sender"]["from"],
  subjects: readonly { subject: string }[],
  query: string,
): boolean {
  // One spelling on both sides: a name can come with its umlaut as two characters, and lower-casing
  // a prefix can end on a final sigma or an eszett where the stored text has a plain one.
  const q = comparable(query.trim());
  if (q.length === 0) return true;
  return (
    comparable(from.address).includes(q)
    || (from.name ? comparable(from.name).includes(q) : false)
    || subjects.some((m) => comparable(m.subject).includes(q))
  );
}

/** The same rule over a Screener sender of any section: name, address, held subjects. */
export function senderMatches(sender: Pick<SpamRow["sender"], "from" | "held">, query: string): boolean {
  return spamTextMatches(sender.from, sender.held, query);
}
