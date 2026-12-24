import type { EmailAddress, Page } from "@ohmail/wire";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNull, or } from "drizzle-orm";
import { attachments, messageBodies, messages } from "@trafficflow/db";
import {
  CALENDAR_FALLBACK_FILENAME, candidateSections, createLogger, decodedSectionBytes, enumerateSections, isCalendarMime, isMessageGone, referencesCid,
  deferredAttachmentId, locateSections, sectionHoldsFile, transferDecoded,
  type Logger, type MimeStructure, type NativeLocator,
} from "@trafficflow/core/mail";
import { bridgeTx, type ServiceContext } from "./context.js";
import { ServiceError } from "./errors.js";
import { clampLimit, decodeListCursor, encodeListCursor } from "./pagination.js";

/**
 * AttachmentsService. Attachment METADATA is stored
 * server-side; the BLOB bytes are NEVER stored — they are fetched ON-DEMAND from
 * IMAP by `partId` and streamed to the client (`GET /attachments/:id`) or zipped
 * (`download-all`). Every query is account-scoped: a cross-account id is
 * indistinguishable from a missing one → 404. The IMAP fetch is done through an
 * INJECTED `openAdapter` so this service never imports the worker or dials IMAP
 * itself; the API wires it to a real (decrypt-creds → ImapAdapter) factory and
 * tests inject a fake/GreenMail adapter.
 */

/** The wire shape for one attachment (metadata only — no bytes). */
export interface AttachmentDTO {
  id: string;
  filename: string | null;
  contentType: string;
  sizeBytes: number;
  inline: boolean;
  /**
   * The part's `Content-ID` (angle brackets stripped at ingest), or `null` for a part that has
   * none. It is what lets a client resolve the html body's `cid:<contentId>` references to this
   * very row and draw the embedded image in place — without it the client can see THAT the body
   * references embedded parts but never WHICH row serves each one.
   */
  contentId: string | null;
  messageId: string;
}

/** An attachment row in the file library, joined to its message header. */
export interface FileDTO extends AttachmentDTO {
  message: { subject: string; from: EmailAddress; date: string | null };
}

/**
 * One BLOB fetched on-demand from IMAP — bytes are NEVER persisted. A part streamed into a sink
 * ({@link AttachmentsService.fetchToSink}) carries an empty `body` and the `sha256`/`bytes` of
 * what the sink was given; the gate reads `sha256` when it is there.
 */
export interface FetchedBytes { contentType: string; filename: string | null; body: Uint8Array; sha256?: string; bytes?: number }

/** Where a streamed part goes. `reset` empties it before each read, so a repair's retry starts clean. */
export interface AttachmentSink {
  write(chunk: Uint8Array): Promise<void>;
  reset(): Promise<void>;
}

/** What a part streamed into a sink was: its type and name, and the size and sha256 written. */
export interface SavedPart { contentType: string; filename: string; bytes: number; sha256: string }

/**
 * A connected, per-mailbox adapter handle. `fetchPart` pulls one part's bytes;
 * `close` tears the connection down. The API builds this from decrypted mailbox
 * creds; tests inject a fake/GreenMail-backed one.
 */
export interface AttachmentAdapter {
  /**
   * `opts.maxBytes` abandons the transfer mid-stream once the ceiling is crossed and rejects with
   * `AttachmentTooLargeError`. Doing so POISONS THE CONNECTION — the parser is left mid-literal —
   * so a caller must treat the breach as TERMINAL for that socket. Both callers do: {@link
   * AttachmentsService.fetchBytes} owns its adapter for one fetch and closes it in a `finally`;
   * `downloadAll` shares one socket per mailbox group, so it abandons the REST OF THAT GROUP and
   * names each skipped part in `_errors.txt`. The poisoning is real for `fetchPart` (it `throw`s
   * out of its own `for await`), unlike `fetchRaw` — see both docstrings in `imap.ts`. Optional
   * third parameter so every existing fake/GreenMail adapter keeps compiling.
   */
  fetchPart(locator: NativeLocator, partId: string | null, opts?: { maxBytes?: number }): Promise<FetchedBytes>;
  /**
   * {@link fetchPart} chunk by chunk into `sink`, under the same ceiling and with the same poisoning
   * on a breach. Optional: without it {@link AttachmentsService.fetchToSink} buffers and writes once.
   */
  fetchPartTo?(
    locator: NativeLocator, partId: string | null, sink: (chunk: Uint8Array) => Promise<void>, opts?: { maxBytes?: number },
  ): Promise<{ contentType: string; filename: string | null; bytes: number; sha256: string }>;
  /**
   * The whole message as the server holds it, refused past `maxBytes`. Attachment recovery asks
   * to keep the connection on a clean size refusal so it can still read numbered sections.
   * Optional: a forward whose stored words were let go reads them here, and an adapter without it
   * makes that forward refuse rather than go out without them.
   */
  fetchRaw?(locator: NativeLocator, opts?: { maxBytes?: number; keepOpenOnLimit?: true }): Promise<Uint8Array>;
  /**
   * The message's MIME tree as the server declares it, for {@link repairedPart}. Optional: a door
   * without it cannot repair an older row, and a mismatch refuses as it always has.
   */
  fetchStructure?(locator: NativeLocator): Promise<MimeStructure | null>;
  close(): Promise<void>;
}

/** Injected factory: open a connected adapter for a mailbox. */
export type OpenAdapter = (mailboxId: string) => Promise<AttachmentAdapter>;

export interface FetchDeps {
  openAdapter: OpenAdapter;
  /** Where the part gate's lines go. Absent: the attachments logger on stdout. */
  log?: Logger;
}

const defaultLog = createLogger({ service: "attachments" });

const PART_MISMATCH_MESSAGE = "This attachment could not be verified: the mail server returned a different part of the message, " +
  "so it was not downloaded. The file is still in your mailbox.";

/** What the part gate reads off a row: its id, the section it asks for and the bytes' fingerprint. */
export interface PartRow { id: string; partId: string | null; contentSha256: string | null }

/**
 * THE FETCHED BYTES ARE THE ROW'S FILE, OR NONE OF THEM IS SERVED. A stored `part_id` is mailparser's
 * section at ingest, and 3.9.18 numbered a part inside a multipart after a sibling multipart one
 * level too deep, so the server answered with another part's bytes or none under this row's name.
 * `content_sha256` was taken from the decoded bytes at ingest and the fetch hands back decoded bytes,
 * fully buffered, so they are compared before anything leaves. A null sha is a part mailparser could
 * not decode: served as before, and said. Log lines carry ids and sha prefixes, never a name or bytes.
 */
