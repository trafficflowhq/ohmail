/**
 * ONE ACCOUNT'S CONNECTION, BY CONSTRUCTION. A pass is handed the pool opaque, turns it into a
 * handle for one account with {@link passDb} (which binds the account),
 * and opens every transaction of its turn through {@link inConnection}, which takes the store's
 * calendar writer's fence before the caller's statements run. Nothing else here can reach the pool:
 * a statement written outside these doors does not compile.
 *
 * The reads made before an account is bound are the roster's (`roster.ts`), of `cal_connections`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "@trafficflow/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { AccountErasedError, MailboxErasedError, bindDb, calCalendars, calConnections, calWrites, fencedAccountWrite, type LedgerTx, type Tx } from "@trafficflow/db";
import { CalendarConnectionGone, fencedConnectionWrite, sweepCalendarConnectionStep } from "@trafficflow/db/calendar";
import { dialect } from "@trafficflow/db/dialect";

const SLOT: unique symbol = Symbol("calendar slot");

interface Gated {
  readonly [SLOT]?: <T>(run: () => Promise<T>) => Promise<T>;
}

/** A waiting statement inherits the released slot before a newcomer can take it. */
function slots(limit: number, log?: Logger) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("invalid calendar pool size");
  const inside = new AsyncLocalStorage<boolean>();
  const waiting: Array<() => void> = [];
  let free = limit;
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (inside.getStore()) throw new Error("nested calendar pool entry");
    const began = Date.now();
    if (free > 0) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      const waitMs = Date.now() - began;
      if (waitMs > 50) log?.info("calendar_pool", { waitMs });
      return await inside.run(true, run);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

export function inCalendarSlot<T>(db: Gated, run: () => Promise<T>): Promise<T> {
  return db[SLOT] ? db[SLOT](run) : run();
}

const POOL: unique symbol = Symbol("calendar pool");
const BOUND: unique symbol = Symbol("calendar connection handle");
const CREDENTIAL: unique symbol = Symbol("calendar turn credential");
const READING: unique symbol = Symbol("calendar reading owner");

/** The worker's pool as the calendar's passes are handed it: no query can be written on it. */
export interface CalendarPool extends Gated {
  readonly [POOL]: Tx;
}

/** One account's handle for one turn. Only {@link inConnection} opens a transaction on it. */
export interface ConnectionDb extends Gated {
  readonly [BOUND]: Tx;
  readonly [CREDENTIAL]?: { readonly id: string; readonly current: (tx: Tx) => Promise<boolean> };
  readonly [READING]?: { readonly id: string; readonly current: (tx: Tx) => Promise<boolean> };
  readonly accountId: string;
}

/** A connection by both of its ids, which always come from one row. */
export interface ConnectionKey {
  readonly accountId: string;
  readonly id: string;
}

/** The statuses a pass works for. Any other (`reconnect`, `removing`, a newer word) is not dialled. */
export const LIVE_STATUSES: ReadonlySet<string> = new Set(["active", "failing"]);

/** The connection row as one transaction found it, under its lock. */
export interface HeldConnection {
  readonly provider: string;
  readonly status: "active" | "failing";
  readonly errorCode: string | null;
  readonly mailboxId: string | null;
  readonly serverUrl: string | null;
  readonly principal: string | null;
  readonly organizerAddresses: readonly string[] | null;
  readonly listToken: string | null;
  readonly lastSyncedAt: Date | null;
  readonly nextPollAt: Date | null;
}

/** The pool, made opaque. The worker's start file is its one maker. */
export function calendarPool(db: Tx, options: { slots?: number; log?: Logger } = {}): CalendarPool {
  return { [POOL]: db, ...(options.slots !== undefined && { [SLOT]: slots(options.slots, options.log) }) };
}

/** The roster's reads of `cal_connections`, and nothing else, take the pool itself. */
export function unboundPool(pool: CalendarPool): Tx {
  return pool[POOL];
}

/**
 * THE BINDER'S LINE. Every pass reaches the database for an account through this function and no
 * other: over the worker's pool, which is handed here as its view that names no account, the
 * handle it answers is bound to `accountId`, so every transaction of the turn names that account
 * first. `accountId` is a connection's own, from one roster row (`ConnectionKey`): never an id a
 * provider answered or a push carried. An id that is no account id is refused.
 *
 * Whatever store the pool is: the binder is asked every time, so no turn runs on a handle that
 * does not name its connection's account, and the writer's fence finds the account it is asked for.
 */
export function passDb(pool: CalendarPool, accountId: string): ConnectionDb {
  return { [SLOT]: pool[SLOT], [BOUND]: bindDb(pool[POOL], { account: accountId }), accountId };
}

/** An established CalDAV connection has saved calendars to recover. */
export async function hasSavedCalendars(pool: CalendarPool, key: ConnectionKey): Promise<boolean> {
  const [saved] = await inCalendarSlot(pool, async () =>
    passDb(pool, key.accountId)
      [BOUND].select({ id: calCalendars.id })
      .from(calCalendars)
      .where(and(eq(calCalendars.accountId, key.accountId), eq(calCalendars.connectionId, key.id)))
      .limit(1),
  );
  return saved !== undefined;
}

/** A write its provider is owed now: waiting, and not held back for a later try. The save turn's gate and the runner's question share it. */
export function writeOwedNow() {
  return and(eq(calWrites.state, "pending"), sql`coalesce(${calWrites.nextAttemptAt} <= now(), true)`);
}

