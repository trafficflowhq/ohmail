/**
 * The text a letter is read in, and its tokens. One text for the rules and the model alike: the
 * subject unless it is an earlier letter's, then the letter's own lines up to the first quoted one.
 * Tokens are cut by one loop over character codes; no pattern runs.
 */
import { MAX_FOUND_SUBJECT_CHARS, MAX_FOUND_TOKEN_CHARS } from "../limits.js";
import type { StepsLeft } from "../time/types.js";
import { DEFAULT_FOUND_LIMITS, type FoundLetter, type FoundLimits } from "./types.js";

/** Thrown when a reading's steps are spent; caught only where the reading began. */
export class FoundStepsSpent extends Error {
  constructor() {
    super("found: the reading's steps are spent");
  }
}

/** Takes one step, or ends the reading when none is left or a zone source left its work unpaid. */
export function spend(left: StepsLeft): void {
  left.steps -= 1;
  if (left.steps < 0 || left.unpaid === true) throw new FoundStepsSpent();
}

const REPLY_TOKENS = ["antw", "fwd", "re", "aw", "fw", "wg"];

const isBlank = (c: number): boolean => c === 32 || c === 9;

const replyPrefixOf = (subject: string): number => {
  const head = subject.slice(0, 4).toLowerCase();
  let cut = 0;
  for (const token of REPLY_TOKENS)
    if (head.startsWith(token)) {
      cut = token.length;
      break;
    }
  if (cut === 0) return 0;
  let i = cut;
  if (subject.charCodeAt(i) === 46) i += 1; // one abbreviating dot ("Antw.")
  while (isBlank(subject.charCodeAt(i))) i += 1;
  if (subject.charCodeAt(i) === 91) {
    const open = i;
    i += 1;
    while (isDigit(subject.charCodeAt(i))) i += 1;
    if (i === open + 1 || subject.charCodeAt(i) !== 93) return 0;
    i += 1;
    while (isBlank(subject.charCodeAt(i))) i += 1;
  }
  const c = subject.charCodeAt(i); // 58, or 65306: the fullwidth colon zh clients emit
  return c === 58 || c === 65306 ? i + 1 : 0;
};

/** Is this subject an earlier letter's, as a reply or a forward carries it? */
export const isReplySubject = (subject: string): boolean => replyPrefixOf(subject.trimStart()) > 0;

/** The subject without its reply and forward prefixes, as a title. */
export function subjectTitle(subject: string, maxChars: number): string {
  let rest = subject.slice(0, maxChars + 64).trim();
  // Each turn takes three characters or more off, so the loop ends.
  for (let cut = replyPrefixOf(rest); cut > 0; cut = replyPrefixOf(rest)) rest = rest.slice(cut).trimStart();
  return cutWhole(rest, maxChars).trimEnd();
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

/**
 * At most `maxChars` UTF-16 units of a text that a store can hold: a pair cut by the ceiling loses its
 * first half, and a half that stands alone in the text becomes U+FFFD. A JSON column refuses a lone half.
 */
export function cutWhole(s: string, maxChars: number): string {
  const cut =
    s.length > maxChars ? s.slice(0, isHigh(s.charCodeAt(maxChars - 1)) ? maxChars - 1 : maxChars) : s;
  let out = "";
  let from = 0;
  for (let i = 0; i < cut.length; i += 1) {
    const c = cut.charCodeAt(i);
    if (isHigh(c) && i + 1 < cut.length && isLow(cut.charCodeAt(i + 1))) i += 1;
    else if (isHigh(c) || isLow(c)) {
      out += `${cut.slice(from, i)}\ufffd`;
      from = i + 1;
    }
  }
  return from === 0 ? cut : out + cut.slice(from);
}

const QUOTE_HEAD_STARTS = ["sent:", "gesendet:"];
const FROM_STARTS = ["from:", "von:"];
const HEAD_FIELDS = ["sent:", "date:", "to:", "gesendet:", "datum:", "an:"];

const startsWithAny = (line: string, starts: readonly string[]): boolean => {
  const head = line.trimStart().slice(0, 10).toLowerCase();
  return starts.some((s) => head.startsWith(s));
};

/** Has this text an ASCII letter? */
function hasLetter(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i) | 32;
    if (c >= 97 && c <= 122) return true;
  }
  return false;
}

