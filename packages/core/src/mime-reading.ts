/**
 * WHAT THE BYTES OF ONE TEXT PART SAY ABOUT THEIR OWN READING. The parser believes the declared
 * charset (UTF-8 when there is none), so a part whose label lies or is missing shows replacement
 * signs where its bytes hold real words. Those signs are a request to verify the bytes, never
 * proof: a reading replaces what the first reading showed only when the bytes prove it — a round
 * trip that loses nothing, a cut character's whole prefix, a charset the part itself names in its
 * first tag, or lines of plain words whose every byte is the same letter in all the latin tables.
 * Text that fails keeps its gaps, and the letter says so: a gap is seen, a wrong letter is believed. No table of our own: every charset
 * is decoded by the one the parser carries.
 */

/** `bytes` under `charset`, by the parser's own libmime. */
export type Decode = (bytes: Buffer, charset: string) => string;

/** Whether the parser's own decoder knows this label: the one proof that a label is unknown. */
export type Supports = (label: string) => boolean;

export interface Reading {
  text: string;
  /** A verified reading replaced what the first reading showed. */
  improved: boolean;
  /** Characters are missing that no reading brings back. */
  damaged: boolean;
}

/** What one part offered to the second reading: its type, its label, nothing else. */
export interface Part {
  contentType: "text/plain" | "text/html";
  label: string | undefined;
}

const HOLE = "\ufffd";

/** The bytes read as their own UTF-8 lose nothing, replacement signs the sender wrote included: keep the first reading. */
function intact(bytes: Buffer): boolean {
  return Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes);
}

/**
 * Where the last character is cut off: the index its lead byte stands at, or -1. Only a sequence
 * the very end leaves incomplete counts — a sender's whole replacement signs, and an accent that
 * is whole, are never trimmed.
 */
function cutBefore(bytes: Buffer): number {
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1]! & 0xc0) === 0x80) end--;
  if (end === 0) return -1;
  const lead = bytes[end - 1]!;
  const need = lead >= 0xc2 && lead <= 0xdf ? 1 : lead >= 0xe0 && lead <= 0xef ? 2 : lead >= 0xf0 && lead <= 0xf4 ? 3 : -1;
  return need >= 0 && bytes.length - end < need ? end - 1 : -1;
}

/**
 * Where the tag ends: the first `>` outside a value's quotes. Only a quote that stands right after
 * `=` and spaces opens a value, so a `>` inside one is no end. Unbalanced input keeps the old first `>`.
 */
function tagEnd(head: string, from: number, strict = false): number {
  let quote = "";
  for (let i = from; i < head.length; i++) {
    const ch = head[i]!;
    if (quote !== "") {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === ">") return i;
    if (ch === '"' || ch === "'") {
      let back = i - 1;
      while (back >= from && /\s/.test(head[back]!)) back--;
      if (head[back] === "=") quote = ch;
    }
  }
  // A wrapper with an unclosed value is no end at all; the meta keeps the old first `>`.
  if (strict && quote !== "") return -1;
  return head.indexOf(">", from);
}

/**
 * Steps past whitespace and whole `<!-- ... -->` comments, so a build stamp before a tag does not
 * hide it. Stops at the first sign that is neither: an unclosed comment or any other markup.
 */
function skip(head: string, at: number): number {
  let i = at;
  for (;;) {
    while (i < head.length && /\s/.test(head[i]!)) i++;
    const close = head.indexOf("-->", i + 4);
    if (!head.startsWith("<!--", i) || close < 0) return i;
    i = close + 3;
  }
}

/**
 * The charset an html part declares in its opening: after the doctype, the html and the head tag, if
 * the page has them, comes the meta — its own charset, or the one in the content of its
 * Content-Type. Words that only look like it, in another attribute, declare nothing.
 */
