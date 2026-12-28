import type { Assert, Complete, EmailAddress, Folder } from "@ohmail/wire";
import type { LetterCalendar } from "./invitation-mail.js";


/** The six folders ohmail may put mail into: the wire's `Folder`, under the name the rules use. */
export type Destination = Folder;

export interface CanonicalId {
  /**
   * Normalized: ONE pair of angle brackets stripped, trimmed, and **case preserved**.
   *
   * It used to be lowercased. RFC 5322 §3.6.4 makes `msg-id` an opaque token whose `id-left` is
   * a `dot-atom-text` — case-SIGNIFICANT — so lowercasing threw away a distinction the sender
   * made, and two senders' ids differing only in case collapsed onto one row. See
   * `identity.ts#normalizeMessageId`; the legacy population is reached through
   * {@link legacyDedupKey}, which re-lowercases on purpose.
   */
  messageIdHeader: string | null;
  bodyHash: string;                 // sha256 hex, always present
}

/**
 * The six {@link Destination} strings as a VALUE — the folders ohmail may put mail into. In the
 * model, not beside `WATCHED_FOLDERS`: the adapter's list is a SCAN LIST (what one `changesSince`
 * pass reads), strictly larger than what is FILED INTO, so the two questions are different.
 * `isOrganizedFolder` is the predicate every path that WRITES to a mailbox asks, and several
 * callers must never pull the IMAP adapter into their import graph —
 * `packages/organizer/src/rule-retro.ts` proved it: `rule-retro.no-imap.test.ts` fails on an
 * `adapters/imap` import, because a bulk mover that could dial would be a second organizer for
 * one mailbox. This module imports nothing that runs (its one import is types, erased at build),
 * which is what makes it reachable from anywhere.
 */
const DESTINATION_LIST = [
  "INBOX",
  "ohmail/Screener",
  "ohmail/News",
  "ohmail/Receipts",
  "ohmail/Screened",
  "ohmail/Quarantine",
] as const satisfies readonly Destination[];
type _DestinationsComplete = Assert<Complete<Destination, typeof DESTINATION_LIST>>;
export const DESTINATIONS: readonly Destination[] = DESTINATION_LIST;

/** The News pile's canonical folder — what is created, filed into and stored going forward. */
export const NEWS_FOLDER = "ohmail/News";

/**
 * The News pile's PRE-0.22 folder name — the ONLY home of this literal outside fixtures
 * (`test/news-folder-literal-census.test.ts` holds that closed, both ways). Mailboxes organized
 * before the rename still carry it: the organizer renames it to {@link NEWS_FOLDER} on its next
 * pass, and until that pass succeeds every reader and filer reaches the pile through
 * {@link pileFolder} / {@link canonicalDestination}, so nothing breaks meanwhile.
 */
export const LEGACY_NEWS_FOLDER = "ohmail/Reads";

/**
 * A stored or wire folder name to its canonical spelling — the legacy News folder maps to
 * {@link NEWS_FOLDER}, everything else is itself. Both spellings mean the News pile: rows
 * written before 0.22 (database, mirrors, rules, profile piles) and requests from older
 * clients carry the legacy name for ever, so every comparison and classification goes
 * through this and never through string equality on the literal.
 */
export function canonicalDestination(folder: string): string {
  return folder === LEGACY_NEWS_FOLDER ? NEWS_FOLDER : folder;
}

/** Is this folder name the News pile, in either spelling? */
export function isNewsFolder(folder: string): boolean {
  return canonicalDestination(folder) === NEWS_FOLDER;
}

/**
 * THE pile → physical-folder resolver — News-first, Reads-fallback, canonical for creation.
 *
 * `listing` is canonical folder paths the server LISTed. For the News pile: `ohmail/News` when
 * the mailbox has it; else the legacy `ohmail/Reads` when that is what the mailbox still has;
 * else the canonical name, which is what a CREATE makes. Every other pile resolves to itself.
 * This is the one place the two spellings meet a live mailbox: the IMAP adapter routes every
 * select, scan, move and create through it, so an unrenamed mailbox keeps working unchanged.
 */
export function pileFolder(pile: Destination, listing: Iterable<string>): string {
  if ((pile as string) !== NEWS_FOLDER) return pile;
  let sawLegacy = false;
  for (const f of listing) {
    if (f === NEWS_FOLDER) return NEWS_FOLDER;
    if (f === LEGACY_NEWS_FOLDER) sawLegacy = true;
  }
  return sawLegacy ? LEGACY_NEWS_FOLDER : NEWS_FOLDER;
}

