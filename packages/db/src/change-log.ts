import { eq, sql, type SQL } from "drizzle-orm";
import type { PgDatabase, PgTransaction } from "drizzle-orm/pg-core";
import type { Assert, CalendarRecordKind, ChangeOp, Complete, RecordKind } from "@ohmail/wire";
/* THE MAIL HALF DIRECTLY, never `./schema.js`. `schema.ts` re-exports both halves, so naming it
 * here would put every Cloud table into the root barrel's closure — and the root barrel is what
 * the desktop engine's bundle follows. Both tables below are mail-domain. */
import { accountSettings, accountSyncState, changeLog, mailboxes } from "./schema-mail.js";
import { dialect } from "./dialect/index.js";
/* The seam owns the erasure class, and its own import of this file is TYPE-ONLY, so this edge
 * is one-way at runtime. */
import { MailboxErasedError, fenceErased, fenceSettingsGap, fencedAccountOf } from "./erasure-fence.js";

/**
 * A Drizzle query runner: either a top-level db handle (postgres-js in prod, PGlite in tests) or
 * an ambient transaction handle. Both expose the same query-builder surface, so change-log
 * writers are driver-agnostic and always operate on the AMBIENT `tx`, never a captured `this.db`.
 * This type does NOT mean "a transaction": it is right for a READ, and for a write whose
 * correctness does not depend on other statements committing with it. Anything that takes a row
 * lock or must commit two writes together wants {@link LedgerTx} — a lock taken on a top-level
 * handle is released at the end of its own statement and serializes nothing.
 */
export type Tx = PgDatabase<any, any, any>;

/**
 * A REAL transaction handle — the value `db.transaction((tx) => …)` hands its callback.
 *
 * Distinct from {@link Tx} on purpose: a top-level `PgDatabase` is not assignable here, so
 * `debitCredits(db, …)` does not compile. Use it for every primitive whose guarantees rest on
 * a row lock outliving the statement that took it, or on several writes becoming durable
 * together. (`liveSubscriptionOf(…, { forUpdate: true })` has the same requirement; it keeps
 * `Tx` because the same function serves the ordinary read path.)
 */
export type LedgerTx = PgTransaction<any, any, any>;

/** Thrown when a change-log writer is handed an autocommit handle. See {@link assertLedgerTx}. */
export class NotInTransactionError extends Error {
  constructor(fn: string) {
    super(
      `${fn} must be called inside db.transaction(...): a top-level handle auto-commits the seq ` +
      "allocation before the change_log row is inserted, so a polling client can advance past a " +
      "seq that is not there yet and never see it",
    );
    this.name = "NotInTransactionError";
  }
}

/**
 * The RUNTIME half of the transaction requirement, for the seam the type cannot reach. {@link
 * LedgerTx} makes `recordChange(db, …)` uncompilable, which covers every direct caller. It cannot
 * cover `DrizzleRepo`, whose one `db` field is legitimately either a top-level handle (reads) or
 * a transaction handle (inside `repo.transaction(...)`), so its `recordChange` has to cast — this
 * refuses the cast, the `as any`, and the JavaScript caller with it; `credits.ts` layers its own
 * transaction requirement the same way. Checked here, in the function that takes the row LOCK: a
 * lock on an autocommit handle is released at the end of its own statement and serializes
 * nothing.
 */
export function assertLedgerTx(tx: LedgerTx, fn: string): void {
  if (typeof (tx as unknown as { rollback?: unknown }).rollback !== "function") {
    throw new NotInTransactionError(fn);
  }
}

/**
 * The client-visible entity kinds that flow through `/sync`, and the four things a change can be:
 * declared once, with the wire's vocabulary (`@ohmail/wire`, `records.ts`), where the rule for
 * growing the set stands. This package names them as its column does.
 */
export type EntityType = RecordKind;

export interface ChangeInput {
  accountId: string;
  entityType: EntityType;
  entityId: string;
  op: ChangeOp;
  meta?: { from: string | null; to: string } | null;
}