function metaCharset(bytes: Buffer): string | undefined {
  const head = bytes.toString("latin1", 0, 1024);
  // A doctype may hold PUBLIC or SYSTEM with one or two quoted identifiers; only its whole form steps past.
  let at = skip(head, 0);
  const doc = /^<!doctype\s+html(?:\s+public\s+(?:"[^"]*"|'[^']*')(?:\s+(?:"[^"]*"|'[^']*'))?|\s+system\s+(?:"[^"]*"|'[^']*'))?\s*>/i.exec(head.slice(at));
  if (doc !== null) at = skip(head, at + doc[0].length);
  // A wrapper may carry attributes; only its own end, never a `>` inside a value, steps past it.
  for (const name of ["html", "head"]) {
    at = skip(head, at);
    const open = new RegExp(`^<${name}(?=[\\s>])`, "i").exec(head.slice(at));
    if (open === null) continue;
    const end = tagEnd(head, at + open[0].length, true);
    if (end < 0) return undefined;
    at = end + 1;
  }
  // Pages open with a viewport or a generator stamp before the declaration: step past those, no further.
  for (;;) {
    at = skip(head, at);
    const meta = /^<meta\s/i.exec(head.slice(at));
    if (meta === null) return undefined;
    const from = at + meta[0].length;
    const end = tagEnd(head, from);
    if (end < 0) return undefined;
    const said = new Map<string, string>();
    for (const match of head.slice(from, end).matchAll(
      /([^\s"'=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g,
    )) {
      const [, name, double, single, bare] = match;
      const key = name!.toLowerCase();
      if (said.has(key)) return undefined;
      // A bare value at the very tag end may carry the closing slash as markup.
      const ends = match.index! + match[0].length === end - from;
      const value = key === "charset" && ends && bare?.endsWith("/")
        ? bare.slice(0, -1)
        : (double ?? single ?? bare ?? "");
      said.set(key, value);
    }
    const own = said.get("charset")?.trim();
    if (own !== undefined) return /^[\w.:-]+$/.test(own) ? own : undefined;
    const equiv = said.get("http-equiv")?.trim().toLowerCase();
    if (equiv === "content-type") {
      const inContent = /;\s*charset\s*=\s*(?:"([\w.:-]+)"|'([\w.:-]+)'|([\w.:-]+))\s*(?:;|$)/i.exec(
        said.get("content") ?? "",
      );
      return inContent === null ? undefined : (inContent[1] ?? inContent[2] ?? inContent[3]);
    }
    // Only non-declaring metadata steps past: a name or property without an equiv, or a compatibility tag with content.
    const named = [said.get("name"), said.get("property")].some((value) => Boolean(value?.trim()));
    const steps =
      (named && equiv === undefined) ||
      (equiv === "x-ua-compatible" && (said.get("content")?.trim() ?? "") !== "");
    if (!steps) return undefined;
    const next = tagEnd(head, from, true);
    if (next < 0) return undefined;
    at = next + 1;
  }
}

/** A line whose own bytes hold replacement signs is a sender's, not ours to decode. */
const hasSenderSigns = (line: Buffer): boolean => line.includes(Buffer.from(HOLE, "utf8"));

/** The three tables a latin letter without a label is written in: western, central european, turkish. */
const LATIN = ["windows-1252", "windows-1250", "windows-1254"] as const;

/** Everyday words without an accent that only the romance languages have; two in one line say which table it is. */
const ROMANCE =
  /\b(?:vous|nous|pour|dans|avec|bonjour|merci|cette|votre|midi|che|sono|della|grazie|questo|gracias|esta|como|uma|isso|obrigado)\b/g;
const isRomance = (line: string): boolean => new Set(line.toLowerCase().match(ROMANCE)).size > 1;
/** Quotation marks, dashes, dots, the euro and a hard blank: a person types them anywhere. */
const TYPED = /[\u00a0\u2013\u2014\u2018-\u201a\u201c-\u201e\u2026\u20ac]/;

/** Whether the sign at `i` stands where people put it. Every other one is half a character of another alphabet. */
function typed(line: string, i: number, quoted: boolean): boolean {
  const sign = line[i]!;
  const before = line[i - 1] ?? "";
  if (TYPED.test(sign)) return true;
  if (sign === "\u00b4") return /\p{L}/u.test(before);
  if (sign === "\u00b0") return /[\d ]/.test(before);
  if (sign === "\u00a7" || sign === "\u00a9") return /[ \d]/.test(line[i + 1] ?? "");
  return quoted && (sign === "\u00ab" || sign === "\u00bb");
}

/** Letters the central european table has others for, and the romance languages need. */
const ROMANCE_LETTERS = /[\u00e0\u00e8\u00ea\u00ec\u00ef\u00f1\u00f2\u00f5\u00e3\u00f9\u00fb\u0153\u00c0\u00c8\u00ca\u00d1\u0152]/;

/**
 * What one broken line is when it is read as western text. `sure`: every byte is the same letter in all
 * three tables, or one the romance languages need in a line that is one, and it is words. `unsure`: some
 * byte is another letter elsewhere. `foreign`: another alphabet read by the wrong table, for an accent
 * stands in a word beside plain letters: a word without one, four accents in a row or a sign between
 * two letters is no western text.
 */
function kindOf(line: string, central: string, turkish: string): "sure" | "unsure" | "foreign" {
  // A gap, or a control nobody types in a letter.
  if (/[\ufffd\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(line)) return "foreign";
  const romance = isRomance(line);
  const alone = romance ? /^[\u00e0\u00e8\u00e9\u00f3\u00c0\u00c8\u00c9]$/ : /^$/;
  for (const word of line.match(/\p{L}+/gu) ?? []) if (!/[a-z]/i.test(word) && !alone.test(word)) return "foreign";
  if (/[\u00c0-\u024f]{4}/.test(line)) return "foreign";
  if (/\p{L}[\u00a1-\u00ac\u00ae-\u00b3\u00b5\u00b6\u00b8-\u00bf\u00d7\u00f7](?=\p{L})/u.test(line)) return "foreign";
  const quoted = line.includes("\u00ab") && line.includes("\u00bb");
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char <= "\x7f") continue;
    if (!/\p{L}/u.test(char) && !typed(line, i, quoted)) return "unsure";
    if ((char !== central[i] || char !== turkish[i]) && !(romance && ROMANCE_LETTERS.test(char))) return "unsure";
  }
  return "sure";
}

/**
 * The second reading of one part's bytes. `recorded` is the text the first reading showed; it is
 * kept whenever nothing here proves the bytes say more, and every kept gap sets `damaged`.
 */
export function readText(
  bytes: Buffer,
  recorded: string,
  part: Part,
  opts: { cut: boolean; decode: Decode; supports: Supports },
): Reading {
  if (intact(bytes)) return { text: recorded, improved: false, damaged: false };
  // The source stopped inside this part's base64 and its last character is cut off: the whole characters stand.
  if (opts.cut) {
    const at = cutBefore(bytes);
    if (at >= 0) return { text: bytes.toString("utf8", 0, at), improved: true, damaged: true };
  }
  // An html part with no MIME label can declare its own charset in its opening tags, for this part alone; not
  // where some of its bytes already read as characters of UTF-8.
  if (part.contentType === "text/html" && part.label === undefined && !/[^\x00-\x7f\ufffd]/.test(recorded)) {
    const meta = metaCharset(bytes);
    if (meta !== undefined && opts.supports(meta)) {
      const text = opts.decode(bytes, meta);
      if (!text.includes(HOLE) && !text.includes("\0")) return { text, improved: true, damaged: false };
    }
  }
  // Line by line, the line endings kept (a list's footer has a charset of its own). One line that is another
  // alphabet speaks for the whole part: its short words would pass one by one and look real.
  const kept = { text: bytes.toString("utf8"), improved: false, damaged: true };
  const [western, central, turkish] = LATIN.map((charset) => opts.decode(bytes, charset)) as [string, string, string];
  // One byte, one character: only then a line stands at the same place in every reading.
  if (![western, central, turkish].every((read) => read.length === bytes.length)) return kept;
  const verify = (endAt: (at: number) => number): Reading => {
    const out: string[] = [];
    let improved = false;
    let damaged = false;
    for (let at = 0; at < bytes.length; ) {
      const end = endAt(at);
      const own = bytes.toString("utf8", at, end);
      // Signs the sender wrote are whole characters: only a sign the reading made is a gap.
      if (!own.includes(HOLE) || intact(bytes.subarray(at, end))) out.push(own);
      else if (/[^\x00-\x7f\ufffd]/.test(own) || hasSenderSigns(bytes.subarray(at, end))) {
        // Characters of UTF-8 beside the gaps: the line is a mixture, not one charset.
        out.push(own);
        damaged = true;
      } else {
        const line = western.slice(at, end);
        const kind = kindOf(line, central.slice(at, end), turkish.slice(at, end));
        if (kind === "foreign") return kept;
        out.push(kind === "sure" ? line : own);
        if (kind === "sure") improved = true;
        else damaged = true;
      }
      at = end;
    }
    return { text: out.join(""), improved, damaged };
  };
  const first = verify((at) => bytes.indexOf(10, at) + 1 || bytes.length);
  if (first.improved || !first.damaged || !/\r(?!\n)/.test(kept.text)) return first;
  // A lone carriage return hid latin words inside one long line beside utf-8 characters; end lines there too.
  const retry = verify((at) => {
    let i = at;
    while (i < bytes.length && bytes[i] !== 13 && bytes[i] !== 10) i++;
    if (i >= bytes.length) return bytes.length;
    return bytes[i] === 13 && bytes[i + 1] === 10 ? i + 2 : i + 1;
  });
  return retry.improved ? retry : first;
}
