import { and, asc, eq, gt, inArray, isNotNull, lt, not, notExists, or, sql, isNull, type SQL } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import type { Dialect } from "./dialect/index.js";
import { draftFiles, drafts, mailboxes } from "./schema-mail.js";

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

/** How long the whole files of a discarded draft wait for its Undo. Nothing names or serves them meanwhile. */
export const DRAFT_FILE_UNDO_MS = 15 * 60 * 1000;

/** The living files of a draft, by id in their order: what a guarded discard compares with what the person saw. */
export async function livingDraftFileIds(tx: Tx, accountId: string, draftId: string, now: Date): Promise<string[]> {
  const rows = await tx.select({ id: draftFiles.id }).from(draftFiles).where(and(
    eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, draftId), gt(draftFiles.expiresAt, now),
  ));
  return rows.map((row) => row.id).sort();
}

/** A whole file whose key is still there. */
const wholeAndLiving = (now: Date): SQL => and(
  isNotNull(draftFiles.readyAt), eq(draftFiles.received, draftFiles.pieces),
  isNotNull(draftFiles.dekEnc), isNotNull(draftFiles.dekKeyVersion), gt(draftFiles.expiresAt, now),
)!;

/**
 * The draft was discarded with its Undo in mind: its whole files wait, every other one ends. Those of a mailbox that is
 * being erased all end. Inside the transaction that deletes the draft.
 */
export async function parkDraftFiles(tx: Tx, accountId: string, draftId: string, mailboxId: string, now: Date): Promise<void> {
  const [erased] = await tx.select({ id: mailboxes.id }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, accountId), eq(mailboxes.id, mailboxId), isNotNull(mailboxes.erasedAt))).limit(1);
  if (erased) {
    await endDraftFiles(tx, accountId, [draftId], now);
    return;
  }
  const of = and(eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, draftId));
  await tx.update(draftFiles).set(draftFileEnded(now)).where(and(of, draftFileToEnd(accountId, now), not(wholeAndLiving(now))));
  await tx.update(draftFiles).set({ expiresAt: new Date(now.getTime() + DRAFT_FILE_UNDO_MS) }).where(and(of, wholeAndLiving(now)));
}

/**
 * Undo made the letter again: the files that waited for it are the new row's, with their ids and their bytes where they
 * lie. All that are left of that draft or none: the rows are locked first, in one order, and the clock is read after the
 * wait. A draft that stands gives nothing, and while a mailbox of the account is being erased none does: a file that waits
 * names no mailbox, and may be of that one.
 */
export async function takeParkedDraftFiles(
  tx: Tx, d: Dialect, accountId: string, from: string, to: string, clock: () => Date,
): Promise<number> {
  const parked = and(
    eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, from),
    notExists(tx.select({ id: drafts.id }).from(drafts).where(and(eq(drafts.accountId, accountId), eq(drafts.id, from)))),
  );
  const locked = await d.forUpdate(tx.select({ id: draftFiles.id }).from(draftFiles).where(parked).orderBy(asc(draftFiles.id)));
  if (locked.length === 0) return 0;
  const [erasing] = await tx.select({ id: mailboxes.id }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, accountId), isNotNull(mailboxes.erasedAt), isNull(mailboxes.erasureDoneAt))).limit(1);
  if (erasing) return 0;
  const now = clock();
  const taken = await tx.update(draftFiles)
    .set({ draftId: to, expiresAt: new Date(now.getTime() + DRAFT_FILE_KEEP_MS) })
    .where(and(parked, wholeAndLiving(now), inArray(draftFiles.id, locked.map((row) => row.id))))
    .returning({ id: draftFiles.id });
  return taken.length;
}
