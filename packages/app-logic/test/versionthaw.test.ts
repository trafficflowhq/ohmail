/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetUpdateStoreForTests } from "../src/doors/app-update.js";
import { startBuildWatch } from "../src/doors/build-watch.js";

/**
 * ═══ THE CLOCK IS PUT BACK WHILE THE TAB LIVES ═══════════════════════════════════════════════════
 *
 * A machine's clock can move backwards (NTP, an administrator, a laptop resuming from a long
 * suspend). The floor between two requests must survive that: a stamp written before the correction
 * then sits in the future, and "not yet" would be answered on every focus until the clock catches
 * up. The shared rollback rule in `periodElapsed` treats a stamp ahead of now as elapsed, so the
 * tab asks once after a correction and then rests on the floor again.
 */

const OURS = "aaaa1111";

/** Set the seam, fire the handler as the window returns, and let the pending promises settle. */
async function showAt(clock: { at: number }, at: number): Promise<void> {
  clock.at = at;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
}

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("a return after the clock was corrected backwards", () => {
  it("asks again once the stamp ahead of now counts as elapsed, then rests", async () => {
    vi.useFakeTimers();
    const clock = { at: Date.parse("2026-12-26T12:00:00Z") };
    const call = vi.fn(async () => ({
      ok: true,
      json: async () => ({ build: OURS }),
    })) as unknown as typeof fetch;
    const stop = startBuildWatch({ token: OURS, fetchImpl: call, now: () => clock.at });

    try {
      await showAt(clock, Date.parse("2026-12-26T12:00:00Z"));
      expect(call).toHaveBeenCalledTimes(1);

      // One minute later: inside the floor, no ask.
      await showAt(clock, Date.parse("2026-12-26T12:01:00Z"));
      expect(call).toHaveBeenCalledTimes(1);

      // The clock is put back a day: the stamp is ahead of now, so the floor yields.
      await showAt(clock, Date.parse("2026-12-25T12:01:00Z"));
      expect(call).toHaveBeenCalledTimes(2);

      // Another return one minute after the correction stays quiet.
      await showAt(clock, Date.parse("2026-12-25T12:02:00Z"));
      expect(call).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });
});
