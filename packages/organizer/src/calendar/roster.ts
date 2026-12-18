/**
 * THE ROSTER: which connections are due. The reads the calendar's passes make before an account
 * is bound, of the one table the store lets the worker read so (`cal_connections`), and of nothing
 * but the ids, the provider's word and the status. Legacy discovery holds also check for
 * a saved calendar on an account-bound handle. Plain statements, never a lock.
 *
 * A connection is due when it is `active` or `failing` and its `next_poll_at` has passed or was
 * never set. A stopped connection is held by its status, never by an empty time, so NULL means
 * "due now" and nothing else. Connections marked for removal are always due for cleanup.
 * A calendar-only account is found like any other: no mailbox is read.
 */
import { and, asc, eq, gt, inArray, isNull, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import { calConnections } from "@trafficflow/db";
import { inCalendarSlot, hasSavedCalendars, unboundPool, type CalendarPool } from "./connection.js";
import type { DueConnection } from "./types.js";
import { CALDAV_DISCOVERY_CEILING_MS, CALDAV_LEGACY_LOOKUP_FAULTS, ROSTER_EXCEPT_MAX } from "./words.js";

/** This process's share of the accounts, as the worker's own roster rule writes it for a column. */
export type ShardRule = (accountId: typeof calConnections.accountId) => SQL | undefined;

/** A connection a pass works for, whose time has come. */
const dueAt = (now: Date): SQL | undefined => and(
  inArray(calConnections.status, ["active", "failing"]),
  or(isNull(calConnections.nextPollAt), lte(calConnections.nextPollAt, now)),
);

/** Old fixed-day faults had no listing schedule marker. Wake once, even late in the hold. */
const legacyAt = (now: Date): SQL | undefined => and(
  eq(calConnections.provider, "caldav"), eq(calConnections.status, "failing"),
  inArray(calConnections.errorCode, [...CALDAV_LEGACY_LOOKUP_FAULTS]),
  isNull(calConnections.listToken), gt(calConnections.nextPollAt, now),
  sql`${calConnections.nextPollAt} > ${calConnections.updatedAt} + make_interval(secs => ${CALDAV_DISCOVERY_CEILING_MS / 1000})`,
);

/** A lookup can wake independently of an event hold. If the row was parked, its new time wins. */
const lookupDue = (now: Date): SQL<boolean> => sql<boolean>`(
  ${calConnections.provider} = 'caldav' and ${calConnections.status} in ('active', 'failing')
  and ${calConnections.errorCode} is not null
  and coalesce(
    substring(${calConnections.listToken} from '^caldav:([0-9]{1,16}):[0-9]{1,16}$')::bigint between 1 and ${now.getTime()}
    and substring(${calConnections.listToken} from '^caldav:[0-9]{1,16}:([0-9]{1,16})$')::bigint
      = extract(epoch from ${calConnections.nextPollAt}) * 1000, false)
)`;

/**
 * `except`: connections the caller will not run now whatever the row says (queued or running
 * already, or waiting in its memory because their row could not be moved). They are passed over
 * before the cut, so rows that cannot run never fill a read and hide the ones that can.
 */
export async function loadDueConnections(
  pool: CalendarPool,
  now: Date,
  limit: number,
  shard: ShardRule,
  except: readonly string[] = [],
  prefer?: readonly string[],
): Promise<DueConnection[]> {
  const db = unboundPool(pool);
  const due: DueConnection[] = [];
  const lookup = lookupDue(now);
  let offset = 0;
  while (due.length < limit) {
    const remaining = limit - due.length;
    const rows = await inCalendarSlot(pool, async () =>
      db
        .select({
          id: calConnections.id,
          accountId: calConnections.accountId,
          provider: calConnections.provider,
          status: calConnections.status,
          nextPollAt: calConnections.nextPollAt,
          lookupDue: lookup,
        })
        .from(calConnections)
        .where(
          and(
            or(dueAt(now), lookup, legacyAt(now), eq(calConnections.status, "removing")),
            shard(calConnections.accountId),
            except.length === 0
              ? undefined
              : notInArray(calConnections.id, except.slice(0, ROSTER_EXCEPT_MAX)),
          ),
        )
        .orderBy(
          ...(prefer?.length ? [sql`(${inArray(calConnections.accountId, [...prefer])}) desc`] : []),
          sql`${calConnections.nextPollAt} asc nulls first`,
          asc(calConnections.id),
        )
        .limit(remaining)
        .offset(offset),
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      const { id, accountId, provider, status, nextPollAt, lookupDue } = row;
      if (
        status === "removing" ||
        lookupDue ||
        nextPollAt === null ||
        nextPollAt <= now ||
        (await hasSavedCalendars(pool, row))
      ) {
        due.push({ id, accountId, provider, status: status as DueConnection["status"] });
      }
    }
    if (rows.length < remaining) break;
    offset += rows.length;
  }
  return due;
}

/**
 * Of these connections, the ones that are still due: what the roster would hand over again. It
 * answers one question, for the memory of open readings: is anybody still reading this connection?
 * A connection with a reading open is due until that reading ends, since a turn with more to read
 * leaves it due at once. One that was removed, stopped for the person, parked or made to wait is
 * not, and nothing else tells a process that it will not be turned again. `ids` are the caller's
 * own few (the connections that hold a place); only ids are read.
 */
export async function dueAmong(pool: CalendarPool, now: Date, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const db = unboundPool(pool);
  const among = inArray(calConnections.id, [...ids]);
  const rows = await inCalendarSlot(pool, async () =>
    db
      .select({
        id: calConnections.id,
        accountId: calConnections.accountId,
        nextPollAt: calConnections.nextPollAt,
      })
      .from(calConnections)
      .where(and(among, or(dueAt(now), legacyAt(now)))),
  );
  const due = new Set<string>();
  for (const row of rows) {
    if (row.nextPollAt === null || row.nextPollAt <= now || (await hasSavedCalendars(pool, row)))
      due.add(row.id);
  }
  return due;
}