/**
 * THE WAKE CHANNEL — one `NOTIFY` per {@link recordChanges} call, on ONE shared channel, emitted
 * from the append chokepoint so every writer signals (`change-notify-chokepoint.test.ts` proves
 * nothing else inserts into `change_log`). A NOTIFY inside the transaction is delivered AT COMMIT
 * — after the row is durable, never for a rollback. One channel plus payload filtering, not a
 * channel per account: a listener holds ONE session-mode connection per instance and fans out in
 * process. The payload is the account and the appended sequence range. NOTIFY payloads surface
 * in `pg_stat_activity` and server logs, and no log may carry mail content. A wake's answer is
 * `GET /sync?since=cursor`.
 */
export const CHANGE_LOG_CHANNEL = "ohmail_change_log";

/** Stamp-only wakes are needed only for the extended mail scan interval. */
export function mailWakeEnabled(): boolean {
  const floor = typeof process === "undefined" ? 0 : Number(process.env?.TF_SYNC_KICK_QUIET_FLOOR_MS);
  return Number.isInteger(floor) && floor > 3000 && floor <= 12000;
}

/** Transactional mail-only wake. The nonnumeric suffix is outside the client
 * sequence grammar, so neither a held wait nor the mirror head moves. */
export async function signalMailWorker(tx: unknown, accountId: string, attach = false) {
  if (!mailWakeEnabled()) return;
  await dialect(tx).notify(tx, CHANGE_LOG_CHANNEL, accountId + (attach ? ":attach" : ":mail"));
}

/** The NOTIFY payload for one appended batch. Account id and seq — never content. */
export function changeWakePayload(accountId: string, seq: bigint, firstSeq = seq): string {
  if (firstSeq !== seq) return `${accountId}:${seq}-${firstSeq}`;
  return `${accountId}:${seq}`;
}

/** A parsed wake, or `null` for anything malformed (a foreign writer on the channel). */
export function parseChangeWake(payload: string): { accountId: string; seq: bigint; firstSeq?: bigint } | null {
  const at = payload.lastIndexOf(":");
  if (at <= 0 || at === payload.length - 1) return null;
  const accountId = payload.slice(0, at);
  const range = /^(\d+)(?:-(\d+))?$/.exec(payload.slice(at + 1));
  if (range === null) return null;
  const seq = BigInt(range[1]!);
  if (range[2] === undefined) return { accountId, seq };
  const firstSeq = BigInt(range[2]);
  return firstSeq <= seq ? { accountId, seq, firstSeq } : null;
}

/**
 * THE MAILBOX A WRITER IS COMMITTING INTO, asked BY the allocating statement — ONE READ, TWO
 * STAMPS, and no statement of its own: the allocation already runs in the commit's transaction
 * and already takes the row lock. `status` is the REMOVAL question and {@link answer} is the
 * caller's decider for it (`null` ⇔ no such mailbox row). `erased_at` is the ERASURE question,
 * and the seam decides that one here because it owns the class — a stamped row throws
 * {@link MailboxErasedError} before the caller is told anything, and the transaction this
 * statement ran in commits nothing. A door that hands this carrier over has asked BOTH.
 */
export interface MailboxMustBeLive {
  readonly mailboxId: string;
  answer(status: string | null): void;
}

/**
 * Allocate the next per-account, gap-free, strictly-monotonic sequence number. The UPDATE's
 * implicit ROW LOCK is the serialization: a concurrent allocator blocks on the row until this
 * transaction commits — not an advisory lock, not a bigserial (both leak gaps). A guard INSERT
 * creates the counter row on first use. `greatest(next_seq, max(seq))` reconciles the counter
 * against the log: a counter below the log's maximum hard-fails permanently (23505 on every
 * write, nothing self-corrects); a restore lands exactly that state. On an autocommit handle the
 * UPDATE releases the lock before the caller's insert: seq 6 can commit before 5 exists, and a
 * client past 5 misses that entity forever — hence {@link LedgerTx} and {@link assertLedgerTx}.
 */
export async function allocateSeq(tx: LedgerTx, accountId: string): Promise<bigint> {
  const [first] = await allocateSeqRange(tx, accountId, 1);
  return first!;
}

/**
 * Allocate `count` CONSECUTIVE sequence numbers in one statement, oldest first. One round trip and
 * one row-lock acquisition instead of `count`: a caller writing hundreds of change-log rows in one
 * transaction otherwise pays three statements per row — on a serverless host the difference between
 * answering and being killed at the deadline. Reserved by the same UPDATE {@link allocateSeq} uses,
 * so the guarantees are identical: strictly monotonic, gap-free, serialized by the row lock.
 * `count` must be positive; a caller with nothing to record must not take the lock at all.
 * `mustBeLive` is the ingest's removal fence riding along for free — see {@link MailboxMustBeLive};
 * absent, this sends the statement it has always sent.
 */
export async function allocateSeqRange(
  tx: LedgerTx, accountId: string, count: number, mustBeLive?: MailboxMustBeLive,
): Promise<bigint[]> {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`allocateSeqRange: count must be a positive integer, got ${String(count)}`);
  }
  assertLedgerTx(tx, "allocateSeqRange");
  await tx.insert(accountSyncState).values({ accountId }).onConflictDoNothing();
  const d = dialect(tx);
  const bump = sql`${d.greatest(
    accountSyncState.nextSeq,
    sql`coalesce((select max(${changeLog.seq}) from ${changeLog} where ${changeLog.accountId} = ${accountId}), 0)`,
  )} + ${count}`;
  // THE FOLDED FORM, and only for a writer that asked: a data-modifying CTE is a PostgreSQL
  // shape, so the device store answers the same question from its own read below. A writer that
  // passes nothing reaches the ordinary UPDATE with the statement it has always sent.
  if (mustBeLive && d.name !== "sqlite") {
    return blockEndingAt(await allocateBesideTheFence(tx, d, accountId, bump, mustBeLive), count);
  }
  if (mustBeLive) {
    const read = await d.exec(tx, sql`select ${mailboxes.status} as status,
        ${mailboxes.erasedAt} as erased_at from ${mailboxes}
      where ${mailboxes.id} = ${mustBeLive.mailboxId} ${d.lockClause({ mode: "share" })}`);
    answerBothStamps(mustBeLive, read[0]?.[0], read[0]?.[1]);
  }
  const rows = await tx
    .update(accountSyncState)
    .set({ nextSeq: bump })
    .where(eq(accountSyncState.accountId, accountId))
    .returning({ nextSeq: accountSyncState.nextSeq });
  return blockEndingAt(rows[0]!.nextSeq, count);
}

/** `next_seq` names the LAST seq of the block; the block is the `count` values ending there. */
function blockEndingAt(last: bigint, count: number): bigint[] {
  const out: bigint[] = [];
  for (let i = BigInt(count) - 1n; i >= 0n; i--) out.push(last - i);
  return out;
}

/** The status column as the driver handed it back — no row, or no status, is `null`. */
function statusOf(value: unknown): string | null {
  return value == null ? null : String(value);
}

/**
 * The erasure first, then the caller's decider. In that order because the two stamps are not the
 * same kind of answer: an erased mailbox is refused HERE with the seam's own class, whatever the
 * caller would have made of the status beside it, and a caller that admits `disabled` (the
 * recovering cycle does) must not be handed a row whose mail has just been swept.
 */
function answerBothStamps(
  mustBeLive: MailboxMustBeLive, status: unknown, erasedAt: unknown,
): void {
  if (erasedAt != null) throw new MailboxErasedError(mustBeLive.mailboxId);
  mustBeLive.answer(statusOf(status));
}

/**
 * THE ALLOCATION AND THE FENCE IN ONE STATEMENT.
 *
 * `fence` takes the mailbox row at `share` — the same strength and the same lock the standing
 * read takes — and the UPDATE names it, so the row is held before the counter moves and no seq
 * is spent on a mailbox that is already gone. Both stamps come back beside `next_seq`, which is
 * what makes the fence free: one round trip for two questions that cost one each of their own.
 */
