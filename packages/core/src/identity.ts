import { createHash } from "node:crypto";
import type { CanonicalId, NormalizedMessage, MimeStructure } from "./types.js";

/**
 * A deferred file is named by the stored message and its BODYSTRUCTURE section. This lets the
 * first download recognize that ingest deliberately left the digest open, even after a move or
 * an identity upgrade. Legacy attachment IDs are random. Both paths store ordinary UUIDs.
 */
export function deferredAttachmentId(messageId: string, section: string): string {
  const hex = createHash("sha256").update(JSON.stringify(["imap-part", messageId, section])).digest("hex");
  // RFC 9562 UUIDv8, with a name derived from SHA-256.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Strip one pair of angle brackets, trim, and KEEP THE CASE. The `.toLowerCase()` that used to be
 * here is gone: RFC 5322 §3.6.4's `id-left` is a case-SENSITIVE atom, so `<AbC@x>` and `<abc@x>`
 * are two different identifiers — folding them destroyed a distinction the sender made, and since
 * the old `dedupKey` was `mid:<value>`, two messages differing only in case collapsed onto ONE
 * row and one was silently never shown. The legacy population was written with the fold applied,
 * which is exactly why {@link legacyDedupKey} re-applies it; everything NEW is keyed by {@link
 * messageFingerprint}, which reads this value as it is.
 */
export function normalizeMessageId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/<([^>]+)>/);
  const id = (m ? m[1] : raw).trim();
  return id.length > 0 ? id : null;
}

/**
 * THE DOMAIN HALF OF A MESSAGE-ID, CASE-FOLDED — the join key for an id THIS install minted.
 *
 * A domain is case-insensitive (DNS), an RFC 5322 `id-left` is not, so the fold is the domain
 * ALONE. Shared by the two halves that must agree — `mintMessageId` writes it, the away ledger's
 * `isOwnAwayReply` reads it. They were two spellings and the mint folded nothing: a mailbox
 * stored `you@Example.COM` minted `<uuid@Example.COM>`, the report quoted it back verbatim, the
 * lookup compared it against a lower-cased column and MISSED — silently, as a stranger's mail.
 */
export function foldMessageIdDomain(id: string): string {
  const at = id.lastIndexOf("@");
  return at < 0 ? id : id.slice(0, at + 1) + id.slice(at + 1).toLowerCase();
}