export function verifiedPart(row: PartRow, fetched: FetchedBytes, log: Logger = defaultLog): FetchedBytes {
  if (row.contentSha256 === null) {
    log.info("attachment_part_unverified", { partRowId: row.id, partId: row.partId });
    return fetched;
  }
  const served = shaOf(fetched);
  if (served === row.contentSha256) return fetched;
  const fields = { partRowId: row.id, partId: row.partId, storedSha: row.contentSha256.slice(0, 8), servedSha: served.slice(0, 8) };
  log.warn("attachment_part_mismatch", fields);
  throw new ServiceError(
    "attachment_part_mismatch", 409,
    PART_MISMATCH_MESSAGE,
    { attachmentId: row.id, partId: row.partId, storedSha: fields.storedSha, servedSha: fields.servedSha },
    false,
  );
}

/** How many rows one request may repair; past it a mismatch refuses as it did before repair. */
export const REPAIRS_PER_REQUEST = 10;
/** How many of the server's sections one row may download looking for its file. */
export const REPAIR_DOWNLOADS_PER_ROW = 3;
/**
 * The waits before each re-read of a stored section the server's tree vouches for, one entry per
 * re-read: the first soon, the second after the answer had time to settle. Two, because a third
 * would spend a send's attempt ceiling (twenty seconds) on a part that stays wrong.
 */
export const PART_REREAD_WAITS_MS: readonly number[] = [250, 1500];

/** What the repair reads off a row: the gate's three, and the two its candidate order ranks by. */
export interface RepairRow extends PartRow { contentType: string; filename: string | null }

/** One row's reads from the mail server, already bound to the message's locator and ceiling. */
export interface PartReader {
  fetchPart(partId: string | null): Promise<FetchedBytes>;
  fetchStructure?(): Promise<MimeStructure | null>;
  fetchRecoverySource?(): Promise<Uint8Array | null>;
}

/** The per-request repair allowance, shared by every row of one archive or forward. */
export interface RepairBudget { rows: number }

/** A reader over one adapter at one locator, every download under the caller's own ceiling. */
export function readerFor(adapter: AttachmentAdapter, locator: NativeLocator, opts: { maxBytes?: number } = {}): PartReader {
  return {
    fetchPart: (partId) => adapter.fetchPart(locator, partId, opts),
    ...(adapter.fetchStructure ? { fetchStructure: () => adapter.fetchStructure!(locator) } : {}),
    ...(adapter.fetchRaw ? { fetchRecoverySource: () => recoverySource(adapter, locator, opts.maxBytes) } : {}),
  };
}

/** Limit a recovery read to a small message and honor any lower ceiling set by the caller. */
async function recoverySource(
  adapter: AttachmentAdapter, locator: NativeLocator, limit: number | undefined,
): Promise<Uint8Array | null> {
  const maxBytes = Math.min(limit ?? Infinity, 512 * 1024);
  try {
    const raw = await adapter.fetchRaw!(locator, { maxBytes, keepOpenOnLimit: true });
    return raw.byteLength <= maxBytes ? raw : null;
  } catch (err) {
    if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ERAWTOOLARGE") return null;
    throw err;
  }
}

/**
 * {@link readerFor}, but every download goes into `sink` and the answer carries no body. The sink is
 * reset before each read, so after a repair it holds exactly the section that was served.
 */
function sinkReaderFor(
  adapter: AttachmentAdapter, locator: NativeLocator, sink: AttachmentSink, opts: { maxBytes?: number },
): PartReader {
  const empty = new Uint8Array();
  return {
    ...readerFor(adapter, locator, opts),
    fetchPart: async (partId) => {
      await sink.reset();
      if (adapter.fetchPartTo) {
        const got = await adapter.fetchPartTo(locator, partId, (c) => sink.write(c), opts);
        return { contentType: got.contentType, filename: got.filename, body: empty, sha256: got.sha256, bytes: got.bytes };
      }
      const got = await adapter.fetchPart(locator, partId, opts);
      await sink.write(got.body);
      return { contentType: got.contentType, filename: got.filename, body: empty, sha256: shaHex(got.body), bytes: got.body.byteLength };
    },
  };
}

const shaHex = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
/** The fetched bytes' sha256: the streamed read's own, or taken from the buffer. */
function shaOf(f: FetchedBytes): string { return f.sha256 ?? shaHex(f.body); }

/**
 * THE GATE, WITH ONE BOUNDED REPAIR FOR AN OLDER ROW. The stored section is fetched; equal bytes
 * are served, a null sha is served and said ({@link verifiedPart}). On a mismatch the server's
 * tree is asked once. When it says the stored section IS the row's file ({@link sectionHoldsFile}),
 * the read is what went wrong, and the section is read again after each of
 * {@link PART_REREAD_WAITS_MS}; an equal read is served. Otherwise, or after those, at most
 * {@link REPAIR_DOWNLOADS_PER_ROW} other sections, in `candidateSections`' order, are downloaded
 * under the same ceiling; the first sha-equal one is served and written back. Nothing else is
 * served, and with no equal read the 409 stands.
 */
export async function repairedPart(
  row: RepairRow, read: PartReader, ctx: ServiceContext, opts: { log?: Logger; budget?: RepairBudget } = {},
): Promise<FetchedBytes> {
  const log = opts.log ?? defaultLog;
  let fetched: FetchedBytes;
  let known: MimeStructure | null = null;
  try {
    fetched = await read.fetchPart(row.partId);
  } catch (err) {
    // A server answering NIL for a section the message lacks reads as "gone"; the tree tells the
    // two apart, and an absent section is the same mismatch as Dovecot's empty answer.
    if (!isMessageGone(err) || row.contentSha256 === null || read.fetchStructure === undefined) throw err;
    known = await read.fetchStructure();
    if (known === null) throw err;
    fetched = { contentType: "application/octet-stream", filename: null, body: new Uint8Array() };
  }
  if (row.contentSha256 === null || shaOf(fetched) === row.contentSha256) return verifiedPart(row, fetched, log);
  return (await repairFrom(row, read, ctx, known, opts.budget, log, fetched)) ?? verifiedPart(row, fetched, log);
}

