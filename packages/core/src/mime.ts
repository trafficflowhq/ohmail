import { cleanDisplayName } from "./mailbox-address.js";
import type { EmailAddress } from "@ohmail/wire";
import { createHash } from "node:crypto";
import type { AddressObject, Attachment, ParsedMail } from "mailparser";
import { canonicalId } from "./identity.js";
import { htmlWords } from "./html-text.js";
import { prepareHtmlForStorage } from "./html-storage.js";
import { mailDate, isImpossibleDay } from "./mail-date.js";
import { ParseDeadlineExceeded, parseBounded, startParseBudget, type ParseSigns } from "./mime-parse.js";
import type { NormalizedMessage, AttachmentMeta } from "./types.js";
import type { Logger } from "./log.js";
import { CALENDAR_MESSAGE_CONTENT_CLASS, calendarPartRank, icsMethodOfContentType, isCalendarMime } from "./ics.js";
import { INVITATION_PART_MAX_BYTES, INVITATION_PARTS_MAX, readLetterInvitation, type LetterCalendar } from "./invitation-mail.js";

/**
 * What a decoded U+0000 becomes: U+FFFD REPLACEMENT CHARACTER, the code point Unicode
 * reserves for "a character was here and it could not be represented".
 *
 * Not deletion, because a subject of `a<NUL>b` and a subject of `ab` are different messages
 * and the difference is visible in {@link canonicalId}'s body hash. Not rejection of the whole
 * message, because a NUL is not evidence of an attack — mail from a broken client carries them
 * too — and refusing the message means the user never sees mail their mailbox holds.
 */
export const NUL_REPLACEMENT = "�";

const NUL = "\u0000";
const NUL_GLOBAL = /\u0000/g;

/**
 * U+0000 is the one code point Postgres `text` cannot hold; jsonb refuses `\u0000` too. Every
 * string this module returns is attacker-controlled and every one can carry a NUL — verified
 * against mailparser 3.9.14 across subject, display name, bodies, filenames and literal wire
 * bytes. The scrub is applied to ALL of them HERE, at the parse, not at the writes: `canonicalId`
 * hashes `textBody`, and a post-hash scrub means the stored body no longer hashes to the stored
 * dedup key — the same message re-arrives as new on every sync. Only U+0000: unpaired surrogates
 * are replaced by node's own UTF-8 encoder (measured). `includes` before `replace`, so the common
 * path returns the SAME string rather than copying a multi-megabyte body.
 */
function scrubNul(s: string): string {
  return s.includes(NUL) ? s.replace(NUL_GLOBAL, NUL_REPLACEMENT) : s;
}

/**
 * The text ingest stores for a letter whose own text is blank: the words of its STORED html (what
 * {@link prepareHtmlForStorage} kept), else "". The one spelling ingest and the stored-row backfill
 * share; "" for a letter with text of its own, no html, or html that cannot be rendered.
 */
export function textFromHtml(ownText: string, storedHtml: string | null): string {
  if (ownText.trim() !== "" || storedHtml === null) return "";
  try {
    return scrubNul(htmlWords(storedHtml));
  } catch {
    return "";
  }
}

function toAddr(a: { name?: string; address?: string }): EmailAddress {
  return {
    name: cleanDisplayName(scrubNul(a.name ?? "")) || null,
    address: scrubNul((a.address ?? "").toLowerCase()),
  };
}

/**
 * Map one mailparser attachment node to persisted metadata. `partId` is not in the @types but
 * mailparser sets it (the MIME part number IMAP fetch needs); read via a narrow cast and scrubbed
 * like the rest — "provably numeric" is a fact about mailparser's internals, not our contract.
 * NEVER carries `content` forward (§13.2/§14). `contentSha256` is computed here because here is
 * the only place it can be: `a.content` is the decoded bytes, already resident, thrown away two
 * lines below — free at this moment, unobtainable later, one reason the ruling prohibits
 * backfilling fingerprints. `sha256` and not the size: two different PDFs of the same length
 * would be one logical message, the second filed as a duplicate and never shown.
 */
