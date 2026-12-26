import { and, eq, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { fencedAccountWrite, MailboxErasedError, unlessErased } from "./erasure-fence.js";
import { mailboxSignInRefusals } from "./schema-cloud.js";
import { mailboxes } from "./schema-mail.js";
import type { Tx } from "./change-log.js";

/**
 * A MAILBOX WHOSE PROVIDER REFUSES ITS SIGN-IN (`mailbox_sign_in_refusals`, cloud 0114), as the mail to its person
 * and the operators' alert both read it: the worker's own verdict `auth` (a refused password or an ended consent),
 * never a server, a network, a storage or a deployment's fault, which the worker files under other codes. The
 * worker notes each refused try at its own time; a completed sync ends a refusal, and nothing else does.
 */

/** How far apart two refused tries lie before anybody is told. */
export const SIGN_IN_REFUSED_FOR_MS = 60 * 60 * 1000;

/** The longest the worker waits between two tries of a mailbox: a stored wait proves a try at most this long before its end. */
export const MAILBOX_RETRY_MAX_MS = 3 * 60 * 60 * 1000;

/** How long an ended refusal is kept: as long as a mail about it holds the account's next one back. */
export const SIGN_IN_REFUSAL_KEPT_MS = 3 * 24 * 60 * 60 * 1000;

const r = mailboxSignInRefusals;

/** The mailboxes refused now. One switched off or removed is `disabled` and is not among them. */
export const signInRefusedRows = (): SQL | undefined =>
  and(eq(mailboxes.status, "error"), eq(mailboxes.errorCode, "auth"), isNotNull(mailboxes.failedAt));

/** The refusals that stand, beside a join of their mailbox: refused now, and no sync completed since the last try. */
export const standingRefusals = (): SQL | undefined => and(
  isNull(r.endedAt), signInRefusedRows(),
  sql`(${mailboxes.lastSyncAt} is null or ${mailboxes.lastSyncAt} <= ${r.lastRefusedAt})`,
);

/** Whether the provider refused it for an hour: two tries of its own that lie so far apart. */
export const refusedForAnHour = (of: { firstRefusedAt: Date; lastRefusedAt: Date }): boolean =>
  of.lastRefusedAt.getTime() - of.firstRefusedAt.getTime() >= SIGN_IN_REFUSED_FOR_MS;

/** End what a completed sync ended, or the mailbox's removal for good. */
async function endMended(tx: Tx, accountId: string, mailboxId?: string): Promise<void> {
  await tx.execute(sql`
    UPDATE ${r} SET ended_at = coalesce(m.erased_at, m.last_sync_at)
      FROM ${mailboxes} m
     WHERE ${r.accountId} = ${accountId} AND m.account_id = ${accountId} AND m.id = ${r.mailboxId}
       AND ${r.endedAt} IS NULL AND (m.erased_at IS NOT NULL OR m.last_sync_at > ${r.lastRefusedAt})
       ${mailboxId === undefined ? sql`` : sql`AND ${r.mailboxId} = ${mailboxId}`}`);
}

/** Write what is known of refused tries: a refusal that stands keeps its first and its marks, and only its last moves on. */
const kept = {
  target: r.mailboxId, targetWhere: sql`ended_at is null`,
  set: { lastRefusedAt: sql`greatest(${r.lastRefusedAt}, excluded.last_refused_at)` },
};

/**
 * One try the provider refused, at its own time. The first of a refusal is the row's `failed_at` where the worker
 * wrote it for this very run of refusals: the tries before anybody noted one count too. A worker that stops between
 * its two writes leaves the start in `failed_at` alone; a rename before the next pass clears it there, and the refusal
 * then begins with the next try. Nothing is written for an account or a mailbox that was erased.
 */
export async function noteRefusedSignIn(db: Tx, a: { accountId: string; mailboxId: string; at: Date }): Promise<void> {
  const { accountId, mailboxId, at } = a;
  await fencedAccountWrite(db, { accountId, mailboxId }, async (tx) => {
    await endMended(tx, accountId, mailboxId);
    const [m] = await tx.select({ failedAt: mailboxes.failedAt, errorCode: mailboxes.errorCode, lastSyncAt: mailboxes.lastSyncAt })
      .from(mailboxes).where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, accountId))).limit(1);
    if (!m || (m.lastSyncAt !== null && m.lastSyncAt >= at)) return;
    const thisRun = m.errorCode === "auth" && m.failedAt !== null && m.failedAt <= at && (m.lastSyncAt === null || m.lastSyncAt < m.failedAt);
    await tx.insert(mailboxSignInRefusals)
      .values({ accountId, mailboxId, firstRefusedAt: thisRun ? m.failedAt! : at, lastRefusedAt: at })
      .onConflictDoUpdate(kept);
  }).catch((err: unknown) => { if (!(err instanceof MailboxErasedError)) unlessErased(err); });
}

/**
 * The pass's own look at one account. It ends what is mended, forgets what ended long enough ago, and adds what no
 * worker noted: the row's `failed_at` is a refused try, and its `retry_after` proves a later one, which lies at most
 * the worker's longest wait before it. A wait somebody cleared proves nothing.
 */
export async function tendRefusedSignIns(db: Tx, accountId: string, now: Date): Promise<void> {
  // Asked for every account each hour, and nearly none has anything to tend: one read, and no transaction.
  const [any] = await db.select({ id: mailboxes.id }).from(mailboxes)
    .leftJoin(r, and(eq(r.mailboxId, mailboxes.id), eq(r.accountId, accountId)))
    .where(and(eq(mailboxes.accountId, accountId), or(signInRefusedRows(), isNotNull(r.mailboxId)))).limit(1);
  if (!any) return;
  await fencedAccountWrite(db, { accountId }, async (tx) => {
    await endMended(tx, accountId);
    const refused = await tx.select({
      mailboxId: mailboxes.id, failedAt: mailboxes.failedAt, retryAfter: mailboxes.retryAfter, lastSyncAt: mailboxes.lastSyncAt,
    }).from(mailboxes).where(and(eq(mailboxes.accountId, accountId), signInRefusedRows(), isNull(mailboxes.erasedAt)));
    const known = refused.flatMap(({ mailboxId, failedAt, retryAfter, lastSyncAt }) => {
      const first = failedAt!.getTime();
      if (first > now.getTime() || (lastSyncAt !== null && lastSyncAt >= failedAt!)) return [];
      const later = retryAfter === null ? first : Math.min(now.getTime(), retryAfter.getTime() - MAILBOX_RETRY_MAX_MS);
      return [{ accountId, mailboxId, firstRefusedAt: failedAt!, lastRefusedAt: new Date(Math.max(first, later)) }];
    });
    if (known.length > 0) await tx.insert(mailboxSignInRefusals).values(known).onConflictDoUpdate(kept);
    await tx.delete(r).where(and(eq(r.accountId, accountId), lt(r.endedAt, new Date(now.getTime() - SIGN_IN_REFUSAL_KEPT_MS))));
  }).catch(unlessErased);
}