/** The repair itself: the allowance, the tree, the re-reads, the candidates, the write. `null` is unrepairable. */
async function repairFrom(
  row: RepairRow, read: PartReader, ctx: ServiceContext, known: MimeStructure | null,
  budget: RepairBudget | undefined, log: Logger, first?: FetchedBytes,
): Promise<FetchedBytes | null> {
  const refuse = (reason: string, tried: number): null => {
    log.warn("attachment_part_unrepairable", { partRowId: row.id, partId: row.partId, tried, reason });
    return null;
  };
  if (budget !== undefined && budget.rows <= 0) return refuse("request_cap", 0);
  if (budget !== undefined) budget.rows -= 1;
  const structure = known ?? (read.fetchStructure ? await read.fetchStructure() : null);
  if (structure === null) return refuse("no_structure", 0);
  // When the tree vouches for the stored section, first try decoding or recovering that section.
  // If neither matches the digest, re-read it before trying other section numbers.
  if (sectionHoldsFile(structure, row)) {
    // A server that answers a nested section's MIME header for its parent (GreenMail) leaves the
    // download no transfer encoding, so the first read is still encoded: decode it by the tree's.
    const node = enumerateSections(structure)?.find((s) => s.section === row.partId)?.node;
    const decoded = node && first && first.body.byteLength > 0 ? transferDecoded(first.body, node.encoding) : null;
    if (node && decoded && shaHex(decoded) === row.contentSha256) {
      log.info("attachment_part_decoded", { partRowId: row.id, partId: row.partId, kind: node.encoding });
      return { contentType: node.type, filename: first!.filename, body: decoded };
    }
    // GreenMail trims trailing whitespace from numbered BODY sections. Base64 wrapping is
    // discarded by decoding, but trimming a text part can remove bytes hashed at ingest.
    // Recover the section from the untrimmed message only when the stored digest matches.
    if (read.fetchRecoverySource) {
      const raw = await read.fetchRecoverySource();
      const located = raw && locateSections(raw, structure);
      const section = located?.ok && located.sections.find((item) => item.section === row.partId);
      if (raw && section) {
        const body = decodedSectionBytes(raw, section);
        if (shaHex(body) === row.contentSha256) return { contentType: row.contentType, filename: row.filename, body };
      }
    }
    let tries = 0;
    for (const wait of PART_REREAD_WAITS_MS) {
      await new Promise<void>((resolve) => setTimeout(resolve, wait));
      tries += 1;
      const again = await read.fetchPart(row.partId);
      if (shaOf(again) !== row.contentSha256) continue;
      log.info("attachment_part_reread", { partRowId: row.id, partId: row.partId, tries, status: "served" });
      return again;
    }
    log.warn("attachment_part_reread", { partRowId: row.id, partId: row.partId, tries, status: "mismatch" });
  }
  const candidates = candidateSections(structure, row);
  let tried = 0;
  for (const section of candidates.slice(0, REPAIR_DOWNLOADS_PER_ROW)) {
    tried += 1;
    const got = await read.fetchPart(section);
    if (shaOf(got) !== row.contentSha256) continue;
    const healed = await writeSection(ctx, row, section);
    log.info("attachment_part_repaired", { partRowId: row.id, partId: row.partId, section, tried, healed });
    return got;
  }
  if (candidates.length === 0) return refuse("no_candidate", 0);
  return refuse(candidates.length > REPAIR_DOWNLOADS_PER_ROW ? "capped" : "no_equal_sha", tried);
}

/**
 * The write, a COMPARE-AND-SET: only while the row still holds the section this request read, and
 * only in this account. Two concurrent repairs, or a repair racing a re-ingest, converge on one
 * verified value or write nothing; `false` says this request's write was not the one that landed.
 * Through `ctx.db`'s builder (the one dialect bridge), so the phone's SQLite twin runs it too.
 */
async function writeSection(ctx: ServiceContext, row: RepairRow, section: string): Promise<boolean> {
  const tx = bridgeTx(ctx.db);
  const written = await tx.update(attachments).set({ partId: section })
    .where(and(
      eq(attachments.id, row.id), eq(attachments.accountId, ctx.accountId),
      row.partId === null ? isNull(attachments.partId) : eq(attachments.partId, row.partId),
    ))
    .returning({ id: attachments.id });
  return written.length === 1;
}

export interface FilesFilter { type?: "all" | "big"; minSizeBytes?: number; q?: string }

export interface ListFilesOptions extends FilesFilter { cursor?: string; limit?: number }

export interface DownloadAllInput {
  messageId?: string;
  fileIds?: string[];
  filter?: FilesFilter;
}

export interface DownloadAllResult { zip: Uint8Array; filename: string }

/** The default "Big Files" threshold (1 MiB) when `type=big` carries no explicit minSizeBytes. */
export const BIG_FILE_DEFAULT_BYTES = 1024 * 1024;

/**
 * `minSizeBytes` as a value a `bigint` column can take, or a 400. It is declared `number` in
 * `FilesFilter` and arrives from `JSON.parse`, so the type says nothing at runtime: a string
 * reached the `gte` predicate and `1e30` reached an `integer` column — both 22P02/22003 from
 * Postgres, a 500 for a plainly bad request (the `clampLimit` shape). Bounded above by the
 * largest attachment this product will ever move rather than by the column:
 * `DOWNLOAD_ALL_MAX_BYTES` (64 MiB) is well inside `int4`, so a floor above it selects nothing
 * and asking for it is a mistake worth naming.
 */
function validMinSize(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > DOWNLOAD_ALL_MAX_BYTES) {
    throw new ServiceError(
      "validation_failed", 400,
      `minSizeBytes must be an integer between 0 and ${DOWNLOAD_ALL_MAX_BYTES}`,
    );
  }
  return v;
}

/**
 * Ceilings on `download-all` (the serverless memory/connection bound). The archive is assembled
 * in MEMORY — JSZip holds every fetched part AND the finished zip, so peak usage is roughly twice
 * the payload; uncapped, `POST /files/download-all` with no filter meant "zip my entire
 * attachment history", an OOM kill indistinguishable from the platform timeout. The part count is
 * capped too: each part is a separate IMAP FETCH and providers throttle. Exceeding either is a
 * 413, deliberately, rather than a silently truncated archive: an archive missing files the user
 * asked for and did not notice is worse than a refusal that names the limit.
 */
export const DOWNLOAD_ALL_MAX_PARTS = 200;
export const DOWNLOAD_ALL_MAX_BYTES = 64 * 1024 * 1024;   // 64 MiB of attachment payload

