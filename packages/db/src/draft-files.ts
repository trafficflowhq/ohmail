import { and, eq, gt, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import { draftFiles } from "./schema-mail.js";

/**
 * THE FILES OF A DRAFT ON A SERVER (mail 0257): what every writer of the table shares. The bytes lie sealed in the file
 * store; a row is the only thing that knows where, so nothing deletes a row but the clean-up that deletes its bytes
 * first (`draft-files-sweep.ts`). Every ending is a date.
 */

/** One piece as it travels and is stored, before its seal. */
export const DRAFT_FILE_PIECE_BYTES = 1024 * 1024;

/** An upload nobody goes on with ends this long after its last piece. */
export const DRAFT_FILE_UNFINISHED_MS = 7 * 24 * 60 * 60 * 1000;

/** A whole file stays this long after its draft last changed. */
export const DRAFT_FILE_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

export const draftFilePieces = (sizeBytes: number): number => Math.max(1, Math.ceil(sizeBytes / DRAFT_FILE_PIECE_BYTES));

/** The one folder of the store that holds the files of drafts. */
export const DRAFT_FILES_FOLDER = "kept/";

/**
 * Where one piece lies. `kept/` sorts after every account's own folder, so the clean-up of files on their way out, which
 * walks the same store in the order of the names, has been through all of them before it meets these.
 */
export const draftFilePiecePath = (accountId: string, id: string, piece: number): string => `${DRAFT_FILES_FOLDER}${accountId}/${id}/${piece}`;

/** What a draft's file needs of a store: put a sealed piece, read it, remove it. */
export interface DraftFilePieces {
  put(objectPath: string, bytes: Uint8Array): Promise<void>;
  download(objectPath: string, opts?: { maxBytes?: number }): Promise<Uint8Array>;
  remove(objectPaths: readonly string[]): Promise<void>;
}

/** The set of an ending: over now, and what is left of it can be neither opened nor read by name. */
export const draftFileEnded = (now: Date) => ({
  expiresAt: sql`CASE WHEN ${draftFiles.expiresAt} < ${sql.param(now, draftFiles.expiresAt)} THEN ${draftFiles.expiresAt} ELSE ${sql.param(now, draftFiles.expiresAt)} END`,
  dekEnc: null, dekKeyVersion: null, filename: "",
});

/** The rows an ending still has something to do for; a second ending finds none. */
export const draftFileToEnd = (accountId: string, now: Date): SQL => and(
  eq(draftFiles.accountId, accountId),
  or(gt(draftFiles.expiresAt, now), isNotNull(draftFiles.dekEnc), sql`${draftFiles.filename} <> ''`),
)!;

/** The draft was saved: its whole files stay their full time again. Written only when that moves the date by a day. */
export async function keepDraftFiles(tx: Tx, accountId: string, draftId: string, now: Date): Promise<void> {
  const until = new Date(now.getTime() + DRAFT_FILE_KEEP_MS);
  await tx.update(draftFiles).set({ expiresAt: until }).where(and(
    eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, draftId), isNotNull(draftFiles.readyAt),
    gt(draftFiles.expiresAt, now), lt(draftFiles.expiresAt, new Date(until.getTime() - 24 * 60 * 60 * 1000)),
  ));
}

/** The files of these drafts end now. Inside the transaction that ends the drafts. */
export async function endDraftFiles(tx: Tx, accountId: string, draftIds: readonly string[], now: Date): Promise<number> {
  if (draftIds.length === 0) return 0;
  const ended = await tx.update(draftFiles).set(draftFileEnded(now))
    .where(and(draftFileToEnd(accountId, now), inArray(draftFiles.draftId, [...draftIds])))
    .returning({ id: draftFiles.id });
  return ended.length;
}