/**
 * Which of these connections, all of one account, owe their provider a write now, each with a word
 * for what it owes (how many, and the newest's own time): the word changes when the debt does. One
 * bound read over the account's waiting writes, which their index keeps few.
 */
export async function connectionsOwingWrites(pool: CalendarPool, accountId: string, connectionIds: readonly string[]): Promise<Map<string, string>> {
  if (connectionIds.length === 0) return new Map();
  const rows = await inCalendarSlot(pool, async () =>
    passDb(pool, accountId)
      [BOUND].select({
        id: calCalendars.connectionId,
        debt: sql<string>`count(*)::text || ':' || max(${calWrites.createdAt})::text`,
      })
      .from(calWrites)
      .innerJoin(calCalendars, and(eq(calCalendars.id, calWrites.calendarId), eq(calCalendars.accountId, calWrites.accountId)))
      .where(and(eq(calWrites.accountId, accountId), inArray(calCalendars.connectionId, [...connectionIds]), writeOwedNow()))
      .groupBy(calCalendars.connectionId),
  );
  return new Map(rows.map((r) => [r.id, r.debt]));
}

/** Finish one committed disconnect step without opening a provider or consulting the calendar switch. */
export async function sweepDisconnectedCalendar(db: ConnectionDb, key: ConnectionKey) {
  if (key.accountId !== db.accountId) throw new Error("a calendar disconnect must use its own account");
  try {
    return await inCalendarSlot(db, () =>
      fencedAccountWrite(db[BOUND], { accountId: key.accountId }, (tx) =>
        sweepCalendarConnectionStep(tx as unknown as LedgerTx, dialect(tx), {
          accountId: key.accountId,
          connectionId: key.id,
        }),
      ),
    );
  } catch (err) {
    if (err instanceof AccountErasedError) return null;
    throw err;
  }
}

/** Keep a provider turn's transactions bound to the credential it started with. */
export function credentialBound(
  db: ConnectionDb,
  key: ConnectionKey,
  current: (tx: Tx) => Promise<boolean>,
): ConnectionDb {
  return { ...db, [CREDENTIAL]: { id: key.id, current } };
}

/** A later turn may take over a reading. An older turn cannot write under that reading afterward. */
export function readingBound(
  db: ConnectionDb,
  key: ConnectionKey,
  current: (tx: Tx) => Promise<boolean>,
): ConnectionDb {
  return { ...db, [READING]: { id: key.id, current } };
}

/** A transaction of one turn, with the connection row it holds. */
export interface ConnectionTx {
  readonly tx: Tx;
  readonly held: HeldConnection;
}

/**
 * One transaction for one connection, inside the store's writer fence (`fencedConnectionWrite`:
 * the account's row, the mailbox the connection rides, the connection row by BOTH ids, each FOR
 * SHARE), then the row as it stands, then `fn`. A connection that is not there for this account,
 * being removed or no longer `active`/`failing`, or an erased account or mailbox, is `"gone"`:
 * nothing is written. The key decides the ids every write takes; nothing a provider answered ever
 * names one.
 *
 * `lock: "no key update"` is for a transaction that writes the connection row itself: the fence takes
 * the row for that in its own step, never FOR SHARE first. Two such at once on one connection (two
 * workers in a deploy's overlap) then wait one for the other, and neither is ended as a deadlock.
 */
export async function inConnection<T>(
  db: ConnectionDb,
  key: ConnectionKey,
  fn: (c: ConnectionTx) => Promise<T>,
  opts: { readonly lock?: "share" | "no key update" } = {},
): Promise<T | "gone"> {
  // A handle bound for one account is never used for another's connection: a fault of this program.
  if (key.accountId !== db.accountId)
    throw new Error("a calendar turn's handle was asked for another account's connection");
  try {
    return await inCalendarSlot(db, () =>
      fencedConnectionWrite(
        db[BOUND],
        { accountId: key.accountId, connectionId: key.id },
        async (tx) => {
          const read = tx
            .select({
              provider: calConnections.provider,
              status: calConnections.status,
              errorCode: calConnections.errorCode,
              mailboxId: calConnections.mailboxId,
              serverUrl: calConnections.serverUrl,
              principal: calConnections.principal,
              organizerAddresses: calConnections.organizerAddresses,
              listToken: calConnections.listToken,
              lastSyncedAt: calConnections.lastSyncedAt,
              nextPollAt: calConnections.nextPollAt,
            })
            .from(calConnections)
            .where(and(eq(calConnections.id, key.id), eq(calConnections.accountId, key.accountId)))
            .limit(1);
          // The fence holds the row already, as `opts.lock` asks.
          const [row] = await read;
          if (row === undefined || !LIVE_STATUSES.has(row.status)) return "gone" as const;
          const credential = db[CREDENTIAL];
          if (credential?.id === key.id && !(await credential.current(tx))) return "gone" as const;
          const reading = db[READING];
          if (reading?.id === key.id && !(await reading.current(tx))) return "gone" as const;
          return fn({ tx, held: { ...row, status: row.status as HeldConnection["status"] } });
        },
        opts.lock ?? "share",
      ),
    );
  } catch (err) {
    if (
      err instanceof AccountErasedError ||
      err instanceof MailboxErasedError ||
      err instanceof CalendarConnectionGone
    )
      return "gone";
    throw err;
  }
}
