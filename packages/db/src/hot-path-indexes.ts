import { THREAD_REPAIR_INDEXES } from "./thread-repair-indexes.js";
import { sql } from "drizzle-orm";
import {
  ARRIVAL_ORDER_INDEX_DDL, MAILBOXES_ACCOUNT_PREBUILD_SPEC, SENDER_DATE_PREBUILD_SPEC,
} from "./search-setup.js";
import {
  ensureConcurrentIndexes, type ConcurrentIndexSpec, type SessionExecutor,
} from "./concurrent-index.js";

/**
 * The hot-path indexes, built CONCURRENTLY outside the migrator — `concurrent-index.ts` owns the
 * how, this file owns the WHICH. Most are built at any size: the profile-import "already resolved?"
 * probe on `audit_log`, the storage-eviction victim read and the newest-first list walk on
 * `messages` (each a Sort without its index), the two retention prunes' age keys, the Screener
 * auto-apply held page on `folder_state` and the identity backfill's never-checked rows. Each was
 * measured scanning with `EXPLAIN` but the last, which serves a pass that did not exist before it.
 */

/**
 * THE DEFERRAL RULE, AS A NUMBER: an index lands only where the planner would actually use one,
 * and it will not use one on a table this small. Measured on this tip against the stuck-send
 * read's own predicate: the planner DECLINED the partial index at 50, 100 and 200 rows and chose
 * an Index Only Scan from 400 up, so a thousand is past the crossover with room and below any
 * size that would surprise somebody. Deferral used to be a sentence in a commit body, which is
 * why the two indexes it deferred were still deferred when the tables had moved on.
 */
export const DEFERRED_INDEX_MIN_ROWS = 1000;

// Background maintenance reads. Compaction walks by the account's sequence key and probes each
// candidate's entity.
const MAINTENANCE_INDEX_SPECS: readonly ConcurrentIndexSpec[] = [
  ...THREAD_REPAIR_INDEXES,
  {
    name: "change_log_account_entity_seq_idx",
    table: "change_log",
    ddl: sql`create index concurrently if not exists "change_log_account_entity_seq_idx"
      on public.change_log using btree ("account_id","entity_type","entity_id","seq")`,
  },
  {
    name: "change_log_account_entity_deleted_idx",
    table: "change_log",
    ddl: sql`create index concurrently if not exists "change_log_account_entity_deleted_idx"
      on public.change_log using btree ("account_id","entity_type","entity_id","seq") where "op" = 'delete'`,
  },
  {
    // The thread repair pages by a short key and probes it for exact-subject matches.
    name: "threads_account_subject_key_idx",
    table: "threads",
    ddl: sql`create index concurrently if not exists "threads_account_subject_key_idx"
      on public.threads using btree ("account_id",(left("subject", 64)),(md5("subject")),"id")`,
  },
];

export const MAINTENANCE_INDEXES = MAINTENANCE_INDEX_SPECS.map((spec) => spec.name);

