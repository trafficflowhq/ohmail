import { and, eq, isNotNull, isNull } from "drizzle-orm";
import {
  AccountErasedError, accountStorage, evictOldestBodies, fencedAccountWrite, mailboxes, recomputeAccountStorage,
  EVICT_BATCH_BODIES, EVICT_HIGH_WATER_RATIO, EVICT_LOW_WATER_RATIO,
  type AccountRecount, type Tx,
} from "@trafficflow/db";
import { UNMETERED_STORAGE_CAP, type Logger, type StorageCap } from "@trafficflow/core/mail";
import { dialect } from "@trafficflow/db/dialect";
import { DatabaseFaultError } from "./dead-letter.js";

/**
 * THE ROLLING-WINDOW TRIM — the background half of the at-cap behaviour ratified 2026-08-21. When an
 * account's counted stored-body bytes reach {@link EVICT_HIGH_WATER_RATIO} of its cap, this husks its
 * OLDEST stored bodies (headers kept, content emptied, `withheld_reason = 'storage_cap'`) down to
 * {@link EVICT_LOW_WATER_RATIO}, so ingest almost always finds headroom ("old mail's copy quietly gives
 * way", never "new mail stops being stored"); IMAP originals are untouched. The band is hysteresis
 * (trimming to the cap would re-arm on the next message); `reserveBodyBytesEvicting` covers the burst
 * between cycles. {@link EVICT_ROUNDS_PER_CYCLE} transactions of {@link EVICT_BATCH_BODIES} bodies per
 * account per cycle, each locking the `account_storage` row FIRST (`packages/db/src/storage.ts` order), in
 * the serial per-account section. An UNBOUNDED cap is never trimmed (no ceiling to keep under). */
export const EVICT_ROUNDS_PER_CYCLE = 4;

/**
 * How old a counter's last check against the stored letters may be, once the account is in the trim's
 * band ({@link EVICT_LOW_WATER_RATIO} of its cap or more), before the pass checks it again — in its own
 * transaction, before it decides to trim, so bytes no letter holds never cost a kept letter its text.
 */
export const STORAGE_RECOUNT_EVERY_MS = 24 * 60 * 60 * 1000;

export interface StorageEvictResult {
  /** Whether the account was over its high-water mark at all. */
  ran: boolean;
  evicted: number;
  freedBytes: number;
  /** `true` ⇒ the per-cycle round bound stopped the trim short; the next cycle resumes. */
  capped: boolean;
  /** A "Remove and erase" is still sweeping: its bytes are on the counter, so no trim yet. */
  waitsForErasure?: boolean;
}

interface StorageEvictOptions {
  accountId: string; log?: Logger; storageCap: (accountId: string) => Promise<StorageCap>;
  preserveStoredBodies?: boolean;
  /** Names a database call as the database's; the cap above is a remote's and is never wrapped. */
  dbCall?: <T>(op: string, fn: () => Promise<T>) => Promise<T>;
}

/** A mailbox of the account with a stamp but no finished sweep: the bytes to erase are still counted. */
const erasingIn = (h: Tx, accountId: string) => h.select({ id: mailboxes.id }).from(mailboxes)
  .where(and(eq(mailboxes.accountId, accountId), isNotNull(mailboxes.erasedAt), isNull(mailboxes.erasureDoneAt)))
  .limit(1);

/** An account deleted while the pass asked its cap has nothing to trim, and gets no counter back. */
export async function storageEvictPass(db: Tx, opts: StorageEvictOptions, now: Date): Promise<StorageEvictResult> {
  try {
    return await trim(db, opts, now);
  } catch (err) {
    // The worker's `dbCall` names every throw as the database's; the refusal is its cause.
    if (!((err instanceof DatabaseFaultError ? err.cause : err) instanceof AccountErasedError)) throw err;
    return { ran: false, evicted: 0, freedBytes: 0, capped: false };
  }
}

async function trim(db: Tx, opts: StorageEvictOptions, now: Date): Promise<StorageEvictResult> {
  const { accountId } = opts;
  const dbCall = opts.dbCall ?? (<T>(_op: string, fn: () => Promise<T>): Promise<T> => fn());
  // Resolved OUTSIDE any transaction: the answer may be a network hop to whoever operates
  // metering, and one taken inside a transaction holds its connection across that hop.
  const resolved = await opts.storageCap(accountId);
  const cap = resolved === UNMETERED_STORAGE_CAP ? null : resolved;
  if (cap === null || cap <= 0) return { ran: false, evicted: 0, freedBytes: 0, capped: false };

  const [counter] = await dbCall("storageEvict.usage", () => db
    .select({ bytes: accountStorage.bytes, recountedAt: accountStorage.recountedAt })
    .from(accountStorage).where(eq(accountStorage.accountId, accountId)).limit(1));
  let used = Number(counter?.bytes ?? 0);
  /** One check against the stored letters, its own transaction; a counter that had drifted says so. */
  const recount = async (): Promise<number> => {
    const r: AccountRecount = await dbCall("storageEvict.recount", () => fencedAccountWrite(db, { accountId }, async (tx) =>
      recomputeAccountStorage(tx, dialect(db), accountId, now)));
    if (r.drift !== 0) opts.log?.warn("storage_counter_drift", { accountId, drift: r.drift, bytes: r.bytes });
    return r.bytes;
  };
  // In the trim's band and not checked for a day: check first, so drift is never paid down with text.
  const checkedAt = counter?.recountedAt ?? null;
  const recountedNow = used >= cap * EVICT_LOW_WATER_RATIO
    && (checkedAt === null || now.getTime() - checkedAt.getTime() >= STORAGE_RECOUNT_EVERY_MS);
  if (recountedNow) used = await recount();
  if (opts.preserveStoredBodies || used < cap * EVICT_HIGH_WATER_RATIO) {
    return { ran: false, evicted: 0, freedBytes: 0, capped: false };
  }
  const erasing = await dbCall("storageEvict.erasing", () => erasingIn(db, accountId));
  if (erasing.length > 0) return { ran: false, evicted: 0, freedBytes: 0, capped: false, waitsForErasure: true };
  // An erase an older worker finished left its bytes on the counter: trim only against a recount.
  if (!recountedNow) {
    const erased = await dbCall("storageEvict.erased", () => db.select({ id: mailboxes.id }).from(mailboxes)
      .where(and(eq(mailboxes.accountId, accountId), isNotNull(mailboxes.erasureDoneAt))).limit(1));
    if (erased.length > 0 && await recount() < cap * EVICT_HIGH_WATER_RATIO) {
      return { ran: false, evicted: 0, freedBytes: 0, capped: false };
    }
  }

  const target = Math.floor(cap * EVICT_LOW_WATER_RATIO);
  let evicted = 0;
  let freedBytes = 0;
  let more = true;
  for (let round = 0; round < EVICT_ROUNDS_PER_CYCLE && more; round++) {
    const result = await dbCall("storageEvict.round", () =>
      fencedAccountWrite(db, { accountId }, async (tx) => {
        // Inside the fence on purpose: it holds the account's row and a removal needs that same
        // row, so no erasure can begin while the round runs — a late stamp evicts nothing here.
        if ((await erasingIn(tx, accountId)).length > 0) return null;
        return evictOldestBodies(tx, dialect(db), accountId,
          { targetBytes: target, maxBodies: EVICT_BATCH_BODIES });
      }));
    if (result === null) return { ran: evicted > 0, evicted, freedBytes, capped: false, waitsForErasure: true };
    evicted += result.evicted;
    freedBytes += result.freedBytes;
    more = result.more;
  }
  return { ran: true, evicted, freedBytes, capped: more };
}
