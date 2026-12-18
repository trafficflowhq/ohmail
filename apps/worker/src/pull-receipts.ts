/** A sync request can come from Pull or another action that needs a fresh check.
 * The worker serializes visits to each mailbox. A request during the read
 * belongs to the next visit, even if this one finishes successfully. */
export interface PullState {
  pendingPull?: number;
  checkingPull?: number;
  lateUntil?: number;
}

const overdueMs = 15_000;

export function startPull(state: PullState, now = Date.now()): void {
  state.pendingPull ??= now;
}

/** The roster may have changed since the queue scan selected this row. */
export function acceptPull(
  runtime: (PullState & { attachedRequest?: string | null }) | undefined,
  stamp: string, closing: boolean, wake: () => void,
): false | void {
  if (!runtime || closing) return false;
  if (runtime.attachedRequest === stamp) return;
  startPull(runtime);
  wake();
}

export function beginCheck(state: PullState): void {
  // A failed visit leaves the oldest wait in place for its retry.
  state.checkingPull ??= state.pendingPull;
  state.pendingPull = undefined;
}

export function finishPull(state: PullState, now = Date.now()): void {
  if (state.checkingPull === undefined) return;
  // Keep a slow result visible across the next health sample.
  if (now - state.checkingPull >= overdueMs) state.lateUntil = now + 60_000;
  state.checkingPull = undefined;
}

export function overduePulls(states: Iterable<PullState>, now = Date.now()): number {
  let count = 0;
  for (const state of states) {
    const since = state.checkingPull ?? state.pendingPull;
    if ((since !== undefined && now - since >= overdueMs) || (state.lateUntil ?? 0) > now) count++;
  }
  return count;
}