/**
 * Ceiling on ONE on-demand fetch (`GET /attachments/:id`). Without it `fetchPart` buffered
 * whatever the server sent under a held mailbox lock, so one oversized part could stall all later
 * mail for that mailbox — the fix must fire DURING the read. 40 MiB: the largest file this app
 * sends (`SEND_STAGED_OBJECT_MAX_BYTES`, the desktop's per-send ceiling), so nothing ohmail sent
 * comes back unopenable; `attachment-open-ceiling.test.ts` holds it at or above every send
 * ceiling. A buffered read peaks at ~3x the payload; {@link AttachmentsService.fetchToSink}
 * holds one chunk. Enforced TWICE, and the second is the one that counts: a pre-flight against
 * STORED metadata (costs no connection), then a real byte count inside the stream — the metadata
 * is the sender's claim and can be wrong.
 */
export const ATTACHMENT_MAX_FETCH_BYTES = 40 * 1024 * 1024;

/**
 * An attachment id's shape, checked before it reaches a `uuid` column.
 *
 * A malformed id would otherwise be handed to Postgres and raise 22P02 — a 500 for a plainly
 * bad request. Decidable without the database, so it leaks nothing: the same guard, and the same
 * argument, as `MessageService.getBodies` applies to its `ids`.
 */
const ATTACHMENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The mid-stream ceiling breach an `AttachmentAdapter` rejects with (core's `AttachmentTooLargeError`). */
const TOO_LARGE_CODE = "EATTACHTOOLARGE";

/**
 * Duck-typed rather than `instanceof`, on purpose: this package must not import
 * `@trafficflow/core/adapters/imap`, which would drag imapflow into every consumer of the service
 * layer and break the seam the injected `openAdapter` exists to keep (see the class docstring).
 * The adapter is an interface with fake implementations in tests, so a nominal check would be
 * wrong here anyway — a GreenMail fake raising the same condition must map to the same 413.
 */
function isTooLarge(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === TOO_LARGE_CODE;
}

// `isMessageGone` used to be a second copy of this predicate, spelled out here with its own
// literal `"EMSGGONE"`. It now comes from `core/gone.ts`, which is the one leaf both this file and
// the error class are built from — see {@link isTooLarge} for why it is duck-typed at all, and
// that module's header for the three readings of a gone locator and which seam may take which.

/**
 * Why a mailbox's parts are missing from an archive, in words the reader can act on.
 *
 * Exported so the wording is asserted rather than described — see
 * `attachments-download-all-busy.at2.test.ts`. `mailbox_busy` is matched by CODE, never by
 * message text; any other NAMED refusal (the byte routes hand the mail server's refusal over
 * typed) is said in its own sentence, and an unnamed throw is ohmail's, never the mail server's.
 * Read by shape, for two copies of the services package.
 */
export function downloadAllOpenFailure(err: unknown): string {
  if (err instanceof ServiceError && err.code === "mailbox_busy") {
    return "skipped — this mailbox already has as many live connections as we open at once; " +
      "try again in a moment";
  }
  return namedRefusal(err) ?? "skipped — ohmail could not open this mailbox";
}

/** `skipped — <its own sentence>` for a named refusal, or `null` for anything unnamed. */
function namedRefusal(err: unknown): string | null {
  const e = err as { httpStatus?: unknown; code?: unknown; message?: unknown } | null;
  if (typeof e !== "object" || e === null) return null;
  if (typeof e.httpStatus !== "number" || typeof e.code !== "string" || typeof e.message !== "string") return null;
  return `skipped — ${e.message}`;
}

/**
 * The name a nameless part is served and listed under.
 *
 * `invite.ics` for a calendar part — the COMMON nameless shape (Google and Outlook nest the
 * invitation as an unnamed `text/calendar` alternative) — and the generic id-stem for the rest.
 * The engine's `toAttachmentItem` mirrors BOTH fallbacks deliberately, so the tile, the single
 * download and a zip entry all name one file; its comment points here.
 */
/**
 * A zip entry name is a PATH, and the sender wrote it. `filename` on a MIME part is
 * attacker-controlled text reaching this service verbatim; JSZip's `file()` treats `/` as a
 * folder separator and sanitises only on `loadAsync`, so a part named
 * `../../.ssh/authorized_keys` became an entry at exactly that path. (The single-attachment
 * download leaves as `Content-Disposition`; the browser keeps the basename.) The name is reduced
 * to a BASENAME: control bytes removed, trimmed, length-capped; `.` and `..` reduce to nothing
 * and fall back to {@link partFallbackName}. De-duplication runs on the SANITISED name, or two
 * hostile parts differing only in stripped bytes would collide and one file would vanish.
 */
function zipEntryName(filename: string | null | undefined): string {
  if (!filename) return "";
  const lastComponent = filename.split(/[/\\]/).pop() ?? "";
  /* eslint-disable-next-line no-control-regex -- the point is to remove exactly these */
  const cleaned = lastComponent.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned === "" || cleaned === "." || cleaned === "..") return "";
  return cleaned.slice(0, 200);
}

function partFallbackName(part: { id: string; contentType: string }): string {
  return isCalendarMime(part.contentType) ? CALENDAR_FALLBACK_FILENAME : `attachment-${part.id}.bin`;
}

/**
 * How long one request waits, in all, for the mirror to name where a gone message went. The
 * organizer's move expunges the source before its own write lands, and a part read in between is
 * refused as gone; the door re-reads the row until it moves or this runs out, then retries once.
 */
export const MOVED_LOCATOR_SETTLE_MS = 1_500;
const MOVED_LOCATOR_POLL_MS = 100;

/** One request's settle allowance, shared by every part it reads: the wait is spent once. */
interface Relocation { until: number | null }

/** A resolved attachment carrying everything the on-demand IMAP fetch needs. */
interface ResolvedPart {
  id: string;
  messageId: string;
  filename: string | null;
  contentType: string;
  partId: string | null;
  contentSha256: string | null;
  mailboxId: string;
  locator: NativeLocator;
  /** Metadata size — used for the pre-flight ceiling check (the fetch enforces the real one). */
  sizeBytes: number;
}

function toDTO(row: typeof attachments.$inferSelect): AttachmentDTO {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    inline: row.inline,
    contentId: row.contentId,
    messageId: row.messageId,
  };
}

/**
 * THE ORDER THE LETTER ITSELF HAS ITS FILES IN: by the number of the part ("10" after "9", "2.1" after "2"), the
 * parts of an older row without one at the end. "The third one is my favourite" is said about this order; an id is
 * drawn by chance. The list, a forward and an archive all read it here, so the three never disagree.
 */