export function bodyHash(body: string): string {
  const normalized = body.replace(/\r\n/g, "\n").trim();
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

/**
 * The longest message-id this code will look up or store, in bytes. A wedge guard: the btree indexes
 * over message-ids cap a tuple near 2704 bytes and Postgres raises `54000` on the INSERT, so one
 * sender-chosen 3 KB id aborted the persist transaction and the folder's cursor never advanced. 998
 * is RFC 5322's line-length limit, so no legitimately authored `msg-id` exceeds it; an over-long id
 * is DROPPED, not truncated — a truncated id is a DIFFERENT id that could collide.
 */
export const MAX_MESSAGE_ID_BYTES = 998;

/** Under the btree ceiling, so it can be looked up and stored without wedging ingest. */
export function isStorableMessageId(id: string): boolean {
  return Buffer.byteLength(id, "utf8") <= MAX_MESSAGE_ID_BYTES;
}

export function canonicalId(messageIdHeader: string | null | undefined, body: string): CanonicalId {
  return { messageIdHeader: normalizeMessageId(messageIdHeader), bodyHash: bodyHash(body) };
}

/**
 * The dedup key every LEGACY row carries: `mid:<lowercased Message-ID>` or `body:<sha256 of the
 * canonical body>`. It answered two questions and got both wrong: the body-only collision (two
 * Message-ID-less messages with the same body are one row, the second dropped) and the message-id
 * forgery (the Message-ID is sender-chosen). It survives for one purpose: step 2 of the dual-key
 * lookup in `pipeline.ts#planChange` — a row found under this key is NOT accepted on the key's
 * strength; {@link verifiesLegacyIdentity} makes the fallback safe. `.toLowerCase()` is
 * deliberate and must stay: these rows were written folded, and an unfolded key would miss every
 * mixed-case row and re-insert the message as new.
 */
export function legacyDedupKey(c: CanonicalId): string {
  return c.messageIdHeader ? `mid:${c.messageIdHeader.toLowerCase()}` : `body:${c.bodyHash}`;
}

/**
 * The fingerprint format tag, and — per the ruling — **the version column itself**.
 *
 * `dedup_key` changes FORMAT, not role: `UNIQUE (mailbox_id, dedup_key)` keeps working unchanged
 * and no constraint moves. A separate `dedup_key_version` column would be a second thing to keep
 * in step with the prefix that is already there, and `dedup_key NOT LIKE 'fp1:%'` is the whole
 * migration progress query.
 */
export const FINGERPRINT_VERSION = "fp1";
export const FINGERPRINT_V2_VERSION = "fp2";

/**
 * The field labels, as a closed set. Every one is ASCII with no {@link SEP} or {@link END} byte in
 * it, which is half of what makes {@link messageFingerprint}'s encoding injective.
 */
const LABEL = {
  messageId: "mid",
  from: "from",
  to: "to",
  cc: "cc",
  subject: "subj",
  date: "date",
  textHash: "text",
  htmlHash: "html",
  attachmentName: "att.name",
  attachmentType: "att.type",
  attachmentSize: "att.size",
  attachmentHash: "att.sha",
} as const;

/** UNIT SEPARATOR — between a label, its payload length, and the payload. */
const SEP = 0x1f;
/** RECORD SEPARATOR — after every payload. Decoration only: the length prefix delimits. */
const END = 0x1e;
/** A payload that is `null` rather than a string. One byte, so `null` ≠ `""`. */
const ABSENT = 0x00;
/** A payload that is a present string. The utf-8 bytes follow. */
const PRESENT = 0x01;

/**
 * Append one length-prefixed, domain-separated field. Bare concatenation is not an option:
 * `sha256(subject + from)` cannot tell `subject="a", from="b"` from `subject="ab", from=""` — and
 * an attacker chooses both halves, so they can manufacture a message whose logical identity
 * equals one the user already consented to; the adoption attack starts exactly there. The
 * encoding is `label SEP length SEP payload END`, injective: the label contains no SEP, the
 * length is ASCII digits, and the payload's own bytes are never scanned — the length says where
 * it stops, so a value may contain SEP, END or NUL without ambiguity. `identity.test.ts` proves
 * the `"a"+"b"` vs `"ab"+""` case rather than asserting the property in prose.
 */
function field(out: Buffer[], label: string, value: string | null): void {
  const payload = value === null
    ? Buffer.of(ABSENT)
    : Buffer.concat([Buffer.of(PRESENT), Buffer.from(value, "utf8")]);
  const header = Buffer.concat([
    Buffer.from(label, "ascii"), Buffer.of(SEP),
    Buffer.from(String(payload.length), "ascii"), Buffer.of(SEP),
  ]);
  out.push(header, payload, Buffer.of(END));
}

/** Everything the fingerprint reads. A subset of {@link NormalizedMessage}, named so it is auditable. */
export type FingerprintInput = Pick<
  NormalizedMessage,
  "canonical" | "subject" | "from" | "to" | "cc" | "date" | "textBody" | "ownText" | "htmlBody" | "attachments"
>;

/**
 * The logical identity of one message — sha256 over every field a sender can choose,
 * length-prefixed and domain-separated, replacing the legacy key whose halves were single
 * attacker-chosen values. Every input derives from `change.raw` alone — which makes a BACKFILL
 * impossible: stored columns are redacted, capped or defaulted, so a batch job would compute a
 * DIFFERENT value and every touched row would insert a second `messages` row on re-observation.
 * The dual-key lookup in `planChange` is the migration path. Inputs: mid (case preserved), from,
 * to, cc, subj, date, both body hashes, per-attachment fields. `date` is IN the fingerprint and
 * OUT of {@link verifiesLegacyIdentity}, where it would meet a Postgres `timestamptz`.
 */
export function messageFingerprint(m: FingerprintInput): string {
  // The version tag is INSIDE the hashed bytes as well as on the key. A future `fp2` that reads
  // one more field must not be able to produce an `fp1` digest for any input.
  const parts: Buffer[] = [
    Buffer.from(FINGERPRINT_VERSION, "ascii"), Buffer.of(END),
  ];
  field(parts, LABEL.messageId, m.canonical.messageIdHeader);
  field(parts, LABEL.from, m.from.address);
  for (const a of m.to) field(parts, LABEL.to, a.address);
  for (const a of m.cc) field(parts, LABEL.cc, a.address);
  field(parts, LABEL.subject, m.subject);
  field(parts, LABEL.date, m.date === null ? null : String(m.date.getTime()));
  field(parts, LABEL.textHash, bodyHash(m.ownText ?? m.textBody));
  field(parts, LABEL.htmlHash, m.htmlBody === null ? null : bodyHash(m.htmlBody));
  for (const a of m.attachments) {
    field(parts, LABEL.attachmentName, a.filename);
    field(parts, LABEL.attachmentType, baseContentType(a.contentType));
    field(parts, LABEL.attachmentSize, String(a.sizeBytes));
    field(parts, LABEL.attachmentHash, a.contentSha256);
  }
  return createHash("sha256").update(Buffer.concat(parts)).digest("hex");
}

/**
 * A part's type as the fingerprint reads it: the base type, cut at the first `;`, lowercased. A
 * calendar part's stored type carries its iTIP method as a parameter, and fed raw that parameter
 * would give every re-observed REPLY a second identity; every type before the method was kept is
 * already a bare base type, so no stored `fp1` moves (`fingerprint-corpus.test.ts`).
 */
export function baseContentType(contentType: string): string {
  return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

/** `fp1:<sha256 hex>` — what `messages.dedup_key` holds for everything ingested from here on. */
export function fingerprintDedupKey(fingerprint: string): string {
  return `${FINGERPRINT_VERSION}:${fingerprint}`;
}

/**
 * Identity for a slim import. It deliberately excludes attachment bytes, which are not present
 * on that path. The adapter and the full-source proof both feed this function the same parsed
 * headers, server BODYSTRUCTURE and raw transfer-encoded non-file sections, so a retry cannot mint
 * a second key. The adapter obtains these bytes from BODY.PEEK and the full-source proof cuts the
 * same sections from RFC822.
 */
export interface SlimFingerprintInput {
  headers?: Readonly<Record<string, readonly string[]>>;
  headersRaw?: Uint8Array | string;
  structure: MimeStructure;
  parts: readonly { section: string; contentType: string; raw?: Uint8Array; text?: string }[];
}

function canonicalStructure(node: MimeStructure): unknown {
  return {
    type: node.type.toLowerCase(), encoding: node.encoding?.toLowerCase() ?? null,
    params: Object.fromEntries(Object.entries(node.params).sort(([a], [b]) => a.localeCompare(b))),
    id: node.id, disposition: node.disposition === null ? null : {
      type: node.disposition.type.toLowerCase(),
      params: Object.fromEntries(Object.entries(node.disposition.params).sort(([a], [b]) => a.localeCompare(b))),
    }, size: node.size,
    children: node.children.map(canonicalStructure),
  };
}

export function messageFingerprintV2(input: SlimFingerprintInput): string {
  const payload = JSON.stringify({
    version: FINGERPRINT_V2_VERSION,
    headersRaw: input.headersRaw === undefined
      ? undefined
      : typeof input.headersRaw === "string"
        ? input.headersRaw
        : Buffer.from(input.headersRaw).toString("base64"),
    headers: input.headers === undefined ? undefined : Object.fromEntries(
      Object.entries(input.headers).sort(([a], [b]) => a.localeCompare(b))
        .map(([k, values]) => [k.toLowerCase(), [...values]]),
    ),
    structure: canonicalStructure(input.structure),
    parts: [...input.parts].sort((a, b) => a.section.localeCompare(b.section)).map((part) => ({
      section: part.section, contentType: part.contentType,
      raw: part.raw === undefined ? undefined : Buffer.from(part.raw).toString("base64"),
      text: part.text,
    })),
  });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function messageFingerprintV2Of(normalized: NormalizedMessage, structure: MimeStructure): string {
  // Compatibility helper for callers that already have a normalized message. IMAP ingest uses
  // messageFingerprintV2 with raw section bytes so slim and full observations share wire inputs.
  const parts: Array<{ section: string; contentType: string; text: string }> = [];
  if (normalized.textBody !== "") parts.push({ section: "text", contentType: "text/plain", text: normalized.textBody });
  if (normalized.htmlBody !== null) parts.push({ section: "html", contentType: "text/html", text: normalized.htmlBody });
  if (normalized.calendar !== undefined) {
    parts.push({ section: "calendar", contentType: "text/calendar", text: JSON.stringify(normalized.calendar) });
  }
  return messageFingerprintV2({ headers: normalized.headers, structure, parts });
}

export function fingerprintV2DedupKey(fingerprint: string): string {
  return `${FINGERPRINT_V2_VERSION}:${fingerprint}`;
}

export function isFingerprintV2DedupKey(key: string): boolean {
  return key.startsWith(`${FINGERPRINT_V2_VERSION}:`);
}

/**
 * The `fp1` key a row stored before `mail-date.ts` carries when the runtime read the Date line
 * differently (`runtimeDate`); null when it read it the same. The same message's identity, its
 * own bytes: only the date reading differs.
 */
export function runtimeDedupKey(m: FingerprintInput & Pick<NormalizedMessage, "runtimeDate">): string | null {
  return m.runtimeDate === undefined ? null : fingerprintDedupKey(messageFingerprint({ ...m, date: m.runtimeDate }));
}

/**
 * True when a stored row is this message in every fingerprinted field but the Date: its key,
 * recomputed from this message's bytes with the row's own stored date. Two copies of one sent
 * letter compiled seconds apart differ only there. Never evidence on its own: the caller decides
 * which rows may be asked.
 */
export function sameLetterBesideDate(m: FingerprintInput, stored: { dedupKey: string; date: Date | null }): boolean {
  return fingerprintDedupKey(messageFingerprint({ ...m, date: stored.date })) === stored.dedupKey;
}

/** True for a key in the new format. `dedup_key NOT LIKE 'fp1:%'` is the same question in SQL. */
export function isFingerprintDedupKey(key: string): boolean {
  return key.startsWith(`${FINGERPRINT_VERSION}:`);
}

/** The four stored columns a legacy-key hit must agree on before it may be collapsed. */
export interface LegacyIdentityColumns {
  messageIdHeader: string | null;
  bodyHash: string;
  subject: string;
  fromAddress: string;
}

/**
 * Is the row found under a legacy key really this message? Step 2 of the dual-key lookup — a
 * `mid:`/`body:` hit alone is not evidence, that key IS the defect — so stored columns are
 * compared: `message_id_header` CASE-INSENSITIVELY (the stored value was folded); `body_hash` —
 * kills the body-only collision, and a stranger naming somebody's Message-ID has a different
 * body; `subject` and `from_address` — kill the forgery: a replayed body still has to match
 * author and subject. `date` is NOT in the tuple: `messages.date` has been through Postgres, and
 * a failed comparison means a SECOND `messages` row — the highest-damage outcome here. ANY
 * mismatch means NEW; never collapse on a partial match.
 */
export function verifiesLegacyIdentity(stored: LegacyIdentityColumns, m: FingerprintInput): boolean {
  const storedMid = stored.messageIdHeader;
  const observedMid = m.canonical.messageIdHeader;
  const midEqual = storedMid === null || observedMid === null
    ? storedMid === observedMid
    : storedMid.toLowerCase() === observedMid.toLowerCase();
  return midEqual
    && stored.bodyHash === m.canonical.bodyHash
    && stored.subject === m.subject
    && stored.fromAddress === m.from.address;
}
