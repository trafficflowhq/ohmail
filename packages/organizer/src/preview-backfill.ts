import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { HTML_WORDS_READ_MAX, looksLikeHtmlPreview, snippetOfText } from "@trafficflow/core/mail";
import {
  accountPass,
  cursorBehind,
  fencedAccountWrite,
  messageBodies,
  messages,
  passProgress,
  readPassProgress,
  recordChanges,
  writePassProgress,
  type LedgerTx,
  type Tx,
} from "@trafficflow/db";
import type { HtmlWordsBackfillOptions } from "./html-words-backfill.js";

export const PREVIEW_JOB = "message_preview_backfill";
const BODY_BATCH = 16;

/** Bound both the scan of ordinary mail and the number of body prefixes read in a round. */
export async function repairPreviewPage(db: Tx, opts: HtmlWordsBackfillOptions, limit: number) {
  const { accountId } = opts;
  const pass = accountPass(PREVIEW_JOB, accountId);
  const { cursor, doneAt } = await readPassProgress(db, pass);
  if (doneAt !== null) return null;

  const rows = await db
    .select({ id: messages.id, snippet: messages.snippet })
    .from(messages)
    .where(
      and(
        eq(messages.accountId, accountId),
        isNull(messages.deletedAt),
        cursor === null ? undefined : gt(messages.id, cursor),
      ),
    )
    .orderBy(asc(messages.id))
    .limit(limit);
  const candidates = rows.filter((row) => looksLikeHtmlPreview(row.snippet)).slice(0, BODY_BATCH);
  const bodies = candidates.length
    ? await db
        .select({
          id: messageBodies.messageId,
          text: sql<string>`substr(${messageBodies.text}, 1, ${HTML_WORDS_READ_MAX})`,
        })
        .from(messageBodies)
        .where(
          and(
            eq(messageBodies.accountId, accountId),
            isNull(messageBodies.withheldReason),
            inArray(
              messageBodies.messageId,
              candidates.map((row) => row.id),
            ),
          ),
        )
    : [];
  const byId = new Map(bodies.map((body) => [body.id, body.text]));
  const changes: { id: string; old: string; snippet: string }[] = [];
  let scanned = 0;
  let rendered = 0;
  for (const row of rows) {
    if (rendered === BODY_BATCH || (rendered > 0 && opts.until?.())) break;
    if (candidates[rendered]?.id === row.id) {
      const snippet = snippetOfText(byId.get(row.id)?.trim() || row.snippet);
      if (snippet !== row.snippet) changes.push({ id: row.id, old: row.snippet, snippet });
      rendered++;
      await opts.turn?.();
    }
    scanned++;
  }
  const cut = scanned < rows.length;
  const marked = !cut && rows.length < limit;
  if (changes.length) await opts.beforeWrite?.(changes.map((row) => row.id));
  const at = opts.now?.() ?? new Date();
  const filled = await fencedAccountWrite(db, { accountId }, async (tx) => {
    // Overlapping walks cannot reopen a finished pass or move its cursor backwards.
    const advanced = await writePassProgress(
      tx,
      pass,
      marked ? { cursor: null, doneAt: at } : { cursor: rows[scanned - 1]!.id },
      { when: and(isNull(passProgress.doneAt), marked ? undefined : cursorBehind(tx)), now: at },
    );
    if (!advanced) return 0;
    const written: string[] = [];
    for (const change of changes) {
      const hit = await tx
        .update(messages)
        .set({ snippet: change.snippet, updatedAt: at })
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.id, change.id),
            eq(messages.snippet, change.old),
            isNull(messages.deletedAt),
          ),
        )
        .returning({ id: messages.id });
      if (hit.length) written.push(change.id);
    }
    await recordChanges(
      tx as LedgerTx,
      written.map((entityId) => ({ accountId, entityType: "message", entityId, op: "update", meta: null })),
    );
    return written.length;
  });
  return { scanned, filled, cut, marked };
}