export function inLetterOrder<T extends { id: string; partId: string | null }>(rows: readonly T[]): T[] {
  const numbers = (row: T): number[] => (row.partId ?? "").split(".").map((n) => (/^\d+$/.test(n) ? Number(n) : Infinity));
  const before = (a: number[], b: number[]): number => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const [x, y] = [a[i] ?? -1, b[i] ?? -1];
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };
  return rows.map((row) => ({ row, at: numbers(row) }))
    .sort((a, b) => before(a.at, b.at) || (a.row.id < b.row.id ? -1 : 1)).map(({ row }) => row);
}

/** Files of several letters: each letter's together, in its own order. */
function letterByLetter<T extends { id: string; partId: string | null; messageId: string }>(rows: readonly T[]): T[] {
  const letters = new Map<string, T[]>();
  for (const row of rows) {
    const files = letters.get(row.messageId);
    if (files) files.push(row);
    else letters.set(row.messageId, [row]);
  }
  return [...letters.values()].flatMap((files) => inLetterOrder(files));
}

export class AttachmentsService {
  /** GET /messages/:id/attachments — metadata for one message (IDOR: message.accountId). */
  async listForMessage(ctx: ServiceContext, messageId: string): Promise<AttachmentDTO[]> {
    await this.assertMessage(ctx, messageId);
    const rows = await ctx.db.select().from(attachments)
      .where(and(eq(attachments.accountId, ctx.accountId), eq(attachments.messageId, messageId)));
    // scoped-by: assertMessage above checks this message id against the signed-in account.
    const [body] = await ctx.db.select({ html: messageBodies.html }).from(messageBodies)
      .where(eq(messageBodies.messageId, messageId)).limit(1);
    return inLetterOrder(rows).map((row) => toDTO({
      ...row,
      // Older rows may predate the inline-cid backfill. A body reference is authoritative
      // for this read, so those pictures are withheld from the attachment strip at once.
      inline: row.inline || referencesCid(body?.html ?? null, row.contentId),
    }));
  }

  /** GET /attachments/:id/meta — one attachment (404 cross-account via the messages join). */
  async getMeta(ctx: ServiceContext, attachmentId: string): Promise<AttachmentDTO> {
    const row = await this.ownedRow(ctx, attachmentId);
    return toDTO(row);
  }

  /**
   * GET /attachments/:id — fetch the BLOB bytes on-demand from IMAP. Resolves the
   * attachment + its message's mailbox/locator (account-scoped), opens the injected
   * adapter, fetches the part by `partId`, and ALWAYS closes the adapter. The bytes
   * are returned to the caller and NEVER persisted server-side.
   */
  async fetchBytes(ctx: ServiceContext, attachmentId: string, deps: FetchDeps): Promise<FetchedBytes> {
    return this.fetchVia(ctx, attachmentId, deps, (adapter, locator, opts) => readerFor(adapter, locator, opts));
  }

  /**
   * {@link fetchBytes} into `sink` instead of memory: the same pre-flight, ceiling, part gate and
   * refusals. The desktop streams one chunk at a time, with bounded buffering for source recovery.
   * A refusal leaves whatever the sink holds unserved; the caller discards it.
   */
  async fetchToSink(ctx: ServiceContext, attachmentId: string, deps: FetchDeps, sink: AttachmentSink): Promise<SavedPart> {
    const got = await this.fetchVia(ctx, attachmentId, deps, (adapter, locator, opts) => sinkReaderFor(adapter, locator, sink, opts));
    if (got.bytes === undefined) {
      // Source recovery returns the verified bytes in memory. Replace the failed streamed read.
      await sink.reset();
      await sink.write(got.body);
    }
    return {
      contentType: got.contentType, filename: got.filename ?? "attachment",
      bytes: got.bytes ?? got.body.byteLength, sha256: shaOf(got),
    };
  }

  private async fetchVia(
    ctx: ServiceContext, attachmentId: string, deps: FetchDeps,
    reader: (adapter: AttachmentAdapter, locator: NativeLocator, opts: { maxBytes: number }) => PartReader,
  ): Promise<FetchedBytes> {
    const part = await this.resolvePart(ctx, attachmentId);

    // PRE-FLIGHT, before any socket is opened. The stored size is the sender's claim, so this is
    // not the real guard — but when it is right it refuses an oversized part for the cost of a row
    // we had already read, with no IMAP login, no lock taken on the user's mailbox and no bytes
    // pulled. A user who clicks a 90 MB file gets a sentence naming the limit, immediately.
    // A deferred part may still carry an estimate from the encoded IMAP section size.
    // Enforce the same ceiling on its decoded bytes during the read.
    const deferred = part.contentSha256 === null && part.partId !== null
      && part.id === deferredAttachmentId(part.messageId, part.partId);
    if (!deferred && part.sizeBytes > ATTACHMENT_MAX_FETCH_BYTES) {
      throw new ServiceError(
        "payload_too_large", 413,
        `this attachment is ${Math.round(part.sizeBytes / 1048576)} MiB, over the ` +
          `${Math.round(ATTACHMENT_MAX_FETCH_BYTES / 1048576)} MiB limit for a single download`,
      );
    }

    const adapter = await deps.openAdapter(part.mailboxId);
    try {
      // THE REAL GUARD. Safe to pass here and nowhere else: this adapter serves exactly one part
      // and the `finally` below closes it, so the poisoned-connection cost of a mid-stream abort is
      // a connection we were about to discard anyway.
      const fetched = await this.followingMove(ctx, part, { until: null }, (locator) => repairedPart(
        part, reader(adapter, locator, { maxBytes: ATTACHMENT_MAX_FETCH_BYTES }), ctx, { ...(deps.log ? { log: deps.log } : {}) },
      ));
      if (deferred) {
        const digest = shaOf(fetched);
        const sizeBytes = fetched.bytes ?? fetched.body.byteLength;
        const [pinned] = await bridgeTx(ctx.db).update(attachments).set({ contentSha256: digest, sizeBytes })
          .where(and(eq(attachments.id, part.id), eq(attachments.accountId, ctx.accountId),
            or(isNull(attachments.contentSha256), eq(attachments.contentSha256, digest))))
          .returning({ id: attachments.id });
        if (!pinned) throw new ServiceError("attachment_part_mismatch", 409, PART_MISMATCH_MESSAGE, { attachmentId: part.id }, false);
      }
      // Prefer the DB filename (stable), then what IMAP reported; a part nameless in BOTH
      // places downloads under the type-aware fallback (invite.ics for a calendar part) rather
      // than the route's bare "attachment" — see {@link partFallbackName}.
      return { ...fetched, filename: part.filename ?? fetched.filename ?? partFallbackName(part) };
    } catch (err) {
      // TRANSLATE, or the route loses it: an un-translated ceiling breach is an unnamed throw,
      // which `routes/attachments.ts` answers as our own 500 — false and unactionable. It is not
      // a fault either; it is us refusing, and it says so.
      if (isTooLarge(err)) {
        throw new ServiceError(
          "payload_too_large", 413,
          `this attachment is larger than the ${Math.round(ATTACHMENT_MAX_FETCH_BYTES / 1048576)} MiB ` +
            `limit for a single download`,
        );
      }
      // The same argument one condition over. The message is not at that locator any more —
      // expunged, moved from another client, or its folder recreated under a new UIDVALIDITY, in
      // which case the adapter refuses rather than downloading part n of whatever now wears the
      // UID. Untranslated, the route answers a 500 of ours, which is false and leaves the reader
      // nothing to do; this says what happened and what fixes it, and the fix is real — the next
      // sync re-resolves the locator by Message-ID, so asking again after it is retryable.
      if (isMessageGone(err)) {
        throw new ServiceError(
          "not_found", 404,
          "this attachment is no longer where the mailbox said it was — the message has moved or " +
            "been deleted. Refresh and try again.",
          undefined, true,
        );
      }
      throw err;
    } finally {
      await adapter.close();
    }
  }