async function allocateBesideTheFence(
  tx: LedgerTx, d: ReturnType<typeof dialect>, accountId: string,
  bump: SQL, mustBeLive: MailboxMustBeLive,
): Promise<bigint> {
  const [row] = await d.exec(tx, sql`
    with fence as (
      select ${mailboxes.status} as status, ${mailboxes.erasedAt} as erased_at from ${mailboxes}
       where ${mailboxes.id} = ${mustBeLive.mailboxId} ${d.lockClause({ mode: "share" })}
    ), allocated as (
      update ${accountSyncState} set ${sql.identifier(accountSyncState.nextSeq.name)} = ${bump}
       where ${accountSyncState.accountId} = ${accountId} and exists (select 1 from fence)
      returning ${accountSyncState.nextSeq} as next_seq
    )
    select (select next_seq from allocated) as next_seq, (select status from fence) as status,
           (select erased_at from fence) as erased_at`);
  // Both stamps, BEFORE the seqs are believed: on either refusal it throws out of here and the
  // transaction this statement ran in commits nothing.
  answerBothStamps(mustBeLive, row?.[1], row?.[2]);
  const last = row?.[0];
  if (last == null) {
    throw new Error(
      "allocateSeqRange: the account's counter row disappeared between the guard insert and the "
      + "allocation — no sequence was reserved",
    );
  }
  return BigInt(String(last));
}

/**
 * Allocate a seq and append the corresponding `change_log` row in the SAME
 * transaction (allocateSeq + change_log insert + entity write commit as one).
 * Returns the assigned seq (→ the `X-Sync-Seq` response header).
 *
 * MUST be called with the ambient transaction handle.
 */
export async function recordChange(tx: LedgerTx, c: ChangeInput): Promise<bigint> {
  const [seq] = await recordChanges(tx, [c]);
  return seq!;
}

/**
 * Append MANY change-log rows in one allocation and one insert, in the order given. The same
 * contract as {@link recordChange} — every seq allocated from the account's counter inside the
 * ambient transaction — with the per-row round trips collapsed. A loop over `recordChange` spent
 * three statements per entity, and the cost is not merely latency: the counter row stays locked
 * from the first allocation to commit, so a long loop blocks every other writer on the account.
 * Returns the assigned seqs, positionally. An empty list writes nothing and takes no lock.
 */
/**
 * How many change rows one INSERT carries. Six bind parameters per row against PostgreSQL's
 * 65 535-parameter ceiling puts the hard wall at 10 923; this leaves room for a column to be
 * added without moving the wall onto a caller. See the loop in {@link recordChanges}.
 */
const CHANGE_INSERT_CHUNK = 5_000;

export async function recordChanges(
  tx: LedgerTx, changes: readonly ChangeInput[], mustBeLive?: MailboxMustBeLive,
): Promise<bigint[]> {
  if (changes.length === 0) return [];
  const accountId = changes[0]!.accountId;
  // One account per call: the seqs come from ONE counter, so a mixed list would silently
  // stamp another account's rows with this account's sequence.
  for (const c of changes) {
    if (c.accountId !== accountId) throw new Error("recordChanges: every change must name the same account");
  }
  const seqs = await allocateSeqRange(tx, accountId, changes.length, mustBeLive);
  const rows = changes.map((c, i) => ({
    accountId,
    seq: seqs[i]!,
    entityType: c.entityType,
    entityId: c.entityId,
    op: c.op,
    meta: c.meta ?? null,
  }));
  // One statement per chunk, because a bind list has a ceiling: each row binds SIX parameters and
  // PostgreSQL allows 65 535 per statement, so 10 923 rows is the wall — past it the INSERT
  // errors outright. It became reachable when a mailbox removal started closing every pending
  // appointment in one transaction; there the failure rolls back the tombstone AND the credential
  // delete identically on every retry, so the mailbox becomes impossible to remove, and the batch
  // size is a property of the account's data. The chunk sits well under the ceiling so a future
  // column does not silently move the wall. Seqs are allocated ONCE above and sliced here, so
  // rows keep their reserved numbers whatever the chunking does, and the single NOTIFY below
  // still names the highest.
  for (let i = 0; i < rows.length; i += CHANGE_INSERT_CHUNK) {
    await tx.insert(changeLog).values(rows.slice(i, i + CHANGE_INSERT_CHUNK));
  }
  // The wake, INSIDE the transaction — Postgres queues it and delivers at COMMIT, so a listener
  // is never woken for a row that rolled back, and never before the row it names is readable.
  // One notification per batch (the highest seq), account id + seq only: see
  // {@link CHANGE_LOG_CHANNEL} for the channel design and why no content may ever ride here.
  await dialect(tx).notify(
    tx, CHANGE_LOG_CHANNEL, changeWakePayload(accountId, seqs[seqs.length - 1]!, seqs[0]!),
  );
  return seqs;
}