/**
 * Every folder ohmail organizes, in every spelling a mailbox can still FILE mail under: the six
 * and the pre-0.22 News name. The one set a decision may move mail OUT OF — {@link
 * isOrganizedFolder} here and the retro pass's candidate query (`rule-retro.ts`) both read it, so
 * "also move" reaches mail an unrenamed mailbox still holds in the legacy folder.
 */
export const ORGANIZED_FOLDERS: readonly string[] = [...DESTINATIONS, LEGACY_NEWS_FOLDER];

/**
 * Does ohmail ORGANIZE this folder — is it one a decision may file mail into?
 *
 * NOT "do we read it". `Sent` is read and never organized; a customer's own folders
 * (`imap-types.ts#passiveFolderExclusion`) are read and never organized. Both answer false here, and
 * that is the point: conflating the two is how a folder somebody spent fifteen years filing acquires
 * a mover.
 */
export function isOrganizedFolder(folder: string): boolean {
  return ORGANIZED_FOLDERS.includes(folder);
}

/** The gate: mail held here has no decision behind it, and a rule to it says "keep asking me". */
export const GATE_FOLDER: Destination = "ohmail/Screener";

/**
 * THE ONE ANSWER TO "HAS THIS ACCOUNT DECIDED ABOUT THIS SENDER", as destinations: every organized
 * folder but the gate, deny included (ruling 2026-09-16). CONSENTING is the decided half that lets
 * the sender through. The client cutline and the server read these; `@trafficflow/db` cannot import
 * core, so its SQL copies are pinned here by `test/screener-one-destination-list.test.ts`.
 */
export const DECIDED_DESTINATIONS: readonly string[] = ORGANIZED_FOLDERS.filter((f) => f !== GATE_FOLDER);
export const CONSENTING_DESTINATIONS: readonly string[] = DECIDED_DESTINATIONS
  .filter((f) => f !== "ohmail/Screened" && f !== "ohmail/Quarantine");

/**
 * WHERE A MESSAGE IS HELD: the gate, Screened and Quarantine — every organized folder that does not
 * let its sender through. Derived, never listed. A held message stands in no Ohbox conversation a
 * header threaded it into (the fold, the panel, the participants, the row's target) unless the
 * person pinned it; the Screener's segments are this set spelled as views, pinned by a parity test.
 */
export const HELD_FOLDERS: readonly string[] = ORGANIZED_FOLDERS.filter((f) => !CONSENTING_DESTINATIONS.includes(f));

export function isHeldFolder(folder: string | null | undefined): boolean {
  return folder != null && HELD_FOLDERS.includes(folder);
}

/** Is a rule or placement at `destination` a decision about its sender? A stray string is not. */
export function isDecidedDestination(destination: string | null | undefined): boolean {
  return destination != null && DECIDED_DESTINATIONS.includes(destination);
}

/** …and one that lets the sender through. */
export function isConsentingDestination(destination: string | null | undefined): boolean {
  return destination != null && CONSENTING_DESTINATIONS.includes(destination);
}

/** One message, as much of it as the question below reads — the wire's own fields. */
export interface RetroCandidateRow {
  /** Where the mailbox has it FILED: the wire's `folder`, which is `folder_state.desired_folder`. */
  folder: string;
  /** Set only by a client projection that re-homed `folder` for display; the filed folder wins. */
  physicalFolder?: string;
  /** The `message_states` row, or absent/null for a message with none. */
  triage?: { state: string } | null;
  /** The wire's `placeDecided` (`folder_state.decided_at` set): a person or the gate placed it. */
  placeDecided?: boolean;
}

/**
 * COULD THE SERVER'S RETRO PASS MOVE THIS MESSAGE — the wire's half of the question.
 *
 * Three of `rule-retro.ts#selectCandidates`' clauses are on the wire — the allow-list over the
 * organized six, the idempotency, no triage. Four are NOT (`last_set_by 'external'`, a draft
 * reply, a decided approval, an own reply in the thread), so this over-counts the pass, and no
 * press moves a rule's backlog on its answer: the pass moves that itself (THE-CLIENTS-FIFTY).
 * It counts mail for a sheet, reads a press back, and narrows a move that IS the instruction.
 */
