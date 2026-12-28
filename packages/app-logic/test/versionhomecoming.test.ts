/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetUpdateStoreForTests } from "../src/doors/app-update.js";
import { BUILD_MIN_GAP_MS, startBuildWatch } from "../src/doors/build-watch.js";

/**
 * ═══ A WINDOW LEFT VISIBLE WHILE ANOTHER ONE HAS FOCUS ══════════════════════════════════════════════
 *
 * A tab can stay visible all night while another window holds the focus, and its timers may have
 * slept. Only the document's visibilitychange did not fire for such a return, so the stale tab was
 * never asked about a newer build. A persisted pageshow (the page restored from the bfcache) and
 * a window focus must wake the ask too — the same waking logic the day clock already uses.
 */

const OURS = "aaaa1111";
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("a visible window that wakes after a day", () => {
  it("asks on a persisted pageshow and on focus, and stops asking after teardown", async () => {
    vi.useFakeTimers();
    const clock = { at: Date.parse("2026-12-26T12:00:00Z") };
    const call = vi.fn(async () => ({
      ok: true,
      json: async () => ({ build: OURS }),
    })) as unknown as typeof fetch;
    const stop = startBuildWatch({ token: OURS, fetchImpl: call, now: () => clock.at });

    try {
      // A plain pageshow at startup is not a waking: nothing to ask yet.
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
      await vi.advanceTimersByTimeAsync(0);
      expect(call).toHaveBeenCalledTimes(0);

      // A day passes (the seam moves on its own, timers untouched), then the page returns persisted.
      clock.at += DAY;
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      await vi.advanceTimersByTimeAsync(0);
      expect(call).toHaveBeenCalledTimes(1);

      // Focus and a visibilitychange right behind it stay inside the gap floor.
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(call).toHaveBeenCalledTimes(1);

      // Once the floor has passed, focus alone earns the second ask.
      clock.at += BUILD_MIN_GAP_MS;
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
      expect(call).toHaveBeenCalledTimes(2);

      // After the teardown, waking events ask nothing.
      stop();
      clock.at += DAY;
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
      expect(call).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });
});