  /**
   * download-all — resolve the target set (a message's attachments, a `fileIds` selection, or a
   * filtered library slice), fetch each part on demand, assemble a zip in memory; a failing part
   * is SKIPPED and named in `_errors.txt`; bytes are never persisted. Parts are grouped BY
   * MAILBOX, one connection at a time — N simultaneous IMAP logins is what providers throttle
   * first. {@link DOWNLOAD_ALL_MAX_PARTS}/{@link DOWNLOAD_ALL_MAX_BYTES} are checked BEFORE any
   * connection, from stored metadata (413), and the running total of ACTUAL bytes is enforced
   * too. The part-count check below is a BACKSTOP. The metadata is the sender's claim, so each
   * per-part read carries the archive's remaining budget as its ceiling.
   */
  async downloadAll(ctx: ServiceContext, input: DownloadAllInput, deps: FetchDeps): Promise<DownloadAllResult> {
    const parts = await this.resolveTargets(ctx, input);
    if (parts.length === 0) throw new ServiceError("not_found", 404, "no attachments to download");

    if (parts.length > DOWNLOAD_ALL_MAX_PARTS) {
      throw new ServiceError(
        "payload_too_large", 413,
        `too many attachments to archive at once: ${parts.length} > ${DOWNLOAD_ALL_MAX_PARTS} — narrow the selection`,
      );
    }
    const declaredBytes = parts.reduce((n, p) => n + (p.sizeBytes || 0), 0);
    if (declaredBytes > DOWNLOAD_ALL_MAX_BYTES) {
      throw new ServiceError(
        "payload_too_large", 413,
        `archive would be ${Math.round(declaredBytes / 1048576)} MiB, over the ` +
          `${Math.round(DOWNLOAD_ALL_MAX_BYTES / 1048576)} MiB limit — narrow the selection`,
      );
    }

    const zip = new JSZip();
    const used = new Set<string>();
    const errors: string[] = [];
    let fetchedBytes = 0;
    const budget: RepairBudget = { rows: REPAIRS_PER_REQUEST };
    const relocation: Relocation = { until: null };

    // Stable grouping: preserve the resolved (id-ordered) sequence within each mailbox, and
    // visit mailboxes in first-appearance order, so the archive's contents are deterministic.
    const byMailbox = new Map<string, ResolvedPart[]>();
    for (const p of parts) {
      const list = byMailbox.get(p.mailboxId);
      if (list) list.push(p);
      else byMailbox.set(p.mailboxId, [p]);
    }

    for (const [mailboxId, group] of byMailbox) {
      let adapter: AttachmentAdapter;
      try {
        adapter = await deps.openAdapter(mailboxId);
      } catch (err) {
        // A mailbox we cannot connect to costs its parts, not the archive — but the SENTENCE has
        // to be true, because it is the only thing the user is left holding. The connection cap
        // refuses with `mailbox_busy`, and that is not the mail server being unavailable: it is us
        // declining to open another connection, it says nothing about their provider, and it is
        // fixed by waiting rather than by anything they could do about a server. A reason a user
        // cannot act on is the same defect as no reason at all.
        for (const part of group) {
          errors.push(`${this.uniqueName(part, used)}: ${downloadAllOpenFailure(err)}`);
        }
        continue;
      }
      try {
        // `poisoned` is what makes the per-part ceiling usable down a SHARED socket — see the
        // block comment on the fetch below.
        let poisoned = false;
        for (const part of group) {
          const name = this.uniqueName(part, used);
          if (fetchedBytes >= DOWNLOAD_ALL_MAX_BYTES) {
            errors.push(`${name}: skipped — the archive reached its ${Math.round(DOWNLOAD_ALL_MAX_BYTES / 1048576)} MiB limit`);
            continue;
          }
          if (poisoned) {
            errors.push(`${name}: skipped — an earlier part on this mailbox overran its size and the connection was dropped`);
            continue;
          }
          try {
            /**
             * The budget is enforced DURING the read, not after it. The two guards around this
             * are checks on the sender's CLAIM, so one part declaring 1 KiB and streaming 4 GiB
             * was buffered whole. The ceiling is the archive's REMAINING budget. Passing
             * `maxBytes` poisons the connection (`imap.ts#fetchPart` throws out of its own `for
             * await`), so the breach is TERMINAL for this mailbox's group: every remaining part
             * is named in `_errors.txt` and the socket is closed by the `finally` below. Aborting
             * the group rather than reconnecting is deliberate — a reconnect per breach is a loop
             * whose length the hostile server chooses.
             */
            const fetched = await this.followingMove(ctx, part, relocation, (locator) => repairedPart(
              part, readerFor(adapter, locator, { maxBytes: DOWNLOAD_ALL_MAX_BYTES - fetchedBytes }), ctx,
              { budget, ...(deps.log ? { log: deps.log } : {}) },
            ));
            fetchedBytes += fetched.body.byteLength;
            zip.file(name, fetched.body);
          } catch (err) {
            // The whole archive refuses, naming the row: a zip holding a wrong file under a right name
            // is the defect the gate exists for, and `_errors.txt` is read after the files are.
            if (err instanceof ServiceError && err.code === "attachment_part_mismatch") throw err;
            if (isTooLarge(err)) {
              poisoned = true;
              errors.push(
                `${name}: skipped — the mail server sent more than this archive had room for ` +
                  `(the whole archive may hold ${Math.round(DOWNLOAD_ALL_MAX_BYTES / 1048576)} MiB)`,
              );
            } else if (isMessageGone(err)) {
              // Not a mail-server fault, and the generic line below once said it was: the message
              // is not at the locator the mirror holds, and blaming the server sent people to
              // check a server that is fine. It says "no longer there", not "moved": the refusal
              // establishes only that the locator no longer resolves — a permanently deleted
              // message produces the same refusal, and for that one no refresh will ever work, so
              // promising recovery was an over-claim. The refresh is offered as the thing to try,
              // not as the fix.
              errors.push(
                `${name}: skipped — this message is no longer where the mailbox recorded it. ` +
                  `It may have moved, in which case refreshing and downloading again will work, ` +
                  `or it may have been deleted`,
              );
            } else {
              errors.push(`${name}: ${namedRefusal(err) ?? "skipped — ohmail could not fetch this part"}`);
            }
          }
        }
      } finally {
        try { await adapter.close(); } catch { /* best-effort */ }
      }
    }

    if (errors.length > 0) zip.file("_errors.txt", errors.join("\n"));
    const body = await zip.generateAsync({ type: "uint8array" });
    const filename = input.messageId ? `attachments-${input.messageId}.zip` : "attachments.zip";
    return { zip: body, filename };
  }

