import { describe, expect, it, vi } from "vitest";
import type { AppLifecycle } from "../src/net/drain-cadence";
import { keepCheckingUpdate } from "../src/net/update-answer";

/** A lifecycle whose status the case moves, with its subscriber callback captured. */
function harness() {
  let status: string = "active";
  let emit: ((s: string) => void) | undefined;
  const lifecycle: AppLifecycle = {
    now: () => status,
    subscribe: (listener) => {
      emit = listener;
      return () => { emit = undefined; };
    },
  };
  return {
    lifecycle,
    setBackground: () => { status = "background"; emit?.("background"); },
    setActive: () => { status = "active"; emit?.("active"); },
  };
}

describe("an overdue update check when the phone returns", () => {
  it("two days in the background end the wait at once, not with a fresh interval", async () => {
    vi.useFakeTimers();
    const h = harness();
    const check = vi.fn(async () => {});
    const recovery = keepCheckingUpdate(h.lifecycle, () => true, check);
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(check, "checks spaced 2, 4, 8 and 16 seconds apart").toHaveBeenCalledTimes(4);
      h.setBackground();
      await vi.advanceTimersByTimeAsync(172_800_000);
      expect(check, "a check ran while the app was in the background").toHaveBeenCalledTimes(4);
      h.setActive();
      h.setActive();
      await vi.advanceTimersByTimeAsync(0);
      expect(check, "the overdue check waits a fresh interval after the return").toHaveBeenCalledTimes(5);
    } finally {
      recovery.stop();
      vi.useRealTimers();
    }
  });

  it("a short absence returns to the moment the wait was due, not a fresh wait", async () => {
    vi.useFakeTimers();
    const h = harness();
    const check = vi.fn(async () => {});
    const recovery = keepCheckingUpdate(h.lifecycle, () => true, check);
    try {
      await vi.advanceTimersByTimeAsync(500);
      h.setBackground();
      await vi.advanceTimersByTimeAsync(500);
      h.setActive();
      await vi.advanceTimersByTimeAsync(999);
      expect(check, "the last millisecond of the original wait is not over yet").not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(check, "the check is a millisecond late after a short absence").toHaveBeenCalledTimes(1);
    } finally {
      recovery.stop();
      vi.useRealTimers();
    }
  });
});