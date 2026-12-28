import { graphemeSegments } from "../base/graphemes.js";

/**
 * HOW MUCH OF A MESSAGE BODY ONE PAINT LAYS OUT. A 2 MiB plain-text body drawn whole held the
 * window's main thread 0.8-1.0 s on WebKitGTK and built a 60,000-node accessibility tree on
 * Chromium, every time it was shown. A body is drawn a PAGE at a time and each further page is
 * asked for; 65,536 characters is the figure search reads of a body, and lays out in milliseconds.
 */
export const BODY_PAGE_CHARS = 65_536;

/**
 * And at most this many lines: a page of one-word lines is 9,000 lines in 65,536 characters and
 * read a 19,180-node accessibility tree. A letter's 70-character lines meet the character bound first.
 */
export const BODY_PAGE_LINES = 2_048;

/**
 * Where the page that starts at `start` ends: after its `lines`-th line break when that comes first,
 * else at most `size` characters on, at the last paragraph
 * break, else the last line break, else the last whitespace, inside the page's final eighth, and hard at
 * the bound when the text offers none. Always past `start`, so a caller's loop always advances.
 */
export function pageEnd(
  text: string,
  start: number,
  size: number = BODY_PAGE_CHARS,
  lines: number = BODY_PAGE_LINES,
): number {
  // One forward scan, bounded by the text and the character bound: parsePlain renders a bare CR
  // and CRLF as breaks too, so all three count once each. A CRLF whose LF lands past the bound
  // straddles it: end before the CR when there is room to move, else take the pair.
  const limit = start + size;
  const floor = limit - Math.max(1, size >> 3);
  let at = start;
  let count = 0;
  let prevStart = -1;
  let prevEnd = -1;
  // The end of the last pair of breaks seen: a break starting at the previous break's end, with
  // the previous one at least floor deep.
  let pairEnd = -1;
  while (count < lines && at < limit && at < text.length) {
    const ch = text.charCodeAt(at);
    if (ch === 13 && text.charCodeAt(at + 1) === 10 && at + 1 >= limit) {
      if (at > start) return at;
      count += 1;
      at += 2;
    } else if (ch === 13 || ch === 10) {
      const adv = ch === 13 && text.charCodeAt(at + 1) === 10 ? 2 : 1;
      // An empty line: ending the page after the pair keeps a heading on its own line with the
      // text that follows it instead of stranding it on the previous page.
      if (at === prevEnd && prevStart >= floor && prevStart > start) pairEnd = at + adv;
      prevStart = at;
      prevEnd = at + adv;
      count += 1;
      at += adv;
    } else {
      at += 1;
    }
  }
  if (count === lines) return at;
  if (limit >= text.length) return text.length;
  if (pairEnd >= floor && pairEnd > start) return pairEnd;
  // The single line break: the one the forward scan ended at last, whose own break length makes
  // the earlier index — a complete CRLF ends after its LF, and a bare CR counts too.
  const brk = prevEnd > 0 ? prevEnd - 1 : -1;
  if (brk >= floor && brk > start) return prevEnd;
  // The last whitespace, in the same class the plain link scanner excludes: a tab or a
  // nonbreaking space ends the page like a plain space, so the link after it stays whole.
  let space = -1;
  for (let at = limit - 1; at >= floor && at > start && space < 0; at -= 1) {
    if (/\s/.test(text.slice(at, at + 1))) space = at;
  }
  if (space >= floor && space > start) return space + 1;
  // The grapheme-safe hard cut: a page must not end inside a grapheme (an accent, a flag, a
  // skin tone). Where that grapheme begins before the cut, move the bound back to its start.
  // A run of flags is paired from its beginning, so the look back does not start inside one.
  let left = Math.max(start, limit - 64);
  while (left > start && /[\ud83c\udde6-\uddff]/.test(text.charAt(left))) left -= 1;
  const seg = graphemeSegments(text.slice(left, limit + 2))?.containing(limit - left);
  if (seg && seg.index > 0 && left + seg.index < limit) return left + seg.index;
  const before = text.charCodeAt(limit - 1);
  const after = text.charCodeAt(limit);
  // Never end between the halves of an emoji pair: give the high half back so the pair stays whole.
  // A page of size one that begins on the pair instead carries the whole pair, or it could not move.
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
    return limit - 1 > start ? limit - 1 : limit + 1;
  }
  return limit;
}

/** The ends of the first `pages` pages of `text` — the last one is `text.length` once it is all shown. */
export function pageEnds(text: string, pages: number, size: number = BODY_PAGE_CHARS): number[] {
  const ends: number[] = [];
  let at = 0;
  while (ends.length < pages && at < text.length) {
    at = pageEnd(text, at, size);
    ends.push(at);
  }
  return ends;
}
