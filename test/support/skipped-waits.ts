/**
 * WAITS THAT COST NO TIME, for a suite whose whole world runs in this process (a mounted app over an
 * in-memory server): import this file first and leave the test as it is.
 *
 * Timers and clocks stand still while there is work, and once there is none the clock moves to the
 * next timer and it runs. So a pause of two seconds is still two seconds to the app and to the test,
 * every timer in between runs in its order, and nothing is waited out. A loaded machine no longer
 * eats into a window either: work takes no time on this clock.
 *
 * Not for a suite with a real server, socket or worker thread (it would be asked "is it there yet"
 * hundreds of times in one breath), nor beside a suite's own `vi.useFakeTimers`.
 */
import { afterAll, beforeEach, vi } from "vitest";

const later = globalThis.setTimeout.bind(globalThis);

/** Again before each case: a suite's own teardown may put the real clock back. */
function stand(): void {
  if (vi.isFakeTimers()) return;
  vi.useFakeTimers({
    toFake: [
      "setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance",
      ...("requestAnimationFrame" in globalThis ? ["requestAnimationFrame", "cancelAnimationFrame"] as const : []),
    ],
    now: Date.now(),
  });
}
stand();
beforeEach(stand);

let over = false;
afterAll(() => { over = true; vi.useRealTimers(); });

void (async () => {
  while (!over) {
    // Work first: what is already queued, and a view still being loaded by a dynamic import.
    await new Promise<void>((r) => { later(r, 0); });
    await vi.dynamicImportSettled();
    if (vi.isFakeTimers()) await vi.advanceTimersToNextTimerAsync();
  }
})();