function toAttachmentMeta(a: Attachment): AttachmentMeta {
  const contentLen = Buffer.isBuffer(a.content) ? a.content.length : undefined;
  const partId = (a as Attachment & { partId?: string | null }).partId ?? null;
  const baseType = scrubNul(a.contentType || "application/octet-stream");
  const ct = a.headers?.get("content-type") as { params?: Record<string, unknown> } | undefined;
  return {
    filename: scrubNul(a.filename?.trim() ?? "") || null,
    contentType: withCalendarMethod(baseType, ct?.params?.method),
    sizeBytes: contentLen ?? a.size ?? 0,
    partId: partId === null ? null : scrubNul(partId),
    contentId: a.contentId
      ? scrubNul(a.contentId.replace(/[<>]/g, "").trim())
      : a.cid
        ? scrubNul(a.cid)
        : null,
    inline: a.related === true,
    // NULL when mailparser produced no Buffer — a part it could not decode. Never `sha256("")`:
    // "we do not know these bytes" and "these bytes are empty" are different claims, and the
    // fingerprint encoder keeps them apart.
    contentSha256: Buffer.isBuffer(a.content)
      ? createHash("sha256").update(a.content).digest("hex")
      : null,
  };
}

/**
 * What "this message has an attachment" means: a part the user could DOWNLOAD, not "a part
 * exists" — the difference was over 40% of flagged messages: logos, signature images, tracking
 * pixels. `!inline` and not a new predicate: `inline = false` is ALREADY the server's definition
 * of a real file (the `GET /files` and download-all queries select on it). It does NOT mean "no
 * image here": a `cid:` part keeps its reference and row. What sets `inline`: mailparser's
 * `related` — a Content-ID under a `multipart/related` ancestor, NOT the Content-Disposition
 * (Apple Mail ships real PDFs as inline). The `mixed`-nested residual is closed by a second
 * signal: a part the html actually names is promoted; an unreferenced part stays a FILE.
 */
export function isRealFile(a: AttachmentMeta): boolean {
  return !a.inline;
}

