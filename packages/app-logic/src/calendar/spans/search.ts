/**
 * SEARCH over what the device holds: titles, places, people and notes. Every typed word must be found,
 * as the start of a word, or (four letters or more) one slip away: one letter wrong, added or left out,
 * or two neighbours swapped. Upcoming first, then what has been, the newest first; on a past day the
 * latest meeting comes first. A date query selects everything placed on that day in the reader’s time zone.
 */
import type { ZoneSource } from "@ohmail/cal-core";
import { withoutNameBreaks } from "@trafficflow/core/sender-name";
import { daySpanOf, type DayId, type Placed } from "./days.js";

/**
 * Runs of full-width letters and digits normalised to plain ones (NFKC), then lower case,
 * final sigma ς as σ, accents, soft hyphen and word joiners dropped, ß as ss.
 */
export const fold = (s: string): string =>
  s
    .replace(/[Ａ-Ｚａ-ｚ０-９]+/gu, (run) => run.normalize("NFKC"))
    .toLowerCase()
    .replaceAll("ς", "σ")
    .normalize("NFD")
    .replace(/[\p{M}\u00ad\u2060\ufeff]/gu, "")
    .replace(/ß/g, "ss");

export const wordsOf = (s: string): string[] => splitWords(fold(s));

/** Folded text broken into word units; called only when a match must be decided. */
const splitWords = (folded: string): string[] => folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Words of a stored field. A zero-width space can split one word, so where one stands the text is also
 * read with the invisible breaks removed; both readings join in one flat list, original words first.
 */
const fieldWords = (folded: string): string[] =>
  folded.includes("\u200b")
    ? [...splitWords(folded), ...splitWords(withoutNameBreaks(folded))]
    : splitWords(folded);

/** Text as comparable units: the string itself while all letters are plain, one entry per letter once a supplementary letter joins. */
function units(text: string): string | readonly string[] {
  return /[\u{10000}-\u{10ffff}]/u.test(text) ? Array.from(text) : text;
}

/** Equal from position i and j to the end, remaining lengths compared first. */
function tailEqual(
  a: string | readonly string[],
  b: string | readonly string[],
  i: number,
  j: number,
): boolean {
  if (a.length - i !== b.length - j) return false;
  for (let k = 0; k < a.length - i; k++) if (a[i + k] !== b[j + k]) return false;
  return true;
}

/**
 * One slip over units, decided without a table: equal words are 0; with a length difference of one,
 * dropping the first mismatched unit from the longer leaves equal tails for 1, else 2; with equal
 * lengths, one substitution at the mismatch, or two neighbours swapped. Anything further is 2.
 */
function oneSlip(a: string | readonly string[], b: string | readonly string[]): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return 0;
  if (a.length !== b.length) {
    const [short, long] = a.length < b.length ? [a, b] : [b, a];
    return tailEqual(long, short, i + 1, i) ? 1 : 2;
  }
  if (tailEqual(a, b, i + 1, i + 1)) return 1;
  if (a[i] === b[i + 1] && a[i + 1] === b[i] && tailEqual(a, b, i + 2, i + 2)) return 1;
  return 2;
}

function distance(a: string | readonly string[], b: string | readonly string[], max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (max === 1) return oneSlip(a, b);
  let p2: number[] | null = null;
  let p1 = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(p1[j]! + 1, cur[j - 1]! + 1, p1[j - 1]! + c);
      if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cur[j] = Math.min(cur[j]!, p2[j - 2]! + 1);
    }
    p2 = p1;
    p1 = cur;
  }
  return Math.min(p1[b.length]!, max + 1);
}

/** How many slips lie between two words, a swap of neighbours counted as one; anything over `max` is `max + 1`. */
export function slips(a: string, b: string, max: number): number {
  return distance(units(a), units(b), max);
}

/** A typed word against an event's words: the word it was read as, or null. */
function readAs(w: string, words: readonly string[]): string | null {
  if (words.some((t) => t.startsWith(w))) return w;
  const wu = units(w);
  if (wu.length < 4) return null;
  for (const t of words) {
    const tu = units(t);
    // One insertion, omission, substitution or swap must leave a letter in common in the two
    // opening pairs; four typed letters or more make this safe even for the shortest prefix.
    if (wu[0] !== tu[0] && wu[0] !== tu[1] && wu[1] !== tu[0] && wu[1] !== tu[1]) continue;
    if (distance(wu, tu, 1) <= 1) return t;
    // A typed prefix near the word start: compare the prefix at n, n+1 and n−1 letters.
    for (const n of [wu.length, wu.length + 1, wu.length - 1]) {
      if (n >= tu.length) continue;
      const prefix = tu.slice(0, n);
      if (distance(wu, prefix, 1) <= 1) return typeof prefix === "string" ? prefix : prefix.join("");
    }
  }
  return null;
}

