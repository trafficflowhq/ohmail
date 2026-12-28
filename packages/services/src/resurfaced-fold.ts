import type { MessageDTO } from "@ohmail/wire";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { mailboxes, messages } from "@trafficflow/db";
import { heldOutByFolds, type FoldMember } from "@trafficflow/core/conversation-fold";
import { isSentFolderOf } from "@trafficflow/core/mail";
import { isHeldFolder } from "@trafficflow/core/destinations";
import type { Db } from "./context.js";
import { materializeMessagesInOrder } from "./dto/materialize.js";

/**
 * How many members of a page's conversations the fold reads, newest first. A bound, not a
 * guarantee: a conversation past it is folded over its newest members, which is where a pin and
 * the reply that pulled it forward are.
 */
export const FOLD_MEMBERS_MAX = 500;

const ms = (iso: string | null | undefined): number | null => {
  const t = iso == null ? Number.NaN : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/**
 * One wire row as the fold reads it — the client's `isFromSomeone` over the same DTO: not the
 * account's own Sent copy (a Sent-shaped name or `recordedSent`, its mailbox's recorded Sent
 * folder; an own-sent calendar acknowledgement is one too), not the away responder's answer, not
 * a stored `method=REPLY`.
 */
export function foldMemberOf(m: MessageDTO, recordedSent: string | null): FoldMember {
  return {
    id: m.id, threadId: m.threadId, unread: m.unread,
    arrivedMs: ms(m.sortAt) ?? ms(m.date) ?? ms(m.arrivedAt),
    fromSomeone: !isSentFolderOf(m.folder, recordedSent) && m.autoReplyByUs !== true && m.itipReplyHeader !== true,
    state: m.triage?.state ?? null, setAtMs: ms(m.triage?.setAt),
    // The filed folder, as the client reads its presented one: a held reply joins no fold.
    placed: !isHeldFolder(m.folder),
  };
}

/**
 * THE MEMBERS OF A RESURFACED CONVERSATION AMONG `items` — what "New for you" holds out, by the
 * fold the Ohbox builds its resurfaced rows with (`@trafficflow/core/conversation-fold`). One read
 * of the page's conversations, and of the account's recorded Sent folders only when a member carries
 * a pin; a page with no thread reads nothing.
 */
export async function heldOutByResurfacedFolds(
  db: Db, accountId: string, items: readonly MessageDTO[],
): Promise<Set<string>> {
  const threads = [...new Set(items.map((m) => m.threadId).filter((t): t is string => t !== null))];
  if (threads.length === 0) return new Set();
  // scoped-by: eq(messages.accountId, accountId)
  const rows = await db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.accountId, accountId), inArray(messages.threadId, threads), isNull(messages.deletedAt)))
    // Undated members order last, so a stray null cannot push a pinned member past the bound.
    .orderBy(sql`${messages.date} desc nulls last`, desc(messages.id))
    .limit(FOLD_MEMBERS_MAX);
  const members = await materializeMessagesInOrder(db, accountId, rows.map((r) => r.id));
  // No pin among the members: the fold can hold nothing out, so the folder read is not owed.
  if (!members.some((m) => m.triage?.state === "resurfaced" || m.triage?.state === "bubbled_up")) return new Set();
  // scoped-by: eq(mailboxes.accountId, accountId)
  const sent = new Map((await db.select({ id: mailboxes.id, sentFolder: mailboxes.sentFolder }).from(mailboxes)
    .where(eq(mailboxes.accountId, accountId))).map((r) => [r.id, r.sentFolder]));
  /* The read hit its bound: older members of the pinned conversation are cut off, so the page's own
     letters of that thread join the fold. Materialized copies first, each missing id once. */
  let folded = members;
  if (rows.length === FOLD_MEMBERS_MAX) {
    const seen = new Set(members.map((m) => m.id));
    const extra: MessageDTO[] = [];
    for (const m of items) {
      if (m.threadId !== null && !seen.has(m.id)) {
        seen.add(m.id);
        extra.push(m);
      }
    }
    if (extra.length > 0) folded = [...members, ...extra];
  }
  return heldOutByFolds(folded.map((m) => foldMemberOf(m, sent.get(m.mailboxId) ?? null)));
}
