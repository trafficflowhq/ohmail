import { createHash } from "node:crypto";
import { and, eq, exists, gt, isNotNull, sql, isNull, or } from "drizzle-orm";
import { SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";
import {
  assertLedgerTx, draftFileEnded, draftFilePieces, draftFiles, draftFileToEnd, drafts, mailboxes, recordChange,
  DRAFT_FILE_KEEP_MS, DRAFT_FILE_PIECE_BYTES, DRAFT_FILE_UNFINISHED_MS, type LedgerTx, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import type { DraftFileAnnounceBody, DraftFileAnswer, DraftFileDTO, DraftFilePieceBody, DraftFilePieceDTO } from "@ohmail/wire";
import { bridgeTx, withAccountTx, type ServiceContext } from "./context.js";
import { DraftFileLostError, type DraftFileStore } from "./draft-file-store.js";
import type { DraftFileSource, HeldDraftFile } from "./draft-files-of-letter.js";
import { draftFileRowToDTO } from "./dto/draft-files.js";
import { ServiceError } from "./errors.js";
import { isUuid } from "./ids.js";
import { effectiveAttachmentCap, SEND_ATTACHMENT_FIELD_MAX_CHARS, SEND_STAGED_OBJECT_MAX_BYTES } from "./send-service.js";

/**
 * THE FILES OF A DRAFT, HELD BY THE SERVER (mail 0257), so that a file attached on one device is there on the next.
 *
 * A device announces a file, then hands over its pieces in order. Every act that changes a file locks its draft first and
 * needs it to be an ordinary one: a letter under way, sent or wearing an appointment keeps the files it has. A piece is
 * stored outside that lock and counted under it, so an erasure, a removal or a send in between counts nothing, and the
 * clean-up takes what was stored (`sweepDraftFiles`). Sizes and names are held at the announce; the whole file's checksum is
 * judged where the file is used, by the send and by the device that opens it.
 */

export interface DraftFileLimits {
  /** All drafts of one account together: files that are kept or on their way. */
  readonly accountBytes: number;
  readonly accountFiles: number;
  /** Files that ended and whose bytes the clean-up has not taken yet: what an account may write and drop within its round. */
  readonly endedBytes: number;
}

const GIB = 1024 * 1024 * 1024;
export const DRAFT_FILE_LIMITS: DraftFileLimits = { accountBytes: GIB, accountFiles: 1_000, endedBytes: 2 * GIB };

/** Beside `SCHEDULED_FILES_QUOTA_LOCK_CLASS`: the account's limit is read and used up under it. */
export const DRAFT_FILES_QUOTA_LOCK_CLASS = 420_727_024;

/** Ids an account may take off before they were announced, until the next clean-up. A device has one such call in the air, seldom two. */
export const DRAFT_FILES_NEVER_MAX = 200;

const DIGEST = /^[0-9a-f]{64}$/;

type FileRow = typeof draftFiles.$inferSelect;

const gone = () => new ServiceError("draft_file_gone", 409, "this file is no longer kept with the draft");
const notWhole = () => new ServiceError("conflict", 409, "A file of this message is no longer whole, so it was not sent. Attach it again.");
const noDraft = () => new ServiceError("not_found", 404, "draft not found");
const invalid = (message: string) => new ServiceError("validation_failed", 400, message);

export class DraftFilesService implements DraftFileSource {
  /** `takes`: may this account put files here (the switch). What is here already is answered whatever it says. */
  constructor(
    private readonly store: DraftFileStore,
    private readonly takes: (accountId: string) => boolean,
    private readonly limits: DraftFileLimits = DRAFT_FILE_LIMITS,
  ) {}

  /** The account's switch: may files be put here, and may a discarded draft's files stay a while for its Undo? */
  takesFiles(accountId: string): boolean {
    return this.takes(accountId);
  }

  /** The draft's row, locked, and an ordinary draft. */
  private async lockDraft(tx: LedgerTx, accountId: string, draftId: string): Promise<{ mailboxId: string }> {
    if (!isUuid(draftId)) throw noDraft();
    const [row] = await dialect(tx).forUpdate(tx.select({
      mailboxId: drafts.mailboxId, status: drafts.status, sendKey: drafts.sendKey,
    }).from(drafts).where(and(eq(drafts.id, draftId), eq(drafts.accountId, accountId))).limit(1));
    if (!row) throw noDraft();
    if (row.status !== "draft" || row.sendKey !== null) {
      throw new ServiceError("conflict", 409, "this message is being sent or is scheduled; its files cannot change now");
    }
    return row;
  }

  /** A file of a draft that stands, or one that has ended. One that waits for the Undo of a discarded draft is nobody's to read or to name. */
  private async file(tx: Tx, accountId: string, draftId: string, id: string): Promise<FileRow | undefined> {
    if (!isUuid(id) || !isUuid(draftId)) return undefined;
    const [row] = await tx.select().from(draftFiles).where(and(
      eq(draftFiles.accountId, accountId), eq(draftFiles.id, id), eq(draftFiles.draftId, draftId),
      or(isNull(draftFiles.dekEnc), exists(tx.select({ id: drafts.id }).from(drafts).where(and(eq(drafts.accountId, accountId), eq(drafts.id, draftId))))),
    )).limit(1);
    return row;
  }

  private told(tx: LedgerTx, accountId: string, draftId: string): Promise<bigint> {
    return recordChange(tx, { accountId, entityType: "draft", entityId: draftId, op: "update", meta: null });
  }

  /** Names a file that will come. The same id again is the same upload, and answers how much of it is here. */
  async announce(ctx: ServiceContext, draftId: string, body: DraftFileAnnounceBody): Promise<{ answer: DraftFileAnswer; seq: number | null }> {
    if (!this.takes(ctx.accountId)) throw new ServiceError("draft_files_off", 404, "this server keeps no files of drafts");
    const { sizeBytes, contentSha256 } = body;
    const filename = typeof body.filename === "string" ? body.filename.trim() || "attachment" : "attachment";
    const contentType = typeof body.contentType === "string" ? body.contentType.trim() || "application/octet-stream" : "application/octet-stream";
    if (!isUuid(body.id)) throw invalid("id must be a UUID");
    // As the row holds it: the store's paths are built from it, here and by the clean-up.
    const id = body.id.toLowerCase();
    if (filename.length > SEND_ATTACHMENT_FIELD_MAX_CHARS || contentType.length > SEND_ATTACHMENT_FIELD_MAX_CHARS) {
      throw invalid(`filename and contentType must be at most ${SEND_ATTACHMENT_FIELD_MAX_CHARS} characters`);
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw invalid("sizeBytes must be a whole number");
    if (typeof contentSha256 !== "string" || !DIGEST.test(contentSha256)) throw invalid("contentSha256 must be 64 lowercase hex characters");
    // Made before the transaction: wrapping a key may ask a key service.
    const key = await this.store.newKey();
    return withAccountTx(ctx, async (tx) => {
      const { mailboxId } = await this.lockDraft(tx, ctx.accountId, draftId);
      const now = ctx.now();
      const [known] = await tx.select().from(draftFiles)
        .where(and(eq(draftFiles.accountId, ctx.accountId), eq(draftFiles.id, id))).limit(1);
      if (known) {
        // Asked first: an id that was taken off before it was announced has nothing to compare.
        if (known.draftId === draftId.toLowerCase() && known.expiresAt.getTime() <= now.getTime()) throw gone();
        if (known.draftId !== draftId.toLowerCase() || known.sizeBytes !== sizeBytes || known.contentSha256 !== contentSha256) {
          throw new ServiceError("conflict", 409, "this file id names another file");
        }
        return { answer: { file: draftFileRowToDTO(known), pieceBytes: DRAFT_FILE_PIECE_BYTES }, seq: null };
      }
      await this.requireRoom(tx, ctx.accountId, draftId, mailboxId, sizeBytes, now);
      const [row] = await tx.insert(draftFiles).values({
        accountId: ctx.accountId, id, draftId, filename, contentType, sizeBytes, contentSha256,
        pieces: draftFilePieces(sizeBytes), ...key, expiresAt: new Date(now.getTime() + DRAFT_FILE_UNFINISHED_MS), createdAt: now,
      }).returning();
      const seq = await this.told(tx, ctx.accountId, draftId);
      return { answer: { file: draftFileRowToDTO(row!), pieceBytes: DRAFT_FILE_PIECE_BYTES }, seq: Number(seq) };
    });
  }

  private async requireRoom(
    tx: LedgerTx, accountId: string, draftId: string, mailboxId: string, sizeBytes: number, now: Date,
  ): Promise<void> {
    assertLedgerTx(tx, "requireRoom");
    await tx.execute(sql`select pg_advisory_xact_lock(${DRAFT_FILES_QUOTA_LOCK_CLASS}::int4, hashtext(${accountId}::text)::int4)`);
    const living = sql`${draftFiles.expiresAt} > ${sql.param(now, draftFiles.expiresAt)}`;
    const sum = (of: ReturnType<typeof sql>) => sql<number>`coalesce(sum(${draftFiles.sizeBytes}) filter (where ${of}), 0)`.mapWith(Number);
    const count = (of: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${of})`.mapWith(Number);
    const here = sql`${living} and ${draftFiles.draftId} = ${draftId}`;
    const [held] = await tx.select({
      draftBytes: sum(here), draftFiles: count(here), bytes: sum(living), files: count(living), ended: sum(sql`not (${living})`),
    }).from(draftFiles).where(eq(draftFiles.accountId, accountId));
    const [box] = await tx.select({ max: mailboxes.smtpMaxSizeBytes }).from(mailboxes)
      .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, accountId))).limit(1);
    const letter = effectiveAttachmentCap(SEND_STAGED_OBJECT_MAX_BYTES, box?.max ?? null);
    if (held!.draftBytes + sizeBytes > letter || held!.draftFiles + 1 > SEND_MAX_ATTACHMENT_PARTS) {
      throw new ServiceError("payload_too_large", 413, `the files of one message may be ${letter} bytes and ${SEND_MAX_ATTACHMENT_PARTS} files together`);
    }
    if (held!.bytes + sizeBytes > this.limits.accountBytes || held!.files + 1 > this.limits.accountFiles
      || held!.ended + sizeBytes > this.limits.endedBytes) {
      throw new ServiceError("draft_files_full", 409, "the drafts of this account hold as many files as can be kept");
    }
  }

  /** Takes the next piece. One that is here already is answered as taken; one that comes too early is refused with the count. */
  async putPiece(
    ctx: ServiceContext, draftId: string, id: string, body: DraftFilePieceBody,
  ): Promise<{ file: DraftFileDTO; seq: number | null }> {
    const { piece, contentSha256, contentBase64 } = body;
    if (!Number.isSafeInteger(piece) || piece < 0) throw invalid("piece must be a whole number");
    if (typeof contentBase64 !== "string") throw invalid("contentBase64 is required");
    const row = await this.file(bridgeTx(ctx.db), ctx.accountId, draftId, id);
    if (!row) throw new ServiceError("not_found", 404, "file not found");
    if (row.dekEnc === null || row.dekKeyVersion === null || row.expiresAt.getTime() <= ctx.now().getTime()) throw gone();
    if (piece >= row.pieces) throw invalid(`this file has ${row.pieces} pieces`);
    if (piece < row.received) return { file: draftFileRowToDTO(row), seq: null };
    if (piece > row.received) throw this.early(row.received);
    const bytes = Buffer.from(contentBase64, "base64");
    const length = Math.min(DRAFT_FILE_PIECE_BYTES, row.sizeBytes - piece * DRAFT_FILE_PIECE_BYTES);
    if (bytes.byteLength !== length || createHash("sha256").update(bytes).digest("hex") !== contentSha256) {
      throw invalid("this piece did not arrive whole");
    }
    await this.store.put({ accountId: ctx.accountId, id: row.id, piece }, { dekEnc: row.dekEnc, dekKeyVersion: row.dekKeyVersion }, bytes);
    return withAccountTx(ctx, async (tx) => {
      await this.lockDraft(tx, ctx.accountId, draftId);
      const now = ctx.now();
      const last = piece + 1 === row.pieces;
      const [counted] = await tx.update(draftFiles).set({
        received: piece + 1, expiresAt: new Date(now.getTime() + (last ? DRAFT_FILE_KEEP_MS : DRAFT_FILE_UNFINISHED_MS)),
        ...(last ? { readyAt: now } : {}),
      }).where(and(
        eq(draftFiles.accountId, ctx.accountId), eq(draftFiles.id, id), eq(draftFiles.draftId, draftId),
        eq(draftFiles.received, piece), gt(draftFiles.expiresAt, now), isNotNull(draftFiles.dekEnc),
      )).returning();
      if (counted) {
        return { file: draftFileRowToDTO(counted), seq: last ? Number(await this.told(tx, ctx.accountId, draftId)) : null };
      }
      // Another request counted this piece, or the file ended while this one was stored.
      const current = await this.file(bridgeTx(tx), ctx.accountId, draftId, id);
      if (!current || current.dekEnc === null || current.expiresAt.getTime() <= now.getTime()) throw gone();
      if (current.received <= piece) throw this.early(current.received);
      return { file: draftFileRowToDTO(current), seq: null };
    });
  }

  private early(received: number): ServiceError {
    return new ServiceError("draft_file_piece_early", 409, `the next piece is ${received}`, { received });
  }

  /** One piece of a file that is whole. */
  async readPiece(ctx: ServiceContext, draftId: string, id: string, piece: number): Promise<DraftFilePieceDTO> {
    const row = await this.file(bridgeTx(ctx.db), ctx.accountId, draftId, id);
    if (!row || !Number.isSafeInteger(piece) || piece < 0 || piece >= row.pieces) {
      throw new ServiceError("not_found", 404, "file not found");
    }
    if (row.dekEnc === null || row.dekKeyVersion === null || row.expiresAt.getTime() <= ctx.now().getTime()) throw gone();
    if (row.readyAt === null) throw new ServiceError("conflict", 409, "this file is still on its way");
    const bytes = await this.store.get({ accountId: ctx.accountId, id: row.id, piece }, { dekEnc: row.dekEnc, dekKeyVersion: row.dekKeyVersion })
      .catch((err: unknown) => {
        if (err instanceof DraftFileLostError) throw gone();
        throw new ServiceError("unavailable", 503, "this file could not be read just now", { reason: String((err as Error).name) });
      });
    return { piece, contentBase64: bytes.toString("base64") };
  }

  /** A whole file for a letter that leaves, held to the size and the checksum it was announced with. */
  async read(file: HeldDraftFile): Promise<{ filename: string; contentType: string; content: Buffer }> {
    const content = Buffer.alloc(file.sizeBytes);
    let at = 0;
    try {
      for (let piece = 0; piece < file.pieces; piece += 1) {
        const bytes = await this.store.get({ accountId: file.accountId, id: file.id, piece }, file);
        at += bytes.byteLength;
        if (at > file.sizeBytes) break;
        bytes.copy(content, at - bytes.byteLength);
      }
    } catch (err) {
      if (err instanceof DraftFileLostError) throw notWhole();
      throw new ServiceError("unavailable", 503, "A file of this message could not be read just now, so it was not sent. Send it again.", { reason: (err as Error).name }, false);
    }
    if (at !== file.sizeBytes || createHash("sha256").update(content).digest("hex") !== file.contentSha256) {
      throw notWhole();
    }
    return { filename: file.filename, contentType: file.contentType, content };
  }

  /**
   * Takes a file off its draft. A second time says the same and tells nobody again. An id nobody announced yet is ended too:
   * its announce may still be on the way, and would otherwise bring back a file the person has taken off. That row holds no
   * bytes and goes with the next clean-up, long after any request still in the air.
   */
  async remove(ctx: ServiceContext, draftId: string, id: string): Promise<{ seq: number | null }> {
    return withAccountTx(ctx, async (tx) => {
      await this.lockDraft(tx, ctx.accountId, draftId);
      if (!isUuid(id)) throw new ServiceError("not_found", 404, "file not found");
      const now = ctx.now();
      if (!await this.file(bridgeTx(tx), ctx.accountId, draftId, id)) {
        if (!this.takes(ctx.accountId)) throw new ServiceError("not_found", 404, "file not found");
        const [kept] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(draftFiles)
          .where(and(eq(draftFiles.accountId, ctx.accountId), eq(draftFiles.pieces, 0)));
        if (kept!.n >= DRAFT_FILES_NEVER_MAX) throw new ServiceError("draft_files_full", 409, "too many files were taken off at once; try again later");
        // No piece was ever stored under it, so the clean-up has nothing to ask the store.
        const never = await tx.insert(draftFiles).values({
          accountId: ctx.accountId, id: id.toLowerCase(), draftId, filename: "", contentType: "", sizeBytes: 0,
          contentSha256: "0".repeat(64), pieces: 0, expiresAt: now, createdAt: now,
        }).onConflictDoNothing().returning({ id: draftFiles.id });
        // Another draft's file, or one announced this moment.
        if (never.length === 0) throw new ServiceError("not_found", 404, "file not found");
        return { seq: null };
      }
      const ended = await tx.update(draftFiles).set(draftFileEnded(now))
        .where(and(draftFileToEnd(ctx.accountId, now), eq(draftFiles.id, id), eq(draftFiles.draftId, draftId)))
        .returning({ id: draftFiles.id });
      return { seq: ended.length > 0 ? Number(await this.told(tx, ctx.accountId, draftId)) : null };
    });
  }
}

/**
 * `OHMAIL_DRAFT_FILES`: empty is nobody, `all` is everybody, otherwise the account ids by comma. `closed` takes no new file while
 * the server goes on naming the feature, so that the apps still send, fetch and remove what is here: the way out of it.
 */
export function draftFilesTakenFor(setting: string | undefined): (accountId: string) => boolean {
  const words = (setting ?? "").split(",").map((word) => word.trim().toLowerCase()).filter(Boolean);
  if (words.length === 1 && words[0] === "closed") return () => false;
  if (words.includes("all")) return () => true;
  for (const word of words) if (!isUuid(word)) throw new Error("OHMAIL_DRAFT_FILES takes `all`, `closed` or account ids by comma");
  const listed = new Set(words);
  return (accountId) => listed.has(accountId);
}
