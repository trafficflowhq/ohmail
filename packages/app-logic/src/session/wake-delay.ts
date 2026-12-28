export const WAKE_STREAM_REASK_MS = 60_000;

/**
 * A wait that survives sleep: performance.now() pauses with the machine, so the wall clock is
 * measured beside it and whichever span moved further decides. True once the delay has elapsed.
 */
export function wakeDelay(ms: number, now: () => number = () => performance.now()): () => boolean {
  const wall = Date.now();
  const clock = now();
  return () => Math.max(Date.now() - wall, now() - clock) >= ms;
}