/** A quote or a closing bracket written as an entity: what may end an id in a style's `url(…)`. */
const CLOSING_ENTITY = /^&(?:quot|apos|gt|#0*(?:34|39|62)|#x0*(?:22|27|3e));/i;

/** An opening quote written as an entity: what may START a cid token (`&quot;cid:…`), same quote forms. */
const OPENING_ENTITY = /&(?:quot|apos|#0*(?:34|39)|#x0*(?:22|27));$/i;

/**
 * Does this html body reference the part carrying this `Content-ID`, as a `cid:` URL? A literal,
 * case-sensitive scan for `cid:<contentId>` where the id runs to a boundary — end of input or one
 * of whitespace, quote, `>`, `<`, `)` or the entity of a quote or of `>` (`&quot;` in a style). Without the boundary a longer id whose letters merely START
 * with this one (`logo` inside `cid:logo2`) would count as a reference, and a false match
 * reclassifies a REAL file as inline — data loss; a missed match only leaves a logo listed as a
 * file beside a blank box — cosmetic. Case-sensitive because RFC 5322 makes `id-left`
 * case-significant and the two error directions are not symmetric. The id must also START at a
 * token start: only start of input, whitespace, a quote, `>`, `(` or an opening quote entity
 * precedes it, or an unquoted assignment whose attribute name (walked back over spaces, nonempty)
 * is preceded by whitespace or start — a `?ref=` or `&ref=` inside a URL is a tail of that URL,
 * not a reference, so a skipped match advances the scan.
 * No regular expression over the id: ids are
 * attacker-controlled and `contentId` arrives with its angle brackets already stripped.
 */
export function referencesCid(html: string | null, contentId: string | null): boolean {
  if (!html || !contentId) return false;
  const token = `cid:${contentId}`;
  let at = html.indexOf(token);
  while (at !== -1) {
    if (cidTokenStarts(html, at)) {
      const next = html[at + token.length];
      if (
        next === undefined
        || next === " " || next === "\t" || next === "\n" || next === "\r"
        || next === '"' || next === "'" || next === ">" || next === ")"
        || next === "<" || (next === "&" && CLOSING_ENTITY.test(html.slice(at + token.length, at + token.length + 10)))
      ) {
        return true;
      }
    }
    at = html.indexOf(token, at + token.length);
  }
  return false;
}

/** May a `cid:` token start at this position? The one positive rule {@link referencesCid} applies. */
function cidTokenStarts(html: string, at: number): boolean {
  if (at === 0) return true;
  const before = html[at - 1];
  if (before === '"' || before === "'" || before === ">" || before === "(") return true;
  if (/\s/.test(before)) return true;
  if (OPENING_ENTITY.test(html.slice(Math.max(0, at - 10), at))) return true;
  if (before !== "=") return false;
  // An unquoted assignment: walk back over spaces then the name, and require a nonempty name
  // preceded by whitespace or the start, so `?ref=` and `&ref=` inside a URL stay tails.
  let i = at - 1;
  while (i > 0 && /\s/.test(html[i - 1]!)) i--;
  const nameStart = i;
  while (i > 0 && /[A-Za-z0-9_:.-]/.test(html[i - 1])) i--;
  return i !== nameStart && (i === 0 || /\s/.test(html[i - 1]));
}

/** How many of `attachments` the user could download. See {@link isRealFile}. */
export function countRealFiles(attachments: readonly AttachmentMeta[]): number {
  return attachments.reduce((n, a) => (isRealFile(a) ? n + 1 : n), 0);
}

/** The header values at one name, from the lowercased map {@link normalizeMime} builds. */
function headerValues(headers: Readonly<Record<string, string[]>>, name: string): readonly string[] {
  const v = headers[name];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** What a message needs to carry for the two calendar facts below — the stored half, never bytes. */
export interface CalendarHeaderFacts {
  /** `message_bodies.headers`: lowercased header name → the raw value of each header LINE. */
  headers: Readonly<Record<string, string[]>>;
  /** The message's parts, by content type alone. Empty is a real answer, not "unknown". */
  attachments: readonly { contentType: string }[];
}

/**
 * IS THIS A MEETING INVITATION WHOSE EVENT WE CANNOT SHOW?
 *
 * TRUE when the message SAYS it is calendar mail — Microsoft's `Content-Class`, or a top-level
 * `Content-Type` carrying RFC 6047's `method=` — and carries no calendar part for the card to
 * render. The Outlook Web Access shape: the event goes out as a link, so the reader gets OWA's
 * boilerplate AS the message. Both halves come from what ingest already stored, so the answer
 * cannot change under a reader; no link is parsed and nothing is fetched.
 */
export function invitationWithoutEvent(m: CalendarHeaderFacts): boolean {
  const saysCalendar =
    headerValues(m.headers, "content-class")
      .some((v) => v.trim().toLowerCase() === CALENDAR_MESSAGE_CONTENT_CLASS)
    || headerValues(m.headers, "content-type").some((v) => icsMethodOfContentType(v) !== null);
  if (!saysCalendar) return false;
  return !m.attachments.some((a) => isCalendarMime(a.contentType));
}

/**
 * DOES THIS MESSAGE DECLARE ITSELF AN iTIP REPLY — `method=REPLY` on its own top-level
 * `Content-Type` (the single-part RFC 6047 shape), or on a stored calendar part's type, which is
 * where a multipart acknowledgement keeps it ({@link withCalendarMethod}). The other arm is the
 * subject a calendar client writes, which the list composes where it needs it.
 */
export function itipReplyByHeaders(m: CalendarHeaderFacts): boolean {
  return headerValues(m.headers, "content-type").some((v) => icsMethodOfContentType(v) === "REPLY")
    || m.attachments.some((a) => isCalendarMime(a.contentType) && icsMethodOfContentType(a.contentType) === "REPLY");
}

/** The iTIP methods a calendar answers an invitation with, whichever button was pressed. */
const CALENDAR_ANSWERS: ReadonlySet<string> = new Set(["REPLY", "COUNTER", "DECLINECOUNTER"]);

/**
 * IS THIS OWN LETTER AN AUTOMATIC ANSWER: a calendar's answer to an invitation, by its own type or a
 * part's, or a report (`multipart/report`: a read receipt, a delivery report). Nobody wrote it, so it
 * makes nobody known: a No to a stranger's invitation must not let them past the gate for good. An away
 * message says so in its own header lines (`hasMachineSentHeaders`). The SQL half is
 * `automaticAnswerWhere`, and the parity test holds the two together.
 */
export function automaticAnswerByHeaders(m: CalendarHeaderFacts): boolean {
  const answers = (type: string): boolean => CALENDAR_ANSWERS.has(icsMethodOfContentType(type) ?? "");
  return headerValues(m.headers, "content-type").some((v) => answers(v) || /^\s*multipart\/report\s*(;|$)/i.test(v))
    || m.attachments.some((a) => isCalendarMime(a.contentType) && answers(a.contentType));
}

/**
 * A calendar part's stored type keeps its iTIP method as the MIME parameter it arrived as
 * (`text/calendar; method=REPLY`): the .ics bytes are never persisted, so this is the method's only
 * stored home. Calendar parts only, and only a token — spaces or tabs around it allowed, the
 * token itself `/^[A-Z-]{1,16}$/i`, uppercased; every other part keeps its base type.
 * The fingerprint reads the base type (`identity.ts` `baseContentType`).
 */
export function withCalendarMethod(baseType: string, method: unknown): string {
  if (!isCalendarMime(baseType)) return baseType;
  if (typeof method !== "string") return baseType;
  const token = /^[ \t]*([A-Z-]{1,16})[ \t]*$/i.exec(method)?.[1];
  return token ? `${baseType}; method=${token.toUpperCase()}` : baseType;
}

/**
 * ONE PART'S TEXT. UTF-8 first, one UTF-8 mark removed, as the card's `Blob.text()` decodes it. One byte
 * order is derived from the first two bytes, marked or not: a UTF-16 mark (FF FE, FE FF), or an unmarked
 * ASCII opening pair, where the zero high byte beside a nonzero low byte names the order. Then re-decode
 * the Buffer as utf-16le or utf-16be, and take it only when it opens with BEGIN:VCALENDAR; on any
 * failure keep the UTF-8 text, so one bad part never costs the letter. A cut mail may end on a half
 * UTF-16 unit: decode the complete code units only, and then require the text to close with
 * END:VCALENDAR, so a dropped tail cannot invent a complete calendar. The charset label is never consulted.
 */
function calendarPartText(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  const plain = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const little = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[1] === 0 && bytes[0] !== 0);
  const big = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] !== 0);
  if ((!little && !big) || !text.includes(NUL) || /begin:(vcalendar|vevent)/i.test(text)) return plain;
  try {
    const cut = bytes.length % 2 === 1 ? bytes.subarray(0, -1) : bytes;
    const decoded = new TextDecoder(little ? "utf-16le" : "utf-16be", { fatal: true }).decode(cut);
    if (!/^BEGIN:VCALENDAR/i.test(decoded.trimStart())) return plain;
    if (cut !== bytes && !decoded.trimEnd().toLowerCase().endsWith("end:vcalendar")) return plain;
    return decoded.charCodeAt(0) === 0xfeff ? decoded.slice(1) : decoded;
  } catch {
    return plain;
  }
}

