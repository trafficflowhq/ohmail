/**
 * Rows affected by a write, across the three drivers this repo runs: postgres-js returns an array
 * carrying `.count`, PGlite returns `{ affectedRows }`, node-postgres returns `{ rowCount }`.
 *
 * ONE copy, because the second one was wrong in the way that does not fail: a helper reading only
 * `rowCount` answers 0 for every statement on postgres-js, so an erasure receipt reported "nothing
 * removed" while the rows were gone — a count nobody can tell from a no-op. For drivers without a count, use RETURNING.
 */
export function rowsAffected(r: unknown): number {
  if (r == null) return 0;
  const o = r as { rowCount?: unknown; affectedRows?: unknown; count?: unknown };
  if (typeof o.rowCount === "number") return o.rowCount;
  if (typeof o.affectedRows === "number") return o.affectedRows;
  if (typeof o.count === "number") return o.count;
  return Array.isArray(r) ? r.length : 0;
}

type BackgroundOperation =
  | "sync_ack" | "sync_stamp" | "inbox_stamp" | "storage_counter" | "storage_evict"
  | "thread_fold" | "rule_release" | "body_repair" | "message_repair" | "channel_open" | "channel_renew"
  | "storage_notice" | "lifecycle_notice" | "away_reply" | "away_sender" | "away_rotation"
  | "sent_copy" | "send_draft" | "send_claim" | "send_acceptance" | "scheduled_send" | "unsubscribe";

type Warning = { warn(event: string, fields: Record<string, unknown>): void };

// Process totals and a bounded, one-minute reading for the health poll.
function counter() {
  let total = 0;
  let last = -Infinity;
  let burst = 0;
  return {
    add(now: number) {
      total++;
      burst = now - last < 60_000 ? burst + 1 : 1;
      last = now;
    },
    total: () => total,
    recent: (now: number) => now - last < 60_000 ? burst : 0,
  };
}

const ack = counter();
const other = counter();

export function backgroundWriteStats(now = Date.now()) {
  return {
    shortWrites: other.total(), zeroAcks: ack.total(),
    recentShortWrites: other.recent(now), recentZeroAcks: ack.recent(now),
  };
}

/** Only for required writes. Claims, pruning and losing a compare-and-set can legitimately affect nothing. */
export function checkBackgroundWrite(
  operation: BackgroundOperation, result: unknown, expected = 1, log?: Warning,
): boolean {
  const actual = rowsAffected(result);
  if (actual >= expected) return true;
  (operation === "sync_ack" ? ack : other).add(Date.now());
  const event = "background_write_short";
  const fields = { operation, expected, actual, missing: expected - actual };
  if (log) log.warn(event, fields);
  else console.warn(JSON.stringify({ event, ...fields }));
  return false;
}
