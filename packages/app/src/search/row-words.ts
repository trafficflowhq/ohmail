/**
 * WHAT A RESULT SAYS, from its letter and its matches: who, the address under the name, the subject with the word it
 * was found by marked. Pure: the shell's words name, print and place it.
 */
import type { SearchHit } from "@ohmail/client-engine";
import { correspondentName, type SentRowRecipient } from "@ohmail/app-logic/text/format";
import type { RowPerson } from "@ohmail/ui/mail";
import type { SearchWords } from "./beside.js";
import { graphemesOf } from "@ohmail/ui/base";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import {
  addressSearchSpelling,
  searchSpelling,
  splitAddressDomains,
} from "@ohmail/app-logic/search/spelling";

/** The subject cut around the matched word: the first term that stands whole in it wins, else the first one that appears at all. */
export interface MarkedSubject {
  readonly before: string;
  readonly marked: string;
  readonly after: string;
}

/**
 * One walk over the term's occurrences, for terms whose ends are letters or numbers: the first literal position, the
 * first start at a left boundary (no right boundary needed), and the first whole occurrence between non-word ends.
 * Interior punctuation (report.pdf, ab-plan) does not disqualify; the ends are tested separately, anchored.
 * Combining marks count as word letters: the accent after "cafe" belongs to that word, not to the gap after it.
 */
function occurrenceAt(lower: string, term: string): { literal: number; bound: number; whole: number } {
  /* A typed leading slash is its own left boundary, as in compoundHits; otherwise a letter or number must lead and
     end the term for boundary positions to be judged. A term without word ends has a first literal position only. */
  const slash = term.startsWith("/");
  if (!/[\p{L}\p{N}]$/u.test(term) || (!slash && !/^[\p{L}\p{N}]/u.test(term))) {
    return { literal: lower.indexOf(term), bound: -1, whole: -1 };
  }
  let literal = -1;
  let bound = -1;
  let whole = -1;
  for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, i + 1)) {
    if (literal < 0) literal = i;
    const j = i + term.length;
    const left = slash || !/[\p{L}\p{N}\p{M}]$/u.test(lower.slice(Math.max(0, i - 2), i));
    if (left && bound < 0) bound = i;
    if (left && !/^[\p{L}\p{N}\p{M}]/u.test(lower.slice(j, j + 2)) && whole < 0) whole = i;
  }
  return { literal, bound, whole };
}

/** The literal cut: where a term stands in this spelling of the subject, as offsets. Null where none appears. */
function literalCut(
  subject: string,
  matches: Pick<SearchHit, "matches">["matches"],
  addressSubject?: string,
): { start: number; end: number; address: boolean } | null {
  const lower = subject.toLowerCase();
  const addressLower = addressSubject?.toLowerCase();
  let address = false;
  let wholeAt = -1;
  let wholeLength = 0;
  /* Fallback, as before: the first term that appears in the subject at all — and where that same term also stands at
     a left boundary, its boundary start is the mark, not the run inside a longer word. */
  let firstAt = -1;
  let firstBound = -1;
  let firstLength = 0;
  for (const { term } of matches) {
    if (term === "") continue;
    const lowered = term.toLowerCase();
    const isAddress = addressLower !== undefined && term.includes("@");
    const occ = occurrenceAt(isAddress ? addressLower : lower, lowered);
    if (occ.whole >= 0) {
      address = isAddress;
      wholeAt = occ.whole;
      wholeLength = lowered.length;
      break;
    }
    if (firstAt < 0 && occ.literal >= 0) {
      address = isAddress;
      firstAt = occ.literal;
      firstBound = occ.bound;
      firstLength = lowered.length;
    }
  }
  let at = -1;
  let termLength = 0;
  if (wholeAt >= 0) {
    at = wholeAt;
    termLength = wholeLength;
  } else if (firstAt >= 0) {
    at = firstBound >= 0 ? firstBound : firstAt;
    termLength = firstLength;
  }
  if (at < 0) return null;
  const limit = at + termLength;
  let start = at;
  let end = limit;
  /* Lowering can add code units (İ becomes i with a dot), so the lowered positions drift past the original;
     walk the code points once to map the lowered span back onto the subject. */
  const originalSubject = address ? addressSubject! : subject;
  const loweredSubject = address ? addressLower! : lower;
  if (loweredSubject.length !== originalSubject.length) {
    let original = 0;
    let folded = 0;
    for (const ch of originalSubject) {
      const next = folded + ch.toLowerCase().length;
      if (folded <= at && at < next) start = original;
      original += ch.length;
      if (next >= limit) {
        end = original;
        break;
      }
      folded = next;
    }
  }
  /* The accents that follow belong to the word: take the marks right behind the span into the mark. */
  end += /^\p{M}+/u.exec(originalSubject.slice(end))?.[0].length ?? 0;
  return { start, end, address };
}

