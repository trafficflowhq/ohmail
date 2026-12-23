import { and, asc, eq, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { accounts, messages, readDrainCursor, writeDrainCursor, type ReleaseOutcome, type Tx } from "@trafficflow/db";
import { releaseAcceptedErasure, resumeAccountErasure, type ErasureSlice } from "@trafficflow/db/account-erasure";
import type { ThrottleKeys } from "@trafficflow/db/auth-throttle-keys";
import type { Logger } from "@trafficflow/core/mail";

const ACCOUNTS_PER_ROUND = 10;
/**
 * Short enough that a statement waiting for the slice's connection or locks waits under a second.
 * Pages of one size end on time over a slow table and a fast one alike.
 */
const SLICE: ErasureSlice = { page: 100, rows: 10_000, ms: 400 };
/** A slice longer than this says the database is busy: a longer rest, and smaller pages from there on. */
const SLOW_MS = 1_000;
const SLOW_REST = 4;
const PAGE_MIN = 10;
/** How often a rest asks whether the worker is stopping. */
const REST_STEP_MS = 200;
const REPORT_EVERY_MS = 60_000;

/** What the turn carries from one slice to the next, in this process only. */
export interface ErasureMemory {
  /** Rows a page takes now, by how long the last slice was. */
  page: number;
  /** Letters each owed account had, erased ones included, so they are counted once. */
  letters: Map<string, number>;
}

export const erasureMemory = (): ErasureMemory => ({ page: SLICE.page, letters: new Map() });

/** Mail goes first: rest as long as the work took, so it has at most half the time, and a fifth when slow. */
async function rest(workedMs: number, stopped: (() => boolean) | undefined): Promise<void> {
  const until = Date.now() + workedMs * (workedMs > SLOW_MS ? SLOW_REST : 1);
  for (let left = until - Date.now(); left > 0 && !stopped?.(); left = until - Date.now()) {
    await new Promise((done) => setTimeout(done, Math.min(REST_STEP_MS, left)));
  }
}

/** The page for the next slice: one that would have taken half a second, back to full size in steps. */
function nextPage(page: number, sliceMs: number): number {
  if (sliceMs > SLOW_MS) return Math.max(PAGE_MIN, Math.floor((page * 500) / sliceMs));
  return sliceMs < 500 ? Math.min(SLICE.page, page * 2) : page;
}

/**
 * One slice for each owed account, from the saved position. Answers whether another round may find
 * more: false once nothing is owed, or when no slice of the round succeeded.
 */
export async function accountErasurePass(db: Tx, log: Logger, opts: {
  now: () => Date;
  forAccount: (id: string) => Tx;
  shard?: SQL | undefined;
  shardKey: string;
  release?: ((accountId: string, options?: { requestedErasure: boolean }) => Promise<ReleaseOutcome>) | undefined;
  throttleKeys?: ThrottleKeys | undefined;
  /** The runner's hook: a failed account is skipped for this tick, and the runner still hears of it. */
  noteFault?: ((err: unknown) => void) | undefined;
  /** Asked between accounts and during a rest: true ends the round. */
  stopped?: (() => boolean) | undefined;
  memory?: ErasureMemory | undefined;
}): Promise<boolean> {
  const memory = opts.memory ?? erasureMemory();
  let worked = false;
  const key = "account_erasure:" + opts.shardKey;
  const after = await readDrainCursor(db, key);
  const now = opts.now().toISOString();
  const progress = accounts.erasureProgress;
  const dataDue = sql<boolean>`${progress}->>'complete' = 'false'`;
  const billingDue = opts.release ? sql<boolean>`(${progress} is null or (
    ${progress}->>'billing' in ('pending', 'cancel_failed')
    and coalesce(${progress}->>'billingRetryAt', '') <= ${now}
    and coalesce(${progress}->>'billingLease', '') <= ${now}
  ))` : sql<boolean>`false`;
  const owed = await db.select({ id: accounts.id, at: accounts.erasedAt, dataDue, billingDue })
    .from(accounts).where(and(
      isNotNull(accounts.erasedAt), opts.shard, or(dataDue, billingDue),
      after === null ? undefined : sql`(${accounts.erasedAt}, ${accounts.id})
        > (${after.at.toISOString()}::timestamptz, ${after.messageId}::uuid)`,
    )).orderBy(asc(accounts.erasedAt), asc(accounts.id)).limit(ACCOUNTS_PER_ROUND);
  for (const { id, at, dataDue, billingDue } of owed) {
    if (opts.stopped?.()) return false;
    const ctx = { accountId: id, db: opts.forAccount(id), now: opts.now };
    if (dataDue) {
      const started = Date.now();
      try {
        const receipt = await resumeAccountErasure(ctx,
          {
            slice: { ...SLICE, page: memory.page }, ...(opts.throttleKeys ? { throttleKeys: opts.throttleKeys } : {}),
            // Something still writes for an erased account: the table says where to look for it.
            onAgain: (table) => log.warn("account_erasure_step_again", { table }),
          });
        worked = true;
        if (receipt) log.info("account_erasure_complete", { ...receipt });
      } catch (err) {
        opts.noteFault?.(err);
        log.error("account_erasure_slice_failed", { accountId: id, err });
      }
      // A failed slice counts too: one that ran into a time limit is tried again with a smaller page.
      const tookMs = Date.now() - started;
      memory.page = nextPage(memory.page, tookMs);
      await rest(tookMs, opts.stopped);
    }
    if (billingDue) {
      try {
        if (await releaseAcceptedErasure(ctx, opts.release) === "cancel_failed") {
          log.warn("account_erasure_billing_pending", { accountId: id });
        }
      } catch (err) {
        opts.noteFault?.(err);
        log.error("account_erasure_release_record_failed", { accountId: id, err });
      }
    }
    await writeDrainCursor(db, key, { at: at!, messageId: id }, opts.now());
  }
  if (owed.length < ACCOUNTS_PER_ROUND && after !== null) await writeDrainCursor(db, key, null, opts.now());
  // A round that started behind the first account may have passed over one that is still owed.
  return worked || after !== null;
}

/** What is still to erase, in counts: `/health` and the progress line. */
export interface ErasureBacklog {
  accounts: number;
  oldestSeconds: number;
  /** Letters those accounts still have. */
  remaining: number;
}

export async function accountErasureBacklog(db: Tx, opts: {
  now: () => Date; forAccount: (id: string) => Tx; shard?: SQL | undefined; memory?: ErasureMemory | undefined;
}): Promise<ErasureBacklog | null> {
  const letters = opts.memory?.letters ?? new Map<string, number>();
  const owed = await db.select({
    id: accounts.id, at: accounts.erasedAt,
    gone: sql<number>`coalesce((${accounts.erasureProgress}->'deleted'->>'messages')::int, 0)`,
  }).from(accounts).where(and(
    isNotNull(accounts.erasedAt), opts.shard, sql`${accounts.erasureProgress}->>'complete' = 'false'`,
  )).orderBy(asc(accounts.erasedAt));
  if (owed.length === 0) return null;
  let remaining = 0;
  for (const { id, gone } of owed) {
    let had = letters.get(id);
    if (had === undefined) {
      const [row] = await opts.forAccount(id).select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(messages).where(eq(messages.accountId, id));
      had = (row?.n ?? 0) + gone;
      letters.set(id, had);
    }
    remaining += had - gone;
  }
  return { accounts: owed.length, remaining, oldestSeconds: Math.round((opts.now().getTime() - owed[0]!.at!.getTime()) / 1000) };
}

export interface AccountErasures {
  /** Start the rounds, unless they are running. */
  kick(): void;
  /** Resolves once no slice is in flight. */
  settled(): Promise<void>;
  /** The last reading, from memory; null when nothing is owed. */
  backlog(): ErasureBacklog | null;
}

/**
 * THE ERASURES' OWN TURN, beside the queue that carries the mail: once per housekeeping round, one
 * slice a time, a large account took weeks. Rounds follow each other until nothing is owed, so no
 * mailbox waits for them and they wait for no mailbox. The account's row holds the position, so a
 * stop at any point loses at most the slice in flight.
 */
export function startAccountErasures(opts: {
  /** One round, its faults handled; see {@link accountErasurePass}. */
  round: () => Promise<boolean>;
  /** Null for nothing owed, undefined when it could not be read. */
  read: () => Promise<ErasureBacklog | null | undefined>;
  stopped: () => boolean;
  log: Logger;
}): AccountErasures {
  let running: Promise<void> | null = null;
  let backlog: ErasureBacklog | null = null;
  let readAt = 0;
  async function report(): Promise<void> {
    readAt = Date.now();
    const reading = await opts.read();
    await rest(Date.now() - readAt, opts.stopped);
    if (reading === undefined) return;
    backlog = reading;
    if (backlog) opts.log.info("account_erasure_progress", { ...backlog });
  }
  async function run(): Promise<void> {
    do {
      if (Date.now() - readAt >= REPORT_EVERY_MS) await report();
    } while (!opts.stopped() && await opts.round());
    if (backlog && !opts.stopped()) await report();
  }
  return {
    kick() { running ??= run().finally(() => { running = null; }); },
    async settled() { await running; },
    backlog: () => backlog,
  };
}
