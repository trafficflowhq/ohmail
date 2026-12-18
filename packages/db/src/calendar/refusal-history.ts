import { and, desc, eq, sql } from "drizzle-orm";
import { dialect } from "../dialect/index.js";
import { calWrites } from "../schema-mail.js";
import type { CalendarChange, Tx } from "../change-log.js";
import { CALENDAR_WRITE_LIMITS as limits, calendarActFingerprint, parseWritePayload } from "./write-act.js";

// Serialise the count across connections that can refuse a write concurrently.
const CALENDAR_HISTORY_LOCK_CLASS = 420_727_023;

function quota() {
  const counts = new Map<string | null, number>();
  let total = 0;
  return (eventId: string | null) => {
    const count = counts.get(eventId) ?? 0;
    if (count >= limits.refusedPerEvent || total >= limits.refusedPerAccount) return false;
    counts.set(eventId, count + 1);
    total++;
    return true;
  };
}

/**
 * Bound refusal history independently of the send queue. A provisional event,
 * split, transfer or invitation reply can still need recovery evidence. Reserve
 * its place at admission, before a worker (including an older one) can refuse it.
 * Return false if accepting a new such write would displace recovery evidence.
 */
export async function limitCalendarRefusals(tx: Tx, accountId: string, changes: CalendarChange[]): Promise<boolean> {
  const d = dialect(tx);
  await d.advisoryLock(tx, CALENDAR_HISTORY_LOCK_CLASS, accountId);
  const protectedWrite = sql<boolean>`(${calWrites.op} = 'create'
    or ${calWrites.payload}->>'part' is not null
    or ${calWrites.payload}->>'transfer' is not null
    or ${calWrites.payload}->>'answerDispatch' is not null
    or ${calWrites.payload}->>'acceptedAnswerId' is not null)`;
  const rows = await tx.select({
    id: calWrites.id, eventId: calWrites.eventId, state: calWrites.state, protected: protectedWrite,
  }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId),
    sql`(${calWrites.state} = 'refused' or (${calWrites.state} = 'pending' and ${protectedWrite}))`,
    sql`${calWrites.payload}->>'replySuperseded' is distinct from 'true'`,
  )).orderBy(desc(protectedWrite), desc(calWrites.createdAt), desc(calWrites.id));
  if (rows.length <= limits.refusedPerEvent) return true;

  // Pending recovery records need a guaranteed slot only if they fail.
  // They never displace an existing refusal while still pending.
  const recovery = quota();
  const history = quota();
  const seen = new Set<string | null>();
  const dismiss: { id: string; last: boolean }[] = [];
  let room = true;
  for (const row of rows) {
    if (row.protected && !recovery(row.eventId)) room = false;
    if (row.state !== "refused") continue;
    // Only the last refusal of an event needs an expiry mark. Otherwise
    // dismissing the surviving chain would bring back an older failure.
    if (!history(row.eventId) && !row.protected) dismiss.push({ id: row.id, last: !seen.has(row.eventId) });
    seen.add(row.eventId);
  }
  // Catch up a large pre-existing history in bounded transactions. Old workers
  // prune compact receipts on the usual schedule and keep named predecessors.
  for (const { id, last } of dismiss.slice(-limits.openPerEvent)) {
    // A retry or dismissal can already hold this row. Leave it for the
    // next pass instead of waiting while holding the account history lock.
    const [row] = await d.skipLocked(tx.select({
      eventId: calWrites.eventId, payload: calWrites.payload, refusal: calWrites.refusal,
    }).from(calWrites).where(and(eq(calWrites.accountId, accountId), eq(calWrites.id, id), eq(calWrites.state, "refused"))));
    if (!row) continue;
    const payload = parseWritePayload(row.payload);
    await tx.update(calWrites).set({
      state: "applied", refusal: null, nextAttemptAt: null, updatedAt: sql`now()`,
      payload: {
        fingerprint: payload && calendarActFingerprint(payload.act),
        supersededEdit: row.refusal ?? "expired", ...(last && { dismissedRefusal: true }),
      },
    }).where(and(eq(calWrites.accountId, accountId), eq(calWrites.id, id)));
    if (row.eventId && !changes.some(change => change.id === row.eventId))
      changes.push({ kind: "calendar_event", id: row.eventId, op: "update" });
  }
  return room;
}