export function retroPassWouldMove(row: RetroCandidateRow, destination: string): boolean {
  const filed = row.physicalFolder ?? row.folder;
  if (!isOrganizedFolder(filed)) return false;
  // Canonicalized: a row still filed at the pre-0.22 `ohmail/Reads` IS at the News pile, and
  // the idempotency clause must read it as already-there, not as mail to move.
  if (canonicalDestination(filed) === canonicalDestination(destination)) return false;
  return (row.triage?.state ?? "none") === "none";
}

/**
 * …AND THE WALK'S OWN CLAUSE 7 ON TOP (`rule-retro.ts`, `decided_at`): a place somebody decided is
 * never a rule's to change, unless the letter waits at the gate. For code that models the walk
 * over a rule's backlog; an explicit instruction keeps {@link retroPassWouldMove}.
 */
export function retroWalkWouldMove(row: RetroCandidateRow, destination: string): boolean {
  if (!retroPassWouldMove(row, destination)) return false;
  return row.placeDecided !== true || (row.physicalFolder ?? row.folder) === GATE_FOLDER;
}

/**
 * A RULES-PAGE CHANGE RE-FILES THE RULE'S OWN PILE: the letters in `from` (the place it filed into,
 * either News spelling) that the pass could move to `to`. No `placeDecided` clause: a placement made
 * before the Change goes with the pile (`rule-retro.ts`, the refile walk).
 */
export function refileWouldMove(row: RetroCandidateRow, from: string, to: string): boolean {
  return canonicalDestination(row.physicalFolder ?? row.folder) === canonicalDestination(from)
    && retroPassWouldMove(row, to);
}

/** How long a Change's toast offers Undo. */
export const REFILE_UNDO_WINDOW_MS = 8000;
/** The refile walk waits this long after the press, so an online Undo lands before anything moves. */
export const REFILE_HOLD_MS = 2 * REFILE_UNDO_WINDOW_MS;

/**
 * User-commanded folder names — the shared validator (FOLDERS-SPEC.md stage 2). Create/rename
 * take a canonical `/`-joined path chosen by the user, and the client (the honest sentence before
 * the wire) and the server (the refusal is the contract) must ask the same question, so the
 * question lives in the one module both import graphs reach — this file imports nothing that runs.
 * Deliberately NOT here: the mailbox's REAL hierarchy delimiter, discovered at connect
 * (`imap.ts`) and persisted nowhere — only the worker's folder-op pass can refuse a leaf
 * containing it (`bad_name` through the entity's `op.error`). This validator covers every rule
 * knowable without a connection.
 */

/**
 * Leaf names a mailbox RESERVES — the single source of `PASSIVE_EXCLUDED_LEAF`
 * (`adapters/imap-types.ts` re-exports this value; the import points that way because THIS
 * module must stay import-free). A folder created under one of these names would never be
 * watched by the passive read, so its mail would never mirror: refusing the name up front is
 * the honest sentence, and silently creating an invisible folder is the dishonest alternative.
 */
export const RESERVED_FOLDER_LEAF =
  /^(drafts?|entw(?:ü|ue)rfe|junk[ -]?(?:e-?mail)?|spam|bulk[ -]?mail|unerw(?:ü|ue)nscht|trash|bin|recycle[ -]?bin|deleted[ -](?:items|messages)|gel(?:ö|oe)schte[ -](?:objekte|elemente|nachrichten)|papierkorb|all[ -]mail|alle[ -]nachrichten|starred|important|outbox|postausgang)$/i;

/**
 * The longest canonical path a create/rename may command. RFC 9051 caps a mailbox NAME at
 * 255 octets on the wire and UTF-7 encoding only grows it, so the canonical cap sits under
 * that with room for the server-side delimiter translation.
 */
export const FOLDER_PATH_MAX = 200;

/**
 * Sent-shaped canonical paths — the English resolver family plus the localized German one, at top
 * level or under `INBOX/` (Dovecot) or Gmail's `[Gmail]/` / `[Google Mail]/` namespaces; not
 * nested generally. Import-free HERE because it has THREE readers in graphs that share nothing:
 * the folders inventory excludes these from the user-folder class; the folder delete's
 * stale-residue cleanup must NEVER take a Sent instance row (Sent is scanned by UID watermark; a
 * deleted "stale" row is the last evidence a renumbered copy exists); and the client mirrors'
 * {@link isSentFolderPath} via `@trafficflow/core/folder-name`. `adapters/imap-types.ts`
 * re-exports the value.
 */
