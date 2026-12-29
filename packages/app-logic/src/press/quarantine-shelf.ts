/**
 * The Quarantine shelf: with "Use folders" on, the Screener's Junk segment lists the provider's
 * Junk live, and the mirror's Spam pile also holds letters the verdict filed there. The server
 * names which pile letters actually sit in ohmail/Quarantine (`JunkSweepWire.held`); the shelf is
 * the mirror's spam rows cut down to those letters, so a release moves only what is listed.
 */

import type { SpamRow } from "../screener/spam-row.js";
import { displayAddress } from "../text/idn.js";
import { nameSearchKey } from "../text/name-search-key.js";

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

/** The one rule over both parts of spam: address, optional name, and any held subject. */
export function spamTextMatches(
  from: SpamRow["sender"]["from"],
  subjects: readonly { subject: string }[],
  query: string,
): boolean {
  // One spelling on both sides: the search key drops the invisible characters a pasted name or
  // subject can hide between letters, and folds case, ß and the final sigma.
  const trimmed = query.trim();
  if (trimmed.length === 0) return true;
  const q = nameSearchKey(trimmed);
  if (q.length === 0) return false;
  const shown = displayAddress(from.address);
  return (
    nameSearchKey(from.address).includes(q)
    || (shown !== from.address && nameSearchKey(shown).includes(q))
    || (from.name ? nameSearchKey(from.name).includes(q) : false)
    || subjects.some((m) => nameSearchKey(m.subject).includes(q))
  );
}

/** The same rule over a Screener sender of any section: name, address, held subjects. */
export function senderMatches(sender: Pick<SpamRow["sender"], "from" | "held">, query: string): boolean {
  return spamTextMatches(sender.from, sender.held, query);
}