/**
 * WHAT THE LETTER'S CALENDAR PARTS SAY, read here because here their decoded bytes are in hand and
 * nowhere later (the bytes are never stored). The parts the card reads, chosen BEFORE any is
 * decoded: calendar parts by their stored type, none over the byte bound, the first few in rank
 * order; each decoded as UTF-8 whatever charset it declares, as the card's `Blob.text()` decodes it.
 * Never throws: whatever a part does to the reader, the letter is stored as it would be without it.
 */
function letterCalendarOf(raw: readonly Attachment[], metas: readonly AttachmentMeta[]): LetterCalendar | undefined {
  try {
    const chosen: Array<{ i: number; contentType: string; bytes: Buffer }> = [];
    raw.forEach((a, i) => {
      const contentType = metas[i]?.contentType;
      if (contentType === undefined || !isCalendarMime(contentType) || !Buffer.isBuffer(a.content)) return;
      if (a.content.length === 0 || a.content.length > INVITATION_PART_MAX_BYTES) return;
      chosen.push({ i, contentType, bytes: a.content });
    });
    const parts = chosen
      .sort((a, b) => calendarPartRank(a.contentType) - calendarPartRank(b.contentType))
      .slice(0, INVITATION_PARTS_MAX)
      .map((c) => {
        const text = calendarPartText(c.bytes);
        return { id: String(c.i), contentType: c.contentType, text };
      });
    const invitation = parts.length === 0 ? undefined : readLetterInvitation(parts);
    return invitation === undefined ? undefined : { invitation };
  } catch {
    return undefined;
  }
}

function addrList(field: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!field) return [];
  const objs = Array.isArray(field) ? field : [field];
  return objs.flatMap((o) => o.value).map(toAddr);
}

/**
 * The hard per-message byte ceiling, and why it is 64 MiB. Measured: raw 85.3 MB → +298.7 MB of
 * external Buffer memory, ≈3.5x the raw bytes — and the crash-loop that forced this happened just
 * under the worker container's limit. 64 MiB: 2x `DEFAULT_SYNC_BATCH_MAX_BYTES`, so it fires only
 * on a message the batch budget already treats as exceptional; above what mainstream providers
 * accept inbound; parse peak at the ceiling is under a quarter of the container limit. Defence in
 * depth — the raw bytes are already resident when this runs; the pre-fetch RFC822.SIZE ceiling is
 * the primary fix. Part-count and depth guards are absent: measured non-amplifiers, and an
 * unmeasured heuristic's false positive wedges a real mailbox.
 */
export const MAX_RAW_MESSAGE_BYTES = 64 * 1024 * 1024;

/**
 * The ceiling on the html mailparser will convert to text, in UTF-16 code units. The CPU bound,
 * which the size ceiling cannot see: `htmlToText` is superlinear in nesting depth — measured, a
 * 4.4 MB `<div>` nest cost 98 seconds of the SHARED worker; at 1 MiB the same class is refused in
 * milliseconds. mailparser EMITS an error at the limit and drops the html, so the option alone
 * turns a slow message into a lost one — {@link normalizeMime} treats the rejection as a retry
 * signal and re-parses once with `skipHtmlToText: true`, keeping the html and giving up only the
 * derived text. 1 MiB sits above every html this system has measured. Deep nesting just under the
 * limit cost 2 to 21 s in html-to-text's parser stack; `patches/htmlparser2@10.1.0.patch` makes it
 * 0.07 to 0.2 s.
 */
