/**
 * WHICH WAITING SENDERS ONE SETTLE EXCHANGES: a sender who left at this very settle must not hide
 * the ones that arrived. The keys are the sample's own fingerprints — held in memory for this one
 * comparison, printed and stored nowhere.
 */
import type { noticeSampleOf } from "@ohmail/client-engine";

/** One look at the copy, as the caller keeps it. */
type Sample = ReturnType<typeof noticeSampleOf>;

/**
 * The senders this look newly counts, and the count the last sample should stand at: what is now
 * waiting, less the ones that were already there. `keys: null` where either side lacks the whole
 * queue — a page of it, or another queue than the last look — so the totals stand as they are.
 */
function waitingExchange(
  previous: Sample,
  after: Sample,
): { keys: readonly string[] | null; waiting: number } {
  const before = previous.waitingKeys;
  if (before === null || after.waitingKeys === null || after.waitingSource !== previous.waitingSource) {
    return { keys: null, waiting: previous.screenerWaiting };
  }
  const keys = [...after.waitingKeys].filter((key) => !before.has(key));
  return { keys, waiting: after.screenerWaiting - keys.length };
}

/** The last sample as the comparison's floor: its own words, with the waiting count set once the
 * senders this settle exchanges are accounted for. */
export function settledBefore(previous: Sample, after: Sample): Sample {
  return { ...previous, screenerWaiting: waitingExchange(previous, after).waiting };
}

/**
 * Is any sender this settle newly counts still waiting in `now`, the sample this moment shows?
 * Without keys on one side, the total is all there is.
 */
export function anyStillWaiting(previous: Sample, after: Sample, now: Sample | null): boolean {
  const keys = waitingExchange(previous, after).keys;
  const live = now?.waitingKeys ?? null;
  if (keys === null || live === null) return (now?.screenerWaiting ?? 0) > 0;
  return keys.some((key) => live.has(key));
}