/** What a line is at the quote boundary: not a head, a header standing on its own, or an author's attribution. */
type QuoteHeadKind = "none" | "standalone" | "attribution";

/**
 * A line that begins a quoted letter: "… wrote:", "Am … schrieb Lea:", "-----Original Message-----",
 * "Von: Lea …". A rule of dashes alone, or "From: 10:00" in an event's own lines, is none.
 */
function quoteHeadKind(line: string, nextLine: string): QuoteHeadKind {
  const lead = line.trimStart();
  if (lead.startsWith("-----")) return hasLetter(lead) ? "standalone" : "none";
  if (startsWithAny(lead, QUOTE_HEAD_STARTS)) return "standalone";
  if (startsWithAny(lead, FROM_STARTS)) {
    const rest = lead.slice(lead.indexOf(":") + 1).trimStart();
    const digit = rest.charCodeAt(0) >= 48 && rest.charCodeAt(0) <= 57;
    if (!digit || startsWithAny(nextLine, HEAD_FIELDS)) return "standalone";
    return "none";
  }
  const tail = lead.trimEnd();
  if (!tail.endsWith(":")) return "none";
  const low = tail.toLowerCase();
  if (/(?:^|\s)wrote\s*[:(]/u.test(low) || low.endsWith("schrieb:")) return "attribution";
  // "Lea wrote from her phone:" heads a quote; "What I wrote down:" is a line of the writer's own.
  if (/\swrote\s/u.test(low) && !/\b(?:i|we|you) wrote\s/u.test(low)) return "attribution";
  // A head wrapped by its mail program: "Am … schrieb Lea Brunner <lea@…>:", "<lea@…>:" on a line of its own.
  if (low.includes(" schrieb ") || low.startsWith("schrieb ")) return "attribution";
  return low.startsWith("<") && low.endsWith(">:") ? "attribution" : "none";
}

/** A kept line that a wrapped quote head began: "On Tue, 10 Nov 2026 at 15:05 Lea …", "Am … um 15:05". */
const beganHead = (line: string): boolean => {
  const lead = line.trimStart();
  return lead.startsWith("On ") || lead.startsWith("Am ");
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/** "19:30": five characters, a colon in the middle, digits either side of it. */
const clockOfDay = (s: string): boolean => {
  if (s.length !== 5 || s.charCodeAt(2) !== 58) return false;
  for (let i = 0; i < 5; i += 1) if (i !== 2 && !isDigit(s.charCodeAt(i))) return false;
  return true;
};

/**
 * A name line a mail program wrapped onto its own: letters (with marks or in any script, as the
 * token's own class says), spaces, hyphens and straight or curly apostrophes between two letters,
 * and a period after a single-letter initial at a word boundary, within the name's own limit.
 */
const nameLine = (s: string): boolean => {
  if (s.length < 1 || s.length > 80) return false;
  const between = (i: number): boolean =>
    i > 0 &&
    classOf(s.charCodeAt(i - 1)) === LETTER &&
    i + 1 < s.length &&
    classOf(s.charCodeAt(i + 1)) === LETTER;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (classOf(c) === LETTER || c === 32) continue;
    if (c === 45 || c === 39 || c === 8217) {
      if (!between(i)) return false;
      continue;
    }
    if (c !== 46) return false;
    // A period stands only after a single-letter initial: a letter whose left is the line's start
    // or a space, and which is itself followed by a space or the end.
    if (i < 1 || classOf(s.charCodeAt(i - 1)) !== LETTER) return false;
    if (i > 1 && s.charCodeAt(i - 2) !== 32) return false;
    if (i + 1 < s.length && s.charCodeAt(i + 1) !== 32) return false;
  }
  return true;
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

/** "14 Nov 2026" or "Nov 14, 2026": a day, a month's name and a year, and nothing a person wrote beside them. */
const writtenDate = (s: string): boolean => {
  if (s.length > 24) return false;
  const [a = "", b = "", year = "", more] = s.trim().split(" ");
  if (more !== undefined || !/^\d{4}$/.test(year)) return false;
  const [day, month] = /^\d/.test(a) ? [a, b] : [b.endsWith(",") ? b.slice(0, -1) : b, a];
  return /^\d{1,2}$/.test(day) && (MONTHS as readonly string[]).includes(month.slice(0, 3).toLowerCase());
};

/** "On Sat, 14 Nov 2026 at 19:30," — the first line of a head that wrapped in three. */
const datedHead = (line: string): boolean => {
  const lead = line.trimStart();
  const rest = lead.startsWith("On ") ? lead.slice(3) : "";
  if (rest.length < 4 || rest[3] !== "," || !(WEEKDAYS as readonly string[]).includes(rest.slice(0, 3)))
    return false;
  const date = rest.slice(4).trimEnd();
  const at = date.lastIndexOf(" at ");
  if (at < 1) return false;
  const clock = date.slice(at + 4);
  return writtenDate(date.slice(0, at)) && clock.endsWith(",") && clockOfDay(clock.slice(0, -1));
};

/** "<lea@example.invalid> wrote:", the head's own last line. */
const headTail = (line: string): boolean => {
  const low = line.trim().toLowerCase();
  return low.startsWith("<") && low.includes("@") && low.endsWith("> wrote:");
};

/**
 * How many kept lines a wrap put before this attribution line, at most two: the dated line and the
 * name, or the one line a head began on. Only neighbouring physical lines count, so a skipped quote
 * line never joins unrelated prose to the head.
 */
function wrappedHeadBefore(kept: readonly string[], line: string, together: number): number {
  if (
    together >= 2 &&
    headTail(line) &&
    nameLine(kept[kept.length - 1]!.trim()) &&
    datedHead(kept[kept.length - 2]!)
  )
    return 2;
  if (together >= 1 && !beganHead(line) && beganHead(kept[kept.length - 1]!)) return 1;
  return 0;
}

/**
 * Every shape of a line break to one, so that a quote stops at the first of them however the letter
 * arrived: CRLF as a unit, a bare CR, U+2028 and U+2029. Only the reading is changed, never the mail.
 */
const oneBreak = (text: string): string =>
  BREAKS.reduce((read, sign) => (read.includes(sign) ? read.split(sign).join("\n") : read), text);
/** CRLF first, so that it is one break. No pattern runs while a letter is read. */
const BREAKS = ["\r\n", "\r", "\u2028", "\u2029"] as const;

/** The one text a letter is read in, rules and model alike. Offsets of a reading index this text. */
export function foundLetterText(letter: FoundLetter, limits: FoundLimits = DEFAULT_FOUND_LIMITS): string {
  const subject = letter.subject.slice(0, MAX_FOUND_SUBJECT_CHARS);
  const kept: string[] = [isReplySubject(subject) ? "" : subject.trim()];
  const body = oneBreak(letter.body.slice(0, limits.maxTextChars));
  const lineAt = (from: number): { line: string; next: number } => {
    const cut = body.indexOf("\n", from);
    const end = cut === -1 ? body.length : cut;
    return { line: body.slice(from, end), next: end + 1 };
  };
  let at: { line: string; next: number } | null = lineAt(0);
  // How many kept body lines stand one after another; a skipped quote line ends the run.
  let together = 0;
  while (at !== null) {
    const after: { line: string; next: number } | null = at.next <= body.length ? lineAt(at.next) : null;
    const kind = quoteHeadKind(at.line, after?.line ?? "");
    if (kind !== "none") {
      // A head that began on this line stands whole; only the wrap before it goes.
      if (kind === "attribution") {
        const wrap = wrappedHeadBefore(kept, at.line, together);
        for (let cut = 0; cut < wrap; cut += 1) kept.pop();
      }
      break;
    }
    if (!at.line.trimStart().startsWith(">")) {
      kept.push(at.line);
      together += 1;
    } else {
      together = 0;
    }
    at = after;
  }
  return kept.join("\n");
}

/* ── tokens ─────────────────────────────────────────────────────────────────────────────────────── */

export type TokenKind = "word" | "num" | "mark" | "break" | "opaque";

export interface Token {
  readonly kind: TokenKind;
  readonly start: number;
  readonly end: number;
  /** Lower case for a word, the digits of a number, the character of a mark; for lookup only. */
  readonly low: string;
  /** A number's value; `NaN` for the rest. */
  readonly value: number;
  /** A word that begins with a capital letter. */
  readonly capital: boolean;
}

const SPACE = 0;
const LETTER = 1;
const DIGIT = 2;
const BREAK = 3;
const MARK = 4;

function classOf(c: number): number {
  if (c >= 48 && c <= 57) return DIGIT;
  if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) return LETTER;
  if (c === 10 || c === 0x2028 || c === 0x2029) return BREAK;
  if (c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0xfeff || c === 0x3000) return SPACE;
  if ((c >= 0x2000 && c <= 0x200d) || c === 0x202f || c === 0x205f) return SPACE;
  if (c < 0xc0 || c === 0xd7 || c === 0xf7) return MARK;
  if (c >= 0x2000 && c <= 0x2bff) return MARK; // punctuation, currency, arrows, symbols
  if (c >= 0xd800 && c <= 0xdfff) return MARK; // a pictograph's halves
  return LETTER; // Latin letters with marks, combining marks, other scripts
}

/** The tokens of a text, each character passed once and paid for. */
export function tokenize(text: string, left: StepsLeft): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const cls = classOf(text.charCodeAt(i));
    const start = i;
    spend(left);
    i += 1;
    if (cls === SPACE) continue;
    if (cls === BREAK || cls === MARK) {
      tokens.push({
        kind: cls === BREAK ? "break" : "mark",
        start,
        end: i,
        low: text[start]!,
        value: NaN,
        capital: false,
      });
      continue;
    }
    while (i < text.length && classOf(text.charCodeAt(i)) === cls) {
      spend(left);
      i += 1;
    }
    if (i - start > MAX_FOUND_TOKEN_CHARS)
      tokens.push({ kind: "opaque", start, end: i, low: "", value: NaN, capital: false });
    else if (cls === DIGIT) {
      const digits = text.slice(start, i);
      tokens.push({ kind: "num", start, end: i, low: digits, value: Number(digits), capital: false });
    } else {
      const first = text[start]!;
      tokens.push({
        kind: "word",
        start,
        end: i,
        low: text.slice(start, i).normalize("NFC").toLowerCase(),
        value: NaN,
        capital: first !== first.toLowerCase(),
      });
    }
  }
  return tokens;
}

/**
 * The tokens a reading walks. Every look at a token is a step, ahead of the walk or behind it, so the
 * count of steps bounds the work a reading does, whatever a form reads.
 */
export interface TokenReader {
  readonly tokens: readonly Token[];
  readonly left: StepsLeft;
}

export const tokenReader = (tokens: readonly Token[], left: StepsLeft): TokenReader => ({ tokens, left });

export function look(r: TokenReader, i: number): Token | undefined {
  spend(r.left);
  return i < 0 || i >= r.tokens.length ? undefined : r.tokens[i];
}

/** Two tokens with nothing between them: "21" and "st" in "21st". */
export const joined = (a: Token | undefined, b: Token | undefined): boolean =>
  a !== undefined && b !== undefined && a.end === b.start;