  /**
   * GET /files — the attachment library (All Files / Big Files). Account-scoped,
   * joined to the message header (subject/from/date). Only real files (non-inline)
   * are listed; `type=big` (or an explicit `minSizeBytes`) applies a size floor.
   */
  async listFiles(ctx: ServiceContext, opts: ListFilesOptions = {}): Promise<Page<FileDTO>> {
    const limit = clampLimit(opts.limit);
    const minSize = validMinSize(opts.minSizeBytes)
      ?? (opts.type === "big" ? BIG_FILE_DEFAULT_BYTES : undefined);

    const filters = [eq(attachments.accountId, ctx.accountId), eq(attachments.inline, false)];
    if (minSize != null) filters.push(gte(attachments.sizeBytes, minSize));
    if (opts.cursor) filters.push(gt(attachments.id, decodeListCursor(opts.cursor)));

    // scoped-by: `filters` above leads with eq(attachments.accountId, ctx.accountId)
    const rows = await ctx.db.select({
      a: attachments,
      subject: messages.subject,
      fromAddress: messages.fromAddress,
      date: messages.date,
    }).from(attachments)
      .innerJoin(messages, eq(messages.id, attachments.messageId))
      .where(and(...filters))
      .orderBy(asc(attachments.id))
      .limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    const items: FileDTO[] = pageRows.map((r) => ({
      ...toDTO(r.a),
      message: {
        subject: r.subject,
        from: { name: null, address: r.fromAddress },
        date: r.date ? r.date.toISOString() : null,
      },
    }));
    const nextCursor = rows.length > limit ? encodeListCursor(pageRows[pageRows.length - 1]!.a.id) : null;
    return { items, nextCursor };
  }

  // ── internals ────────────────────────────────────────────────────────────

  /**
   * Resolve the download-all target set into fetch-ready parts (account-scoped). The ceiling is
   * applied to the READ, not its result — checking {@link DOWNLOAD_ALL_MAX_PARTS} on the built
   * array was one statement too late in both branches: the `fileIds` branch put the caller's
   * array straight into a SQL `IN` (100 000 ids = 100 000 bind parameters against a 65 535
   * protocol limit), so `fileIds` is now bounded and SHAPE-CHECKED before the predicate is built;
   * the FILTER branch (`{"filter":{}}`) materialized the account's ENTIRE attachment history and
   * only then answered 413 — the read now stops at the ceiling PLUS ONE, exactly enough to know
   * it was crossed. The `messageId` branch shares the same ceiling.
   */
  private async resolveTargets(ctx: ServiceContext, input: DownloadAllInput): Promise<ResolvedPart[]> {
    if (input.messageId) {
      await this.assertMessage(ctx, input.messageId);
      return this.partsWhere(ctx, and(
        eq(attachments.accountId, ctx.accountId),
        eq(attachments.messageId, input.messageId),
        eq(attachments.inline, false),
      ));
    }
    if (input.fileIds !== undefined && input.fileIds !== null) {
      if (!Array.isArray(input.fileIds)) {
        throw new ServiceError("validation_failed", 400, "fileIds must be an array of file ids");
      }
      if (input.fileIds.length > DOWNLOAD_ALL_MAX_PARTS) {
        // 413 with the number, before the query — the same refusal `downloadAll` gives for a
        // resolved set that is too large, moved to where it costs nothing.
        throw new ServiceError(
          "payload_too_large", 413,
          `too many attachments to archive at once: ${input.fileIds.length} > ` +
            `${DOWNLOAD_ALL_MAX_PARTS} — narrow the selection`,
        );
      }
      for (const id of input.fileIds) {
        if (typeof id !== "string" || !ATTACHMENT_ID_RE.test(id)) {
          throw new ServiceError("validation_failed", 400, "invalid attachment id");
        }
      }
      /**
       * A present `fileIds` is the SELECTION MODE, even when empty. `[]` used to fall through to
       * the library branch, so `{"fileIds": []}` — a client asking to archive nothing —
       * downloaded the account's ENTIRE non-inline attachment history, or answered 413 about a
       * limit the request had not gone near. A selection of zero became "everything", the same
       * shape as the `NaN` limit that named this class: a value the guard could not read, read as
       * "no ceiling". `GET /messages/bodies` made this exact ruling one route over: a
       * present-but-empty ids parameter is still the ids mode — an empty answer, never a silent
       * fall-through.
       */
      return input.fileIds.length === 0
        ? []
        : this.partsWhere(ctx, and(
          eq(attachments.accountId, ctx.accountId),
          inArray(attachments.id, input.fileIds),
        ));
    }
    // A filtered slice of the library (All Files / Big Files).
    const minSize = validMinSize(input.filter?.minSizeBytes)
      ?? (input.filter?.type === "big" ? BIG_FILE_DEFAULT_BYTES : undefined);
    const filters = [eq(attachments.accountId, ctx.accountId), eq(attachments.inline, false)];
    if (minSize != null) filters.push(gte(attachments.sizeBytes, minSize));
    return this.partsWhere(ctx, and(...filters));
  }