/**
 * An offset in the composed spelling back onto the subject's original characters: one pass of graphemes, each
 * carrying its composed length. Where the offset meets a cluster, the whole cluster joins the mark.
 */
function composedToSubject(subject: string, at: number, isEnd: boolean, spell = searchSpelling): number {
  let folded = 0;
  for (const { index, segment } of graphemesOf(subject)) {
    const next = folded + spell(segment).length;
    if (at < next) return isEnd && at > folded ? index + segment.length : index;
    folded = next;
  }
  return subject.length;
}

/** Map a composed address back without composing the text on either side of its domain. */
function addressToSubject(subject: string, at: number, isEnd: boolean): number {
  let original = 0;
  let folded = 0;
  const compose = (text: string) => text.normalize("NFC");
  for (const [i, part] of splitAddressDomains(subject).entries()) {
    const length = i % 2 === 0 ? part.length : compose(part).length;
    if (at < folded + length) {
      const offset = at - folded;
      return original + (length === part.length ? offset : composedToSubject(part, offset, isEnd, compose));
    }
    original += part.length;
    folded += length;
  }
  return subject.length;
}

function sliceMarked(subject: string, start: number, end: number): MarkedSubject {
  return { before: subject.slice(0, start), marked: subject.slice(start, end), after: subject.slice(end) };
}

export function markedSubject(subject: string, hit: Pick<SearchHit, "matches">): MarkedSubject | null {
  if (hit.matches.length === 0) return null;
  /* The engine indexes and ranks in one spelling, so the cut ranks there first; where the spelling
     differed, both edges map back onto the original characters. Only an unaccented term then retries the original. */
  const composed = searchSpelling(subject);
  const addresses = hit.matches.some(({ term }) => term.includes("@"))
    ? addressSearchSpelling(subject)
    : undefined;
  const found = literalCut(composed, hit.matches, addresses);
  if (found === null && composed !== subject) {
    const direct = literalCut(subject, hit.matches);
    if (direct !== null) return sliceMarked(subject, direct.start, direct.end);
  }
  if (found === null) return null;
  if ((found.address ? addresses : composed) === subject) return sliceMarked(subject, found.start, found.end);
  const toSubject = found.address ? addressToSubject : composedToSubject;
  return sliceMarked(subject, toSubject(subject, found.start, false), toSubject(subject, found.end, true));
}

export interface HitWho {
  /** Line one: the sender's whole name, or the address where there is none. */
  readonly who: string;
  /** The address after a name; none where the address already leads. */
  readonly address: string | undefined;
  readonly people: readonly RowPerson[];
}

/** An own-sent letter as the lists read it: the label the row says in place of the sender, and the recipient it is about. */
export interface OwnSent {
  readonly label: string;
  readonly recipient: SentRowRecipient;
}

export function hitWho(
  hit: SearchHit,
  words: Pick<SearchWords, "name" | "address">,
  own: OwnSent | null = null,
): HitWho {
  const m = hit.message;
  /* One's own letter is about whom it went to, as in the lists: the label leads, and the recipient's
     address stands under it where there is one recipient and they are named — readably spelled, and
     only where the name is not that address itself (a nameless recipient is named by their address). */
  if (own !== null) {
    const name = own.recipient.name;
    const readable = displayAddress(own.recipient.address);
    const one =
      own.recipient.extra === 0 && name !== "" && name !== own.recipient.address && name !== readable
        ? readable
        : undefined;
    return {
      who: own.label,
      address: one,
      people: [{ name: own.recipient.name, address: own.recipient.address }],
    };
  }
  const name = correspondentName({ name: words.name(m), address: m.from.address });
  const address = words.address(m);
  const who = name || address;
  return {
    who,
    address: who === address ? undefined : address,
    people: [{ name: who, address: m.from.address }],
  };
}
