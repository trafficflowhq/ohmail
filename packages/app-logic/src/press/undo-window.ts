/**
 * How long "Undo" is true, and the two numbers that have to agree. The window is the GUARD'S, not the capsule's: `commit`
 * fires on its own timer from the press and `undo` restores only rows still pending, and neither reads the toast — a capsule
 * replaced by the next decision's leaves this decision's window as it was (`test/undo-window.test.ts`). So the window is ONE
 * number: `UNDO_MS` is the offer, the Undo slot's duration that no notice shortens, and the commit is derived from it.
 * `COMMIT_GRACE_MS` covers the capsule's fade, after which `ToastHost` takes its button out of the tree, so the capsule is
 * gone before the decision is sent. `undo()` stays independently guarded: a late press on a callback held elsewhere is told
 * the truth ("Too late to undo"), never "Undone — 0 waiting again."
 */
export const UNDO_MS = 8000;

/**
 * How long after it is sent a press's answer still counts as the moment it was done. An answer later than this (a long
 * line of earlier presses ahead of it, a slow server) no longer reports success on its own: the press already said what
 * it does, or says now that it is still running. A refusal is always said.
 */
export const LATE_ANSWER_MS = 3_000;

/** `still` is said once when `answer` has not come within {@link LATE_ANSWER_MS}; the answer passes through. */
export function sayIfLate<T>(answer: Promise<T>, still: () => void): Promise<T> {
  let answered = false;
  const timer = setTimeout(() => {
    if (!answered) still();
  }, LATE_ANSWER_MS);
  const settle = () => {
    answered = true;
    clearTimeout(timer);
  };
  answer.then(settle, settle);
  return answer;
}