  private async partsWhere(ctx: ServiceContext, where: ReturnType<typeof and>): Promise<ResolvedPart[]> {
    // scoped-by: all three callers build `where` starting from eq(attachments.accountId, ctx.accountId)
    const rows = await ctx.db.select({
      id: attachments.id,
      messageId: attachments.messageId,
      filename: attachments.filename,
      contentType: attachments.contentType,
      partId: attachments.partId,
      contentSha256: attachments.contentSha256,
      sizeBytes: attachments.sizeBytes,
      mailboxId: messages.mailboxId,
      nativeLocator: messages.nativeLocator,
    }).from(attachments)
      .innerJoin(messages, eq(messages.id, attachments.messageId))
      .where(where)
      .orderBy(asc(attachments.id))
      // PLUS ONE, so the ceiling can be DETECTED without being exceeded. Without it the
      // unfiltered library branch read every attachment row the account owns purely in order to
      // refuse the request.
      .limit(DOWNLOAD_ALL_MAX_PARTS + 1);

    // Refused HERE, on the ROW count, and that is the load-bearing detail. The loop below drops
    // rows with no native locator, so a selection of `MAX + 1` rows could resolve to `MAX` parts
    // and slip past a check made afterwards — a SILENTLY TRUNCATED archive, which is exactly
    // what `DOWNLOAD_ALL_MAX_PARTS`' own docstring refuses ("an archive missing files the user
    // asked for and did not notice is worse than a refusal that names the limit"). The count is
    // not named because the read deliberately stopped one past the limit rather than counting
    // the whole selection; the limit is named, which is the actionable half.
    if (rows.length > DOWNLOAD_ALL_MAX_PARTS) {
      throw new ServiceError(
        "payload_too_large", 413,
        `too many attachments to archive at once: more than ${DOWNLOAD_ALL_MAX_PARTS} — narrow the selection`,
      );
    }

    const out: ResolvedPart[] = [];
    for (const r of letterByLetter(rows)) {
      const locator = r.nativeLocator as NativeLocator | null;
      if (!locator) continue;   // a message with no native locator cannot be fetched
      out.push({ id: r.id, messageId: r.messageId, filename: r.filename, contentType: r.contentType, partId: r.partId, contentSha256: r.contentSha256, mailboxId: r.mailboxId, locator, sizeBytes: r.sizeBytes });
    }
    return out;
  }

  /**
   * ONE READ, AND ONE MORE WHERE THE MESSAGE WENT. A gone refusal re-reads the message's locator
   * (the mover writes it after its MOVE, so it is polled within the request's settle allowance) and
   * reads the part there once; a row that never moves, or a second gone, refuses as gone.
   */
  private async followingMove(
    ctx: ServiceContext, part: ResolvedPart, relocation: Relocation, read: (locator: NativeLocator) => Promise<FetchedBytes>,
  ): Promise<FetchedBytes> {
    try {
      return await read(part.locator);
    } catch (err) {
      if (!isMessageGone(err)) throw err;
      const moved = await this.movedLocator(ctx, part, relocation);
      if (moved === null) throw err;
      return read(moved);
    }
  }

  /** The message's locator once it differs from the one just refused, or `null` within the allowance. */
  private async movedLocator(ctx: ServiceContext, part: ResolvedPart, relocation: Relocation): Promise<NativeLocator | null> {
    relocation.until ??= Date.now() + MOVED_LOCATOR_SETTLE_MS;
    for (;;) {
      const [row] = await ctx.db.select({ locator: messages.nativeLocator }).from(messages)
        .where(and(eq(messages.id, part.messageId), eq(messages.accountId, ctx.accountId))).limit(1);
      const now = row?.locator as NativeLocator | null | undefined;
      if (!now) return null;
      if (now.folder !== part.locator.folder || now.ref !== part.locator.ref) return now;
      if (Date.now() + MOVED_LOCATOR_POLL_MS > relocation.until) return null;
      await new Promise((r) => setTimeout(r, MOVED_LOCATOR_POLL_MS));
    }
  }

  /** Resolve one attachment + its message's mailbox/locator, account-scoped or 404. */
  private async resolvePart(ctx: ServiceContext, attachmentId: string): Promise<ResolvedPart> {
    const [r] = await ctx.db.select({
      id: attachments.id,
      messageId: attachments.messageId,
      filename: attachments.filename,
      contentType: attachments.contentType,
      partId: attachments.partId,
      contentSha256: attachments.contentSha256,
      sizeBytes: attachments.sizeBytes,
      mailboxId: messages.mailboxId,
      nativeLocator: messages.nativeLocator,
    }).from(attachments)
      .innerJoin(messages, eq(messages.id, attachments.messageId))
      .where(and(eq(attachments.id, attachmentId), eq(attachments.accountId, ctx.accountId)))
      .limit(1);
    if (!r) throw new ServiceError("not_found", 404, "attachment not found");
    const locator = r.nativeLocator as NativeLocator | null;
    // No locator is a message tombstoned out of the mailbox (the delete clears it): gone, not a
    // mail server failing, so the gone arm's 404 rather than a 5xx.
    if (!locator) {
      throw new ServiceError("not_found", 404, "this message was deleted from the mailbox, so its attachment can no longer be loaded");
    }
    return { id: r.id, messageId: r.messageId, filename: r.filename, contentType: r.contentType, partId: r.partId, contentSha256: r.contentSha256, mailboxId: r.mailboxId, locator, sizeBytes: r.sizeBytes };
  }

  private async ownedRow(ctx: ServiceContext, attachmentId: string): Promise<typeof attachments.$inferSelect> {
    const [r] = await ctx.db.select({ a: attachments }).from(attachments)
      .innerJoin(messages, eq(messages.id, attachments.messageId))
      .where(and(eq(attachments.id, attachmentId), eq(messages.accountId, ctx.accountId)))
      .limit(1);
    if (!r) throw new ServiceError("not_found", 404, "attachment not found");
    return r.a;
  }

  private async assertMessage(ctx: ServiceContext, messageId: string): Promise<void> {
    const [row] = await ctx.db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.accountId, ctx.accountId))).limit(1);
    if (!row) throw new ServiceError("not_found", 404, "message not found");
  }

  /** De-duplicate zip entry names (Apple-Mail behavior on same-named parts). */
  private uniqueName(part: ResolvedPart, used: Set<string>): string {
    const base = zipEntryName(part.filename) || partFallbackName(part);
    if (!used.has(base)) { used.add(base); return base; }
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let i = 2;
    let candidate = `${stem} (${i})${ext}`;
    while (used.has(candidate)) { i += 1; candidate = `${stem} (${i})${ext}`; }
    used.add(candidate);
    return candidate;
  }
}

export const attachmentsService = new AttachmentsService();
