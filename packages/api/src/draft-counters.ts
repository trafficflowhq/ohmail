// One bucket per second bounds memory independently of edit volume.
const seconds = 15 * 60;
const buckets = new Map<number, { at: number; saves: number; conflicts: number }>();

export function recordDraftSave(conflict: boolean) {
  const at = Math.floor(Date.now() / 1000);
  const slot = at % seconds;
  const bucket = buckets.get(slot);
  if (!bucket || bucket.at !== at) {
    buckets.set(slot, { at, saves: 1, conflicts: Number(conflict) });
  } else {
    bucket.saves++;
    if (conflict) bucket.conflicts++;
  }
}

export function draftCounters() {
  const now = Math.floor(Date.now() / 1000);
  let draftSaves = 0;
  let draftConflicts = 0;
  for (const { at, saves, conflicts } of buckets.values()) {
    if (at > now - seconds && at <= now) {
      draftSaves += saves;
      draftConflicts += conflicts;
    }
  }
  return { draftSaves, draftConflicts };
}