export const SENT_SHAPED_CANONICAL =
  /^(inbox\/|\[(gmail|google mail)\]\/)?(sent([ -](items|messages|mail))?|gesendet(e[ -](objekte|elemente|nachrichten))?)$/i;

/**
 * Is this canonical path the mailbox's Sent folder — {@link SENT_SHAPED_CANONICAL} as a question.
 * A predicate and not the bare regex for the client's sake: a module-level `RegExp` with no `g`
 * flag is safe to `.test()` repeatedly, but exporting the pattern invites a caller to add one and
 * inherit `lastIndex`. It is NOT "the mailbox's resolved Sent folder": the worker resolves that
 * at connect and persists it nowhere, so this recognises Sent-SHAPED paths — every form the
 * resolver itself can produce. The residual (a Sent folder advertising SPECIAL-USE under a name
 * neither belt knows) is the one `packages/services/src/folders.ts` documents and hands off — not
 * answered a second, differently-wrong way.
 */
export function isSentFolderPath(path: string): boolean {
  return SENT_SHAPED_CANONICAL.test(path);
}

/**
 * Is `path` this mailbox's Sent folder: Sent-shaped, or exactly the path the attach recorded
 * (`mailboxes.sent_folder`, as `inSentFolderSql` reads it). A recorded INBOX is never Sent.
 */
export function isSentFolderOf(path: string, recorded: string | null | undefined): boolean {
  return isSentFolderPath(path)
    || (typeof recorded === "string" && recorded !== "" && recorded.toUpperCase() !== "INBOX" && path === recorded);
}

/**
 * {@link SENT_SHAPED_CANONICAL}'s whole language, lower-cased — for SQL, where the device store
 * has no regex: a statement asks `lower(folder) in (…)`. Finite by construction, four prefixes by
 * fourteen leaves; a test checks every member against the regex and pins the regex's source, so
 * the two cannot change apart.
 */
export const SENT_SHAPED_PATHS: readonly string[] = (() => {
  const prefixes = ["", "inbox/", "[gmail]/", "[google mail]/"];
  const sent = ["sent", ...["items", "messages", "mail"].flatMap((w) => [`sent ${w}`, `sent-${w}`])];
  const gesendet = ["gesendet",
    ...["objekte", "elemente", "nachrichten"].flatMap((w) => [`gesendete ${w}`, `gesendete-${w}`])];
  return prefixes.flatMap((p) => [...sent, ...gesendet].map((leaf) => `${p}${leaf}`));
})();

/**
 * Why this canonical path may NOT be a user folder's name, or `null` when it may — every refusal
 * is a sentence keyed by a CLOSED code so both catalogues can carry it. `empty` — no name, or
 * empty segments (`a//b`); `spaces` — leading/trailing whitespace in a segment (IMAP keeps it,
 * users cannot see it); `control` — control characters; `wildcard` — `%` or `*` (IMAP LIST
 * wildcards several servers refuse in CREATE); `long` — over {@link FOLDER_PATH_MAX}; `reserved`
 * — a segment the mailbox reserves ({@link RESERVED_FOLDER_LEAF}), the organized six, `INBOX`, or
 * the `ohmail` namespace: names the passive read would never watch, so the folder would hold
 * invisible mail.
 */
export type FolderNameError = "empty" | "spaces" | "control" | "wildcard" | "long" | "reserved";

export function folderNameError(path: string): FolderNameError | null {
  if (typeof path !== "string" || path.length === 0) return "empty";
  if (path.length > FOLDER_PATH_MAX) return "long";
  const segments = path.split("/");
  for (const seg of segments) {
    if (seg.length === 0) return "empty";
    if (seg !== seg.trim()) return "spaces";
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(seg)) return "control";
    if (/[%*]/.test(seg)) return "wildcard";
    if (RESERVED_FOLDER_LEAF.test(seg)) return "reserved";
    if (/^ohmail$/i.test(seg)) return "reserved";
  }
  // The Imbox itself — as the WHOLE path only. `INBOX/<name>` is deliberately admitted: a
  // personal-namespace server files every user folder under the INBOX prefix (measured live —
  // a root-named create lands as `INBOX/<name>` and its rename must re-spell that full path),
  // so refusing the segment would ban renaming anything such a mailbox holds.
  if (/^inbox$/i.test(path) || isSentFolderPath(path)) return "reserved";
  if ((DESTINATIONS as readonly string[]).includes(path)) return "reserved";
  return null;
}