export const HOT_PATH_INDEX_SPECS: readonly ConcurrentIndexSpec[] = [
  {
    name: "audit_log_account_action_idx",
    table: "audit_log",
    ddl: sql`create index concurrently if not exists "audit_log_account_action_idx"
      on public.audit_log using btree ("account_id","action")`,
  },
  {
    // THE TWO RETENTION PRUNES' AGE KEYS, here rather than in a journal: a plain `CREATE INDEX`
    // write-blocks a growth table for the whole build and CONCURRENTLY cannot run inside the
    // migrator's transaction (25001) — the rule `migration-lock-cost.test.ts` enforces over both
    // journals. Unconditional, both of them: a table that only ever grows is not the "might stay
    // small" case the deferral protects. `retention.ts` deletes audit_log by `created_at`…
    name: "audit_log_created_at_idx",
    table: "audit_log",
    ddl: sql`create index concurrently if not exists "audit_log_created_at_idx"
      on public.audit_log using btree ("created_at")`,
  },
  {
    // …and the login ledger by `at`. Neither `(user_id, at)` nor the reuse partial serves a bare
    // age range. The cloud half lives in the same database; on one that has no `auth_events` yet
    // the table probe defers it, like any other spec.
    name: "auth_events_at_idx",
    table: "auth_events",
    ddl: sql`create index concurrently if not exists "auth_events_at_idx"
      on public.auth_events using btree ("at")`,
  },
  {
    // `coalesce(date, created_at)` is the eviction order's own expression, so the index carries
    // the expression rather than the columns — a btree on `(date, id)` cannot serve a sort whose
    // key is the coalesce.
    name: "messages_account_date_order_idx",
    table: "messages",
    ddl: sql`create index concurrently if not exists "messages_account_date_order_idx"
      on public.messages using btree ("account_id",(coalesce("date","created_at")),"id")`,
  },
  {
    // THE HEADER-DATE ORDER — `date desc nulls last, id desc` within one account. Every list page
    // walked it until mail 0139 moved them to the arrival key (the spec below); search's History
    // walk still does (`search-service.ts`, the History keyset). `nulls last` is spelled here
    // because it is NOT free: an index declared `date desc` is NULLS FIRST, and the planner then
    // reads rows FROM it and sorts them anyway — measured, plan kept the Sort. PARTIAL on
    // `deleted_at is null`, which its readers carry verbatim: tombstones accumulate for ever (the
    // expunge reaper only stamps) while the living set is what every page walks. Unconditional:
    // `messages` is the one table a deployment grows past any ceiling in its first sync.
    name: "messages_account_msg_order_idx",
    table: "messages",
    ddl: sql`create index concurrently if not exists "messages_account_msg_order_idx"
      on public.messages using btree ("account_id","date" desc nulls last,"id" desc)
      where "deleted_at" is null`,
  },
  {
    // THE ROWS HELD AT THE SCREENER BY US, by letter: what a Screener decision, the correspondent
    // retro pass and the tidy read for one account. PARTIAL on those literals, so it holds only the
    // held rows; `folder_state` is a growth table, hence here and not in a journal. Its floor-keyed
    // twin (`folder_state_screener_held_floor_idx`) served the retired auto-apply pass; mail 0200
    // drops it and 0201 the column it was keyed on.
    name: "folder_state_screener_held_idx",
    table: "folder_state",
    ddl: sql`create index concurrently if not exists "folder_state_screener_held_idx"
      on public.folder_state using btree ("message_id")
      where "desired_folder" = 'ohmail/Screener' and "last_set_by" = 'us'`,
  },
  {
    // THE READING ORDER since mail 0171 — `key desc, id desc` over `Dialect.arrivalKey`, which is
    // `msgOrder` in message-service.ts, the snapshot walk and History. PARTIAL like the header-date
    // order above; unconditional for the same reason. The DDL is shared with the pre-migration
    // build. Mail 0200 dropped `messages_account_arrival_order_idx`, which it replaced.
    name: "messages_account_arrival_key_idx",
    table: "messages",
    ddl: ARRIVAL_ORDER_INDEX_DDL,
  },
  // THE SCREENER CUTLINE PROBE (mail 0157): a held sender's mail dated by the cutline's own key.
  SENDER_DATE_PREBUILD_SPEC,
  // THE MAILBOX LIST READ (mail 0161): the caller's mailboxes by account. The mailbox poll's
  // outstanding filings and the two reconcile queues (mail 0160, 0181) are not here any more: mail
  // 0201 builds all three itself, on `account_id`.
  MAILBOXES_ACCOUNT_PREBUILD_SPEC,
  {
    // THE IDENTITY BACKFILL'S NEVER-CHECKED ROWS (mail 0148), by account then id. Every row is NULL
    // when the column lands, so the build is a pass over all of `messages`: here, CONCURRENTLY,
    // never inside the journal's transaction. The device store builds its twin in its own 0148.
    name: "messages_sender_check_owed_idx",
    table: "messages",
    requiresColumn: "sender_check",
    ddl: sql`create index concurrently if not exists "messages_sender_check_owed_idx"
      on public.messages using btree ("account_id","id") where "sender_check" is null`,
  },
  {
    // THE DEFERRED ONE, and the deferral is now a condition rather than a note: it builds itself
    // the first time setup runs against a deployment whose table has crossed
    // {@link DEFERRED_INDEX_MIN_ROWS}. PARTIAL on the alert's own predicate — `status = 'pending'`
    // holds only in-flight sends, so the index stays small however large the table grows.
    // Its twin from the same measurement, `billing_events(status)`, is gone: cloud 0032 dropped
    // the table with the billing plane.
    name: "outbound_sends_pending_created_idx",
    table: "outbound_sends",
    minRows: DEFERRED_INDEX_MIN_ROWS,
    ddl: sql`create index concurrently if not exists "outbound_sends_pending_created_idx"
      on public.outbound_sends using btree ("created_at") where "status" = 'pending'`,
  },
];

/**
 * The names, DERIVED from the specs so the two lists cannot drift — the setup command verifies
 * these, and a name added to the spec table but not to a verify list is the shape that made an
 * unverified index possible. Unconditional ones are verified fail-closed; a DEFERRED one is
 * verified only against its own reason (present, or its table still under the ceiling).
 */
export const HOT_PATH_INDEXES: readonly string[] =
  HOT_PATH_INDEX_SPECS.filter((s) => s.minRows === undefined).map((s) => s.name);

export const DEFERRED_HOT_PATH_INDEXES: readonly { name: string; table: string; minRows: number }[] =
  HOT_PATH_INDEX_SPECS.filter((s) => s.minRows !== undefined)
    .map((s) => ({ name: s.name, table: s.table, minRows: s.minRows! }));

/**
 * Idempotent, and safe to run against a database at any migration position. `concurrently: false`
 * is for a database nothing else writes to while it builds (a test's); see `ensureSearchExtensions`.
 */
export async function ensureHotPathIndexes(
  db: SessionExecutor, opts: { log?: (msg: string) => void; concurrently?: boolean } = {},
): Promise<void> {
  await ensureConcurrentIndexes(db, HOT_PATH_INDEX_SPECS, {
    label: "the hot-path index build",
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.concurrently === false ? { concurrently: false } : {}),
  });
}

/** Build the maintenance lookups before the hosted worker walks accumulated history. */
export async function ensureMaintenanceIndexes(
  db: SessionExecutor, opts: { log?: (msg: string) => void; concurrently?: boolean } = {},
): Promise<void> {
  await ensureConcurrentIndexes(db, MAINTENANCE_INDEX_SPECS, {
    ...opts, label: "the maintenance index build",
  });
}
