import { describe, expect, it, vi } from "vitest";
import { LANE_BOUND_MS, createResumeLane } from "../../src/session/resume-lane.js";

/**
 * THE WAIT BOUND RUNS ON THE ELAPSED CLOCK: when the tab returns and the wall clock is corrected
 * back during the three-second wait, a queued read must not start later than the bound.
 */

const WALL_START = 100_000;

describe("the resume lane's wait bound under a wall-clock correction", () => {
  it.each([0, 2_000])(
    "a queued search starts at the bound after a backward correction of %d ms",
    async (back) => {
      vi.useFakeTimers({ toFake: ["performance", "Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(WALL_START);
      const lane = createResumeLane();
      const spy = vi.fn();
      lane.resume();
      void Promise.resolve(lane.enter({ path: "/search", asked: true, free: false })).then(spy);
      try {
        await vi.advanceTimersByTimeAsync(2_500);
        // The correction lands mid-wait; with none (offset zero) the wall clock simply keeps going.
        vi.setSystemTime(WALL_START + 2_500 - back);
        await vi.advanceTimersByTimeAsync(LANE_BOUND_MS - 2_500 - 1);
        expect(spy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]![0]).toMatchObject({ waited: true });
      } finally {
        lane.dispose();
        vi.useRealTimers();
      }
    },
  );
});
