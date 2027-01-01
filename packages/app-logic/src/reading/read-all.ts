import type { EngineMutation } from "@ohmail/wire";
import { MARK_SEEN_CHUNK } from "@ohmail/client-engine";

/**
 * `PATCH /messages` accepts at most 200 ids and 413s above that (`packages/api/src/routes/
 * messages.ts` — `MARK_SEEN_MAX_IDS`). The engine's one number, re-exported so the guard reads the
 * REAL value rather than a hand-copied duplicate that could drift green.
 */
export { MARK_SEEN_CHUNK };

/**
 * Mark all read as the requests that carry it: bulk `mark_seen` mutations of at most {@link MARK_SEEN_CHUNK} ids each,
 * so no single `PATCH /messages` exceeds the route's cap. The read state reaches `\Seen` on the person's IMAP through
 * the worker's flag reconciler. `unread` marks the set unread instead.
 */
export function markAllReads(
  ids: readonly string[],
  unread: boolean = false,
): Extract<EngineMutation, { kind: "mark_seen" }>[] {
  const reads: Extract<EngineMutation, { kind: "mark_seen" }>[] = [];
  for (let i = 0; i < ids.length; i += MARK_SEEN_CHUNK)
    reads.push({ kind: "mark_seen", messageIds: ids.slice(i, i + MARK_SEEN_CHUNK), unread });
  return reads;
}