export const MAX_HTML_TO_TEXT_CHARS = 1024 * 1024;

/** A message whose raw source exceeds {@link MAX_RAW_MESSAGE_BYTES}. Deterministic per message. */
export class MimeTooLargeError extends Error {
  readonly name = "MimeTooLargeError";
  constructor(
    readonly bytes: number,
    readonly limit: number = MAX_RAW_MESSAGE_BYTES,
  ) {
    super(`raw message is ${bytes} bytes, over the ${limit} byte parse ceiling`);
  }
}

/**
 * Anything mailparser refused. Wrapped, because the caller's job is to CLASSIFY the failure.
 * `normalizeMime`'s contract is a usable {@link NormalizedMessage} or one of this module's two
 * typed errors — never a bare `TypeError`/`RangeError`: the worker cannot tell those from a bug
 * in our own code, and `sync.ts` advances the folder cursor only once a whole batch commits, so
 * an unclassifiable throw is not a lost message, it is a permanently stopped mailbox. Both errors
 * are DETERMINISTIC in the raw bytes — the same source fails the same way every time — which is
 * what makes them safe for a quarantine record to treat as permanent, and the property to
 * preserve if this wrapping is ever widened — except `reason: "parse_timeout"`, which is transient.
 */
export class MimeParseError extends Error {
  readonly name = "MimeParseError";
  readonly reason: "refused" | "parse_timeout";
  constructor(cause: unknown) {
    super(`mailparser refused the message: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
    this.reason = cause instanceof ParseDeadlineExceeded ? "parse_timeout" : "refused";
  }
}

/**
 * The two mailparser errors that mean "the html defeated `htmlToText`", not "the message is
 * unparseable". Matched on message text because mailparser constructs bare `Error`s with no code
 * — `lib/mail-parser.js` emits `HTML too long for parsing N bytes` for the configured limit and
 * `Failed to parse HTML` when `htmlToText` itself throws. If a mailparser upgrade renames these,
 * the fallback stops firing and the messages start rejecting. A test pins both strings by
 * driving real input through the real parser, so that shows up as a red test, not as a
 * production wedge.
 */
function isHtmlToTextRefusal(err: unknown): boolean {
  const m = err instanceof Error ? err.message : "";
  return m.startsWith("HTML too long for parsing") || m === "Failed to parse HTML";
}

const PARSE_OPTIONS = {
  keepCidLinks: true,
  maxHtmlLengthToParse: MAX_HTML_TO_TEXT_CHARS,
} as const;

/** How large a letter may be for its empty multipart to earn a second parse. */
const RECOVERY_MAX_RAW_BYTES = 1024 * 1024;

/**
 * How big `raw` is in BYTES — not `raw.length`, which on a string counts UTF-16 code units, a 2x
 * undercount on emoji and astral text. `Buffer.byteLength` on a Buffer is just `.length`, so one
 * call covers both inputs. The type guard is not defensive noise: this is called from a sync loop
 * that hands over whatever an IMAP server returned, and `Buffer.byteLength(undefined)` throws a
 * bare `TypeError` — the one shape {@link MimeParseError} exists to keep out of the worker's lap.
 */
function rawByteLength(raw: Buffer | string): number {
  if (Buffer.isBuffer(raw)) return raw.length;
  if (typeof raw === "string") return Buffer.byteLength(raw, "utf8");
  throw new MimeParseError(
    new TypeError(`normalizeMime needs a Buffer or a string, got ${raw === null ? "null" : typeof raw}`),
  );
}

/**
 * `keepCidLinks: true` is the fix for the storage outage. Do not remove it. With the option
 * absent, `simpleParser` rewrites every `cid:` reference into a `data:` URI holding the whole
 * attachment base64-expanded, pasted into `message_bodies.html` — a half-gigabyte database from
 * one mailbox. A store-no-bytes violation before a sizing problem: inlining stored the very bytes
 * the on-demand design refuses to store. `parseBounded` takes the option as a literal `true` and
 * carries no rewrite: the html keeps its `cid:` references, `contentId`/`inline` populated. A
 * sender's own `data:` URI is {@link prepareHtmlForStorage}'s job. `raw` is attacker-controlled;
 * this settles, within one budget (30 s without progress, 10 min in all), on a usable message or one
 * of the two typed errors.
 */
export async function normalizeMime(raw: Buffer | string, opts: { log?: Logger } = {}): Promise<NormalizedMessage> {
  const bytes = rawByteLength(raw);
  if (bytes > MAX_RAW_MESSAGE_BYTES) throw new MimeTooLargeError(bytes);
  // Told to the first parse: past the limit no loose bytes are kept, so a second cannot come.
  const withinRecoverySize = bytes <= RECOVERY_MAX_RAW_BYTES;

  // ── ONE RETRY, ONLY FOR THE HTML-TO-TEXT REFUSAL ──────────────────────────────────────────
  //
  // `maxHtmlLengthToParse` and a `htmlToText` crash are both reported by mailparser as an
  // emitted error, which the parse turns into a rejection that DISCARDS the whole parse —
  // including the html it had already decoded. Left alone, bounding the CPU would therefore
  // convert a slow message into an unreadable one, so the refusal is caught and the message is
  // re-parsed with the conversion switched off (measured 4 ms; the expensive work is what the
  // limit just refused to do). The user gets the html; only the derived text is given up.
  let letter: NormalizedMessage;
  const startedAt = Date.now();
  const budget = startParseBudget();
  try {
    let parsed: ParsedMail & { signs: ParseSigns };
    let htmlToTextRefused = false;
    try {
      try {
        parsed = await parseBounded(raw, { ...PARSE_OPTIONS, withinRecoverySize }, budget);
      } catch (err) {
        if (!isHtmlToTextRefusal(err)) throw new MimeParseError(err);
        htmlToTextRefused = true;
        try {
          parsed = await parseBounded(raw, { ...PARSE_OPTIONS, skipHtmlToText: true, withinRecoverySize }, budget);
        } catch (err2) {
          throw new MimeParseError(err2);
        }
      }
      letter = letterOf(parsed, htmlToTextRefused);
      let { damaged } = parsed.signs;
      // One more parse, for the empty multipart alone: its header names no delimiter, or one that
      // never comes, and the letter's own words stand where no part opened. A refusal, a timeout,
      // an empty or inconclusive candidate leave the first reading and its proof standing.
      if (parsed.signs.recoverable && !htmlToTextRefused && withinRecoverySize) {
        try {
          const again = await parseBounded(raw, { ...PARSE_OPTIONS, structuralRecovery: true }, budget);
          damaged ||= again.signs.damaged;
          letter = recoveredBody(letter, letterOf(again, htmlToTextRefused));
        } catch {
          // The first reading stands: the second one is never demanded of a letter.
        }
      } else if (parsed.signs.suspects.length > 0 && !htmlToTextRefused && bytes <= RECOVERY_MAX_RAW_BYTES) {
        // One more parse, for the text leaves whose own bytes asked for it: the first reading showed
        // holes where the part's bytes may hold words. A refusal, a timeout, a letter past the bound
        // or a reading that verifies nothing leaves the first reading, its gaps and its proof standing.
        try {
          const again = await parseBounded(raw, { ...PARSE_OPTIONS, charsetRecovery: parsed.signs.suspects }, budget);
          damaged ||= again.signs.damaged || again.signs.unreadable;
          if (again.signs.improved) letter = readBackBody(letter, letterOf(again, htmlToTextRefused));
        } catch {
          // The fallback is the first reading: a second one is never demanded of a letter, and a
          // failed guess clears no damage the first reading proved.
        }
      }
      if (damaged) letter.headers[DAMAGED] = ["1"];
    } finally {
      budget.clear();
    }
  } finally {
    // Every parse's wall time, refusals included, so a slow shape is measured where it runs. An
    // ordinary parse is debug, which the default level drops: one line per message said nothing.
    const ms = Date.now() - startedAt;
    opts.log?.[ms > 2000 ? "warn" : "debug"]("mime_parse_ms", { ms, bytes });
  }
  return letter;
}

/**
 * The one key of the stored header map that is no header: the letter arrived damaged, or some of
 * its text cannot be read. A header name ends at its first colon, so no sender can write this key.
 */
export const DAMAGED = ":damaged";

/** {@link DAMAGED}, read from a stored header map. An inherited or absent one is not the fact. */
export function arrivedDamaged(headers: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return headers != null && Object.hasOwn(headers, DAMAGED);
}

/**
 * The letter with the recovered body, known by its first reading: a row stored before the second
 * parse existed carries that identity. Only the body changes — no address, name, subject, file,
 * inline flag or canonical ID comes from the candidate — and only where the first reading held
 * no body at all and the candidate holds readable words.
 */
function recoveredBody(first: NormalizedMessage, again: NormalizedMessage): NormalizedMessage {
  if (first.textBody.trim() !== "" || first.htmlBody !== null) return first;
  if (again.textBody.trim() === "" && (again.htmlBody ?? "").trim() === "") return first;
  if (again.attachments.length > 0 || again.calendar !== undefined) return first;
  const letter: NormalizedMessage = { ...first, textBody: again.textBody, htmlBody: again.htmlBody };
  if (again.ownText !== undefined) letter.ownText = again.ownText;
  else delete letter.ownText;
  return { ...letter, firstReading: first };
}

/**
 * The letter with its text read once more by its bytes: only the body fields change — no address,
 * name, subject, file, inline flag or canonical ID comes from the second reading — and only where
 * the second reading verified an improvement. Where it verified none, the caller keeps the first
 * letter untouched: the body fields above are the whole of what a second reading may commit.
 */
function readBackBody(first: NormalizedMessage, again: NormalizedMessage): NormalizedMessage {
  const letter: NormalizedMessage = { ...first, textBody: again.textBody, htmlBody: again.htmlBody };
  if (again.ownText !== undefined) letter.ownText = again.ownText;
  else delete letter.ownText;
  return { ...letter, firstReading: first };
}

/** One finished parse as the letter the rest of ohmail knows. */
function letterOf(parsed: ParsedMail, htmlToTextRefused: boolean): NormalizedMessage {
  // A lowercased header-name → raw-values map from the raw header lines (parsed.headers folds
  // `List-*` into a structured object, dropping the literal key). `Object.create(null)` is a
  // SECURITY FIX: `__proto__` is a valid extension header name, mailparser preserves it, and on a
  // plain `{}` the lookup finds the inherited prototype, `??=` installs nothing, `.push` throws —
  // and `sync.ts` has no per-message catch, so a five-byte header stops ALL later mail for that
  // mailbox. `Object.hasOwn` belt-and-braces was written, mutation-tested and REMOVED: on a plain
  // `{}` it degrades to silent prototype pollution — the SETTER fires, the header vanishes from
  // what is persisted, attacker values answer unrelated lookups. The null prototype stands alone;
  // a test pins the prototype itself. Scope: it holds for the map this function BUILDS — it does
  // not survive a database round trip; that residue is tracked separately.
  const headers: Record<string, string[]> = Object.create(null);
  for (const { key, line } of parsed.headerLines) {
    // Both halves are scrubbed: a literal 0x00 on the wire survives into `headerLines[].line`
    // (measured), and this map becomes `message_bodies.headers` — jsonb, which refuses U+0000
    // in a KEY as firmly as in a value.
    const name = scrubNul(key.toLowerCase());
    const colon = line.indexOf(":");
    const value = scrubNul(colon >= 0 ? line.slice(colon + 1).trim() : line.trim());
    (headers[name] ??= []).push(value);
  }

  // The parse's own text, scrubbed once here ({@link scrubNul}); the identity reads it, never the words.
  const text = scrubNul(parsed.text ?? "");
  const html = typeof parsed.html === "string" ? scrubNul(parsed.html) : null;
  // No text part: the stored html's words, so a later backfill from that html gets the same text.
  let words = "";
  if (text.trim() === "" && html !== null) {
    try {
      words = textFromHtml(text, prepareHtmlForStorage(html) ?? "");
    } catch {
      // Derived text only: a letter whose html cannot be rendered keeps the parse's own (empty) text.
      words = "";
    }
  }
  const fromObj = parsed.from?.value?.[0];
  const attachments = (parsed.attachments ?? []).map(toAttachmentMeta);
  const calendar = letterCalendarOf(parsed.attachments ?? [], attachments);

  // A part the html paints is inline, wherever it sits in the MIME tree. mailparser's `related`
  // only marks a cid part under `multipart/related`; a signature logo nested under
  // `multipart/mixed` arrived `inline: false` and was listed as a downloadable file beside a body
  // that draws the same picture. The body's own `cid:` reference is the second signal ({@link
  // referencesCid}), and it runs HERE because this is the one moment both sides are in hand: the
  // decoded, scrubbed html — the exact string the renderer resolves against — and the parts.
  // Promotion only: a `related` part never loses its flag for going unreferenced, because
  // `related` is already the tree saying "embedded", and demoting on a failed text scan would
  // move real newsletters' logos into the Files list on a formatting quirk.
  for (const a of attachments) {
    if (!a.inline && referencesCid(html, a.contentId)) a.inline = true;
  }

  // The refused parse has no text, so it hashes the html: "" for all of them would dedup them together.
  const bodyForCanonical = htmlToTextRefused ? (html ?? text) : text;
  // The header read by hand first: the phone's Date refuses common forms, and mailparser then says
  // "now". The last Date line, the one mailparser reads; its own reading is kept when it differs.
  const dateLines = headers["date"];
  const dateLine = dateLines?.[dateLines.length - 1];
  const sent = mailDate(dateLine);
  // A day no calendar has gets no sent date — arrival takes over — but the runtime's own (rolled)
  // reading stays as runtimeDate, so a row stored under that reading still dedups to one.
  const rolled = isImpossibleDay(dateLine);
  const runtimeDate = (sent !== null || rolled) && parsed.date && Number.isFinite(dateLine === undefined ? NaN : new Date(dateLine).getTime())
    && (sent === null || parsed.date.getTime() !== sent.getTime()) ? parsed.date : undefined;
  return {
    canonical: canonicalId(parsed.messageId ? scrubNul(parsed.messageId) : null, bodyForCanonical),
    subject: scrubNul(parsed.subject ?? ""),
    from: fromObj ? toAddr(fromObj) : { name: null, address: "" },
    to: addrList(parsed.to),
    // `Cc:` is parsed for {@link messageFingerprint} and read by nothing else. It is a field the
    // sender chooses, so leaving it out of the logical identity would be the UNSAFE direction: two
    // messages differing only in Cc would be one row and the second would never be shown.
    cc: addrList(parsed.cc),
    date: sent ?? (rolled ? null : parsed.date ?? null),
    ...(runtimeDate ? { runtimeDate } : {}),
    headers,
    ...(words !== "" ? { textBody: words, ownText: text } : { textBody: text }),
    htmlBody: html,
    // NOT `attachments.length > 0` — see {@link isRealFile} for what that over-reports.
    hasAttachments: attachments.some(isRealFile),
    attachments,
    ...(calendar !== undefined ? { calendar } : {}),
  };
}

/**
 * The three address headers as {@link normalizeMime} stored them — the values, not the names.
 * Each is the array `message_bodies.headers` holds under that key: one entry per header LINE, so
 * a message with two `To:` lines has two, and the parse below reproduces both.
 */
export interface StoredAddressHeaders {
  from?: readonly string[] | null | undefined;
  to?: readonly string[] | null | undefined;
  cc?: readonly string[] | null | undefined;
}

/** What {@link parseStoredAddressHeaders} recovers. `from` is null ⇔ no From address was found. */
export interface ParsedAddressHeaders {
  from: EmailAddress | null;
  to: EmailAddress[];
  cc: EmailAddress[];
}

/**
 * Re-reading who a stored message is from and to, from its stored headers — the address columns
 * were added after the rows that need them, and every row still holds the raw header line. The
 * INGEST parse, not a second one: a backfill disagreeing with ingest leaves two populations whose
 * names came from different rules — so this shares every deciding piece (`parseBounded` under the
 * same options, the same `toAddr`/`addrList`), pinned by a round-trip test. `from` is `null`
 * where ingest yields the anonymous sentinel. Values are re-folded before going back in: a stored
 * value can carry a raw newline, and written back verbatim it would start a NEW header —
 * injection into our own re-parse. Decoded, never raw: an encoded-word must not reach the column.
 */
export async function parseStoredAddressHeaders(
  stored: StoredAddressHeaders,
): Promise<ParsedAddressHeaders> {
  const lines: string[] = [];
  const emit = (name: string, values: readonly string[] | null | undefined) => {
    for (const v of values ?? []) {
      if (typeof v !== "string") continue;
      lines.push(`${name}: ${v.replace(UNFOLDED_NEWLINE, "\r\n ")}`);
    }
  };
  emit("From", stored.from);
  emit("To", stored.to);
  emit("Cc", stored.cc);
  // No headers at all still parses — mailparser answers an empty message and every field is
  // absent, which is the honest result for a row whose body row holds no address header.
  if (lines.length === 0) return { from: null, to: [], cc: [] };

  let parsed: ParsedMail;
  const budget = startParseBudget();
  try {
    // A header-only message: the blank line closes the block and there is no body to decode, so
    // none of the html/attachment machinery `normalizeMime` guards against can run at all.
    parsed = await parseBounded(`${lines.join("\r\n")}\r\n\r\n`, PARSE_OPTIONS, budget);
  } catch (err) {
    throw new MimeParseError(err);
  } finally {
    budget.clear();
  }
  const fromObj = parsed.from?.value?.[0];
  return {
    from: fromObj ? toAddr(fromObj) : null,
    to: addrList(parsed.to),
    cc: addrList(parsed.cc),
  };
}

/** A newline that is NOT a fold — see {@link parseStoredAddressHeaders}. */
const UNFOLDED_NEWLINE = /\r?\n(?![ \t])/g;