/**
 * THE ONE DOOR FOR A RULE WHOSE STATE MOVED.
 *
 * `rule` is a synced entity, so a client shows the rule it was last told about; a writer that
 * moves the state without appending here leaves it showing the old one for ever, with nothing
 * wrong at the write and nothing later to correct it. Four writers were in that state, which is
 * why this is a door — `rule-state-delta-census` refuses a write site that does not call it.
 * `ruleIds` are the rows a `.returning()` says ACTUALLY changed, never the rows asked about.
 * {@link LedgerTx} is the requirement: the delta and the row commit together or neither does.
 */
/**
 * The same delta as a ROW, for the one writer that cannot append on the spot: the profile import
 * builds ONE ordered batch across every entity kind it restores, and splitting the rule rows out
 * of it would give the client the rules at seqs interleaved with nothing else — a half-applied
 * import between two polls. Same door, same shape; only the append is the caller's.
 */
export function ruleDelta(accountId: string, ruleId: string, op: ChangeOp): ChangeInput {
  return { accountId, entityType: "rule", entityId: ruleId, op, meta: null };
}

export async function recordRuleDelta(
  tx: LedgerTx, accountId: string, ruleIds: readonly string[], op: ChangeOp,
): Promise<bigint[]> {
  return recordChanges(tx, ruleIds.map((entityId) => ({
    accountId, entityType: "rule" as const, entityId, op, meta: null,
  })));
}

/**
 * THE CALENDAR'S KINDS AS A VALUE, proven against the wire's union: a kind added there does not
 * compile here until it is listed, and a word listed here that the union lacks does not either.
 */
export const CALENDAR_RECORD_KINDS = [
  "calendar_connection", "calendar", "calendar_event", "calendar_suggestion",
] as const satisfies readonly CalendarRecordKind[];
type _CalendarKindsComplete = Assert<Complete<CalendarRecordKind, typeof CALENDAR_RECORD_KINDS>>;

const CALENDAR_KIND_SET: ReadonlySet<string> = new Set(CALENDAR_RECORD_KINDS);

/** Is `kind` one of the calendar's? What the feed's reader asks of every row it is about to build. */
export function isCalendarRecordKind(kind: string): kind is CalendarRecordKind {
  return CALENDAR_KIND_SET.has(kind);
}

/**
 * How many calendar changes one transaction may record. A calendar's first read is written in
 * pages, each its own transaction, because every change holds the account's counter row until
 * commit and the person's mail waits on that row meanwhile. A first value: the sync's own readings
 * settle it.
 */
export const CALENDAR_CHANGES_PER_TRANSACTION = 200;

/** One calendar change, as a writer names it. */
export interface CalendarChange {
  readonly kind: CalendarRecordKind;
  readonly id: string;
  readonly op: ChangeOp;
}

/** Why {@link recordCalendarChanges} refused: no change was recorded and nothing of the caller's commits. */
export class CalendarChangeRefused extends Error {
  constructor(readonly reason: "too_many" | "not_fenced") {
    super(reason === "too_many"
      ? `recordCalendarChanges: more than ${CALENDAR_CHANGES_PER_TRANSACTION} changes in one transaction; write the read in pages`
      : "recordCalendarChanges: the transaction did not take the account's erasure fence first");
    this.name = "CalendarChangeRefused";
  }
}

/** The same delta as a ROW, for a writer that appends one ordered batch across kinds itself. */
export function calendarDelta(accountId: string, kind: CalendarRecordKind, id: string, op: ChangeOp): ChangeInput {
  return { accountId, entityType: kind, entityId: id, op, meta: null };
}

/**
 * THE ONE DOOR FOR A CALENDAR ROW THAT MOVED.
 *
 * Inside the write's own transaction, which took the account's erasure fence first (`withAccountTx`
 * or `fencedAccountWrite`): a page that started before an erasure must not bring rows back after
 * it. The last statement of that transaction, so the counter row is held for the shortest time. A
 * removal records a delete for EVERY record it removes, children first (events, then calendars,
 * then the connection): a device that applies pages twice or out of order converges by each
 * record's own tombstone, and its cascade under a connection or a calendar is a second net only.
 */
