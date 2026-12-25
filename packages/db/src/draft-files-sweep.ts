import { and, asc, eq, gt, lte, or } from "drizzle-orm";
import type { AttachmentStagingStorage } from "./attachment-staging.js";
import type { Tx } from "./change-log.js";
import { draftFileEnded, draftFilePiecePath } from "./draft-files.js";
import { draftFiles } from "./schema-mail.js";

/**
 * THE CLEAN-UP OF A DRAFT'S FILES: the bytes of every row past its date, then the row. A piece may still be on its way
 * into the store when its file ends, so a row stays {@link DRAFT_FILE_GRACE_MS} beyond its date and its bytes are removed
 * once more with it. EVERY possible piece is named, not only the recorded ones: a piece is stored before it is counted.
 * So no object can be left without a row, and nothing has to walk the store to find one. The row is ended before its bytes
 * go: an Undo that took the file back since it was read here has moved its date, and keeps it whole.
 */

/** Longer than any request may take to store a piece. */
export const DRAFT_FILE_GRACE_MS = 10 * 60 * 1000;

const ROWS = 100;
const MAX_ROWS = 5_000;
const DEADLINE_MS = 60_000;

export interface DraftFilesSweep {
  /** Files whose bytes were removed. */
  cleared: number;
  /** Rows deleted. */
  deleted: number;
  failed: number;
  /** Nothing past its date was left out. */
  drained: boolean;
}

export async function sweepDraftFiles(
  db: Tx, storage: Pick<AttachmentStagingStorage, "remove">, now: Date,
  opts: {
    clock?: () => number; onError?: (err: unknown) => void; maxRows?: number;
    /** The handle of one account, where rows are locked to their account: the lists' own handle may read and delete past the date, and ends nothing. */
    forAccount?: (accountId: string) => Tx;
  } = {},
): Promise<DraftFilesSweep> {
  const clock = opts.clock ?? Date.now;
  const until = clock() + DEADLINE_MS;
  const over = new Date(now.getTime() - DRAFT_FILE_GRACE_MS);
  const out: DraftFilesSweep = { cleared: 0, deleted: 0, failed: 0, drained: false };
  let seen = 0;
  let after: { expiresAt: Date; accountId: string; id: string } | null = null;
  while (seen < (opts.maxRows ?? MAX_ROWS) && clock() < until) {
    const rows: Array<{ accountId: string; id: string; pieces: number; expiresAt: Date }> = await db.select({
      accountId: draftFiles.accountId, id: draftFiles.id, pieces: draftFiles.pieces, expiresAt: draftFiles.expiresAt,
    }).from(draftFiles)
      .where(and(lte(draftFiles.expiresAt, now), after === null ? undefined : or(
        gt(draftFiles.expiresAt, after.expiresAt),
        and(eq(draftFiles.expiresAt, after.expiresAt), or(
          gt(draftFiles.accountId, after.accountId),
          and(eq(draftFiles.accountId, after.accountId), gt(draftFiles.id, after.id)),
        )),
      )))
      .orderBy(asc(draftFiles.expiresAt), asc(draftFiles.accountId), asc(draftFiles.id)).limit(ROWS);
    for (const row of rows) {
      // At each row: a store that hangs answers one after the other, and the worker's turn is not this clean-up's alone.
      if (clock() >= until) return out;
      try {
        // scoped-by: the row's own (account_id, id), read above
        const [mine] = await (opts.forAccount?.(row.accountId) ?? db).update(draftFiles).set(draftFileEnded(now)).where(and(
          eq(draftFiles.accountId, row.accountId), eq(draftFiles.id, row.id), lte(draftFiles.expiresAt, now),
        )).returning({ id: draftFiles.id });
        if (mine === undefined) continue;
        if (row.pieces > 0) {
          await storage.remove(Array.from({ length: row.pieces }, (_, n) => draftFilePiecePath(row.accountId, row.id, n)));
          out.cleared += 1;
        }
        if (row.expiresAt.getTime() > over.getTime()) continue;
        // scoped-by: the row's own (account_id, id), read above; past its date a row never lives again
        await db.delete(draftFiles).where(and(
          eq(draftFiles.accountId, row.accountId), eq(draftFiles.id, row.id), lte(draftFiles.expiresAt, now),
        ));
        out.deleted += 1;
      } catch (err) {
        // The row stays, and the next pass tries again.
        out.failed += 1;
        opts.onError?.(err);
      }
    }
    seen += rows.length;
    if (rows.length < ROWS) { out.drained = out.failed === 0; break; }
    after = rows[rows.length - 1]!;
  }
  return out;
}