export interface SearchQuery<T extends Placed> {
  readonly query: string;
  readonly date?: DayId;
  readonly includeText?: boolean;
  readonly items: readonly T[];
  readonly keyOf: (item: T) => string;
  /** The words an item can be found by: title, place, people, notes. */
  readonly textOf: (item: T) => readonly (string | null | undefined)[];
  readonly today: DayId;
  readonly zone: string;
  /** The zone rules the view places by: the same for every view. */
  readonly zones: ZoneSource;
}

export interface SearchHit<T> {
  readonly key: string;
  readonly item: T;
  readonly day: DayId;
  readonly startMinute: number | null;
  /** Its end on the reader's clock where it ends on the same day; null otherwise. */
  readonly endMinute: number | null;
}

export interface SearchResult<T> {
  /** Something was typed. */
  readonly any: boolean;
  readonly hits: readonly SearchHit<T>[];
  /** The words as they were read where a slip was forgiven ("tech check" for "tehc check"); empty otherwise. */
  readonly readAs: string;
  /** Matches that cannot be placed: their time zone is not known on this device. */
  readonly unplaced: number;
}

export function searchEvents<T extends Placed>(q: SearchQuery<T>): SearchResult<T> {
  const typed = wordsOf(q.query);
  if (!typed.length) return { any: false, hits: [], readAs: "", unplaced: 0 };
  // The field text recurs across events; fold each once per call, split only when a match is asked for.
  const cache = new Map<string, { folded: string; words?: string[]; matches: (string | null)[] }>();
  const hits: SearchHit<T>[] = [];
  // One whole reading over all placed text hits; any two hits reading the query differently cancel it.
  let read: string | null = null;
  let disagree = false;
  let unplaced = 0;
  for (const item of q.items) {
    const dateSpan = q.date ? daySpanOf(item, q.zone, q.zones) : null;
    if (q.date && !dateSpan) {
      unplaced++;
      continue;
    }
    if (q.date && dateSpan && q.date >= dateSpan.first && q.date <= dateSpan.last) {
      const day = q.date;
      hits.push({
        key: q.keyOf(item),
        item,
        day,
        startMinute:
          day === dateSpan.first
            ? dateSpan.startMinute
            : day === dateSpan.last && !dateSpan.allDay
              ? 0
              : null,
        endMinute: day === dateSpan.last ? dateSpan.endMinute : null,
      });
      continue;
    }
    if (q.date && !q.includeText) continue;
    const fields = q.textOf(item);
    // Every field is folded at once, as before; the split into words waits until a match is asked for.
    for (const field of fields) {
      if (field && !cache.has(field)) cache.set(field, { folded: fold(field), matches: [] });
    }
    const as: string[] = [];
    let all = true;
    for (const w of typed) {
      const i = as.length;
      let r: string | null = null;
      for (const field of fields) {
        if (!field) continue;
        const entry = cache.get(field)!;
        let match = entry.matches[i];
        if (match === undefined)
          match = entry.matches[i] = readAs(w, (entry.words ??= fieldWords(entry.folded)));
        if (match === null) continue;
        if (match === w) {
          r = w;
          break;
        }
        r ??= match;
      }
      if (r === null) {
        all = false;
        break;
      }
      as.push(r);
    }
    if (!all) continue;
    const span = dateSpan ?? daySpanOf(item, q.zone, q.zones);
    if (span === null) {
      unplaced++;
      continue;
    }
    const whole = as.join(" ");
    if (read === null) read = whole;
    else if (read !== whole) disagree = true;
    hits.push({
      key: q.keyOf(item),
      item,
      day: span.first,
      startMinute: span.startMinute,
      endMinute: span.last === span.first ? span.endMinute : null,
    });
  }
  hits.sort((a, b) => {
    if (q.date && (a.day === q.date) !== (b.day === q.date)) return a.day === q.date ? -1 : 1;
    const ua = a.day >= q.today;
    const ub = b.day >= q.today;
    if (ua !== ub) return ua ? -1 : 1;
    if (a.day !== b.day) return (a.day < b.day ? -1 : 1) * (ua ? 1 : -1);
    // On a past day, the latest meeting comes first; a date query keeps the order of the day.
    if (!ua && a.day !== q.date && a.startMinute !== null && b.startMinute !== null) {
      return b.startMinute - a.startMinute;
    }
    return (a.startMinute ?? -1) - (b.startMinute ?? -1);
  });
  const typedText = typed.join(" ");
  return { any: true, hits, readAs: disagree || read === null || read === typedText ? "" : read, unplaced };
}