export async function recordCalendarChanges(
  tx: LedgerTx, accountId: string, changes: readonly CalendarChange[],
): Promise<bigint[]> {
  if (changes.length > CALENDAR_CHANGES_PER_TRANSACTION) throw new CalendarChangeRefused("too_many");
  if (fencedAccountOf(tx) !== accountId) throw new CalendarChangeRefused("not_fenced");
  return recordChanges(tx, changes.map((c) => calendarDelta(accountId, c.kind, c.id, c.op)));
}

/**
 * THE ONE DOOR FOR A MAILBOX WHOSE MAIL IS GONE — see the `"mailbox"` member of {@link
 * EntityType} for what the row means and which two acts may write it.
 *
 * A door rather than an inline `recordChange`, for the reason `recordRuleDelta` is one: the two
 * writers are in different packages (the standalone install's wipe and the hosted erasure's
 * sweep) and a second spelling is a second place to get the op or the entity id wrong — and the
 * op is the whole contract here, since only `"delete"` short-circuits before materialization.
 */
export async function recordMailboxRemoved(
  tx: LedgerTx, accountId: string, mailboxId: string,
): Promise<bigint> {
  return recordChange(tx, {
    accountId, entityType: "mailbox", entityId: mailboxId, op: "delete", meta: null,
  });
}

/**
 * THE ONE DOOR FOR A MAILBOX WHOSE PRESENTED ARRANGEMENT MOVED — the mirrored document was
 * written or discarded, or the role that decides whether it is served flipped. Inside the write's
 * own transaction ({@link LedgerTx}): a row without its change leaves every other surface showing
 * the old arrangement until its next full boot.
 */
export async function recordMailboxProfileChange(
  tx: LedgerTx, accountId: string, mailboxId: string,
): Promise<bigint> {
  return recordChange(tx, {
    accountId, entityType: "mailbox_profile", entityId: mailboxId, op: "update", meta: null,
  });
}

/**
 * The consent stamp's row held and left where it stands, for a writer that moves it only when its
 * write changes what `GET /consent` answers ({@link moveSettingsStamp} then). First in its
 * transaction after the account fence, before the rule-key lock and any mailbox row, as the move
 * would be. A worker still checking its lease must leave an absent row absent. In that case
 * the exclusive account fence holds off the first settings insert until the group finishes.
 */
export async function lockSettingsStamp(
  tx: LedgerTx,
  accountId: string,
  now: Date,
  mode: "ensure" | "existing" = "ensure",
): Promise<void> {
  const t = tx as unknown as Tx;
  const d = dialect(t);
  if (mode === "existing") await fenceSettingsGap(t, d, accountId);
  else await fenceErased(t, d, { accountId });
  // The strength the move's own update would take, so nothing it admits waits on this.
  const row = () =>
    d.forUpdate(
      t
        .select({ accountId: accountSettings.accountId })
        .from(accountSettings)
        .where(eq(accountSettings.accountId, accountId))
        .limit(1),
      { mode: "no key update" },
    );
  if ((await row()).length > 0 || mode === "existing") return;
  await t.insert(accountSettings).values({ accountId, updatedAt: now }).onConflictDoNothing();
  await row();
}

/**
 * The consent stamp moved, for a writer outside the consent service whose write `GET /consent`
 * answers. First in its transaction after the account fence, before the rule-key lock and any
 * mailbox row (or after {@link lockSettingsStamp} took the row there); its row lock holds every
 * consent writer off until the caller commits.
 */
export async function moveSettingsStamp(tx: LedgerTx, accountId: string, now: Date): Promise<void> {
  await fenceErased(tx as unknown as Tx, dialect(tx as unknown as Tx), { accountId });
  await (tx as unknown as Tx).insert(accountSettings).values({ accountId, updatedAt: now })
    .onConflictDoUpdate({ target: accountSettings.accountId, set: { updatedAt: now } });
}

