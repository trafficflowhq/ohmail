/**
 * THE SYSTEM CLOCK JUMPS AHEAD UNDER A QUIET PHONE — the deadline is an interval on the elapsed
 * clock, so a wall jump cannot strand an idle wait: the touch still brings the round back within
 * the plain cadence, and with no touch the rest still runs its course.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepDraining, type CadenceActivity } from "../src/net/drain-cadence";

const START = Date.UTC(2026, 11, 27, 9);

function start() {
  const round = vi.fn(async () => 0);
  let touch: () => void = () => {};
  const activity: CadenceActivity = {
    subscribe: (listener) => {
      touch = listener;
      return () => { touch = () => {}; };
    },
  };
  const stop = keepDraining({
    round,
    lifecycle: { now: () => "active", subscribe: () => () => {} },
    changes: () => 1,
    activity,
  });
  return { round, touch: () => touch(), stop };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the system clock jumps ahead on a quiet phone", () => {
  it("a touch after the jump brings the round back within the cadence, not the stranded rest", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"], now: START });
    const ticking = Date.now;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => ticking());
    const { round, touch, stop } = start();
    try {
      await vi.advanceTimersByTimeAsync(64_000);
      expect(round).toHaveBeenCalledTimes(4);
      const wall = Date.now();
      spy.mockReturnValue(wall + 3_600_000);
      touch();
      await vi.advanceTimersByTimeAsync(7_999);
      expect(round).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(round, "the touch left the stranded rest armed").toHaveBeenCalledTimes(5);
    } finally {
      stop();
    }
  });

  it("with no touch the quiet phone keeps its minute-long rest", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"], now: START });
    const { round, stop } = start();
    try {
      await vi.advanceTimersByTimeAsync(64_000);
      expect(round).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(round).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(round).toHaveBeenCalledTimes(5);
    } finally {
      stop();
    }
  });
});