/**
 * Attachment METADATA captured at ingest. The BLOB bytes are NEVER
 * stored server-side — only this metadata persists; the bytes are
 * fetched on-demand from IMAP by `partId`. `partId` is the IMAP MIME body-part
 * number (e.g. "2", "1.2") mailparser surfaces on each attachment node; it is what
 * `ImapAdapter.fetchPart` passes to `client.download`. `inline` marks an embedded part —
 * a `related` (cid:) sibling of the html, or any part whose Content-ID the html body
 * references (`mime.ts#referencesCid`) — not a user-facing file.
 */
export interface AttachmentMeta {
  /** Ingest deliberately left this server section for the first download. */
  bytesOnDemand?: true;
  filename: string | null;
  contentType: string;
  sizeBytes: number;
  partId: string | null;
  contentId: string | null;
  inline: boolean;
  /**
   * `sha256(decoded bytes)`, hex — the ONE piece of an attachment that identifies its CONTENT.
   * Computed in `mime.ts#toAttachmentMeta`, where `a.content` is already resident, so it is free
   * — and the only place it can be computed, because the bytes are never persisted. It exists for
   * {@link messageFingerprint}: without it, two messages identical in every header and body but
   * carrying DIFFERENT attachments of the same size and name share one logical identity, and one
   * is filed as a duplicate the user never sees. `null` when mailparser produced no Buffer for
   * the part; the fingerprint encoder domain-separates `null` from a real digest, so "no digest"
   * and "the digest of nothing" differ.
   */
  contentSha256: string | null;
}

/**
 * One node of the message's MIME tree AS THE MAIL SERVER DECLARED IT (IMAP BODYSTRUCTURE). It
 * carries no part number: a section is derived from the tree by RFC 3501's rule
 * (`mime-sections.ts#enumerateSections`), never copied from a library's label. `children` is a
 * multipart's parts in order, or a `message/rfc822` part's ONE encapsulated body; `[]` for a leaf.
 * Keys of `params` and `disposition.params` are lowercased.
 */
export interface MimeStructure {
  type: string;
  encoding: string | null;
  params: Readonly<Record<string, string>>;
  id: string | null;
  disposition: { type: string; params: Readonly<Record<string, string>> } | null;
  size: number | null;
  children: readonly MimeStructure[];
}

export interface NormalizedMessage {
  canonical: CanonicalId;
  subject: string;
  from: EmailAddress;
  to: EmailAddress[];
  /**
   * `Cc:`, parsed. No routing rule reads it; {@link messageFingerprint} consumes it, and
   * `insertMessage` now writes it to `messages.cc_addresses` so the reader can render a Cc line.
   *
   * It is in the fingerprint because leaving it out is the UNSAFE direction: two messages that
   * differ only in their Cc list would share a logical identity, and the second would be filed
   * as a duplicate of the first and never shown. A field that only ever ADDS distinctions can
   * only ever split, never collapse.
   */
  cc: EmailAddress[];
  date: Date | null;
  /**
   * The runtime's own reading of the Date line, present only where `mail-date.ts` reads it differently
   * on purpose (a 3-digit year; a two-digit year the phone read as year 26): rows stored before carry
   * the `fp1` key of this date ({@link runtimeDedupKey}).
   */
  runtimeDate?: Date;
  headers: Record<string, string[]>;   // lowercased header name -> raw values
  textBody: string;
  /** The parse's own text, present only when `textBody` holds the html's words. In memory only. */
  ownText?: string;
  /**
   * The letter as its first parse read it, present only where a second parse recovered a body the
   * first could not (`mime-parse.ts`). In memory only, and read by the identity alone: rows stored
   * before carry this reading's key.
   */
  firstReading?: NormalizedMessage;
  htmlBody: string | null;
  hasAttachments: boolean;
  attachments: AttachmentMeta[];        // metadata only — bytes are fetched on-demand from IMAP (§13.2/§14)
  /**
   * What the letter's calendar parts said, read at the parse while their bytes are in hand and
   * handed to the commit as values. IN MEMORY ONLY: never stored as such, and read by no identity
   * (`messageFingerprint`, `canonical`, a dedup key). Absent when no calendar part said anything.
   */
  calendar?: LetterCalendar;
}