/** Both ends of an account's retained change log. Both `null` ⇔ the log is empty and unpruned. */
export interface SeqBounds {
  /** The lowest retained seq — the floor a resuming cursor must not have fallen below. */
  min: bigint | null;
  /** The highest committed seq — the ceiling no legitimate cursor can be above. Never below
   *  `prunedThrough`: the floor is a committed seq, so a log whose newest row an earlier prune
   *  deleted still reads its floor here, and a cursor at the floor is caught up. */
  max: bigint | null;
  /**
   * The explicit retention floor (`account_sync_state.pruned_through_seq`, mail 0122): every seq
   * at or below it may have been COMPACTED by the retention pass (`retention.ts`), so a cursor
   * BELOW it cannot replay exactly — the deleted rows include tombstones — and is 410'd. NOT
   * derivable from `min`: compaction retains each live entity's first row below the floor, so
   * `min` stays low while the gap above it is real. 0 ⇔ nothing pruned (or no counter row).
   */
  prunedThrough: bigint;
}

/**
 * The horizons of an account's change log, from ONE statement. `SyncService.getChanges` needs
 * them on every resuming request: a cursor below `prunedThrough` (or `min`) names changes that
 * no longer exist, above `max` changes that never existed — both unrecoverable, both 410, the
 * client re-snapshots; one read, so the three cannot disagree about a cursor. No transaction,
 * no lock: deletes here are the retention pass and account erasure only, and the pass raises
 * `prunedThrough` BEFORE deleting and never touches a row above it — `max` never falls, both
 * floors only rise, so a race turns an empty 200 into a 410 a poll earlier, never a gap.
 */
export async function seqBounds(tx: Tx, accountId: string): Promise<SeqBounds> {
  const rows = await tx
    .select({
      min: sql<string | null>`min(${changeLog.seq})`,
      max: sql<string | null>`max(${changeLog.seq})`,
      // A scalar subquery on the counter row's PK — the same read, one round trip. NULL when the
      // account has no counter row, which also means it has no log.
      prunedThrough: sql<string | null>`(select ${accountSyncState.prunedThroughSeq} from ${accountSyncState} where ${accountSyncState.accountId} = ${accountId})`,
    })
    .from(changeLog)
    .where(eq(changeLog.accountId, accountId));
  const row = rows[0];
  const max = row?.max == null ? null : BigInt(row.max);
  const prunedThrough = row?.prunedThrough == null ? 0n : BigInt(row.prunedThrough);
  return {
    min: row?.min == null ? null : BigInt(row.min),
    // The heal for a log already pruned below its floor: read, not migrated. Done here, not in
    // SQL, because this read runs on the device's sqlite store too.
    max: prunedThrough > 0n && (max === null || max < prunedThrough) ? prunedThrough : max,
    prunedThrough,
  };
}

/**
 * The lowest `seq` still retained in the change log for an account, or `null`
 * when the log is empty. SyncService uses this to detect a cursor that has
 * fallen behind the retention horizon (→ 410 cursor_expired).
 *
 * Delegates to {@link seqBounds} so there is ONE query behind both horizons; a second copy of
 * the aggregate is a second place for the account predicate to be got wrong.
 */
export async function minRetainedSeq(tx: Tx, accountId: string): Promise<bigint | null> {
  return (await seqBounds(tx, accountId)).min;
}

/**
 * The retention floor alone — the one-row read the BOOTSTRAP path needs (mail 0122). `seqBounds`
 * carries it for resuming cursors, but a `since=0` replay skips the aggregate and still has to
 * TAG the sub-floor page cursors it hands out (`SyncService.getChanges`), so this is the counter
 * row's PK lookup and nothing else. 0 ⇔ nothing pruned, or no counter row (which means no log).
 */
export async function prunedThroughSeq(tx: Tx, accountId: string): Promise<bigint> {
  // No `::text` cast: this read runs on BOTH stores (the sqlite device runs the same service),
  // and the raw value is normalized through `BigInt` like `seqBounds`' aggregates are.
  const rows = await tx
    .select({ f: sql<string | number | null>`${accountSyncState.prunedThroughSeq}` })
    .from(accountSyncState)
    .where(eq(accountSyncState.accountId, accountId));
  const f = rows[0]?.f;
  return f == null ? 0n : BigInt(f);
}
