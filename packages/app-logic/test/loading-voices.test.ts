/** @vitest-environment jsdom */
/**
 * A person opens mail again and again, each wait a different length. The grace must speak only
 * after a full 600 ms of ONE continuous wait: a rerender must not restart it, a new wait must
 * start a fresh count, and unmounting must leave no timer behind.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLoadingGrace } from "../src/session/loading-grace.js";

const GRACE = 600;
const VISITS = 15;

function makeDraws(seed: number) {
  let x = seed;
  let step = 0;
  return {
    draw(choices: number): number {
      x = (Math.imul(1664525, x) + 1013904223) >>> 0;
      step += 1;
      return Math.floor((x / 4294967296) * choices);
    },
    step: () => step,
  };
}

function mountGrace() {
  return renderHook(({ active }: { active: boolean }) => useLoadingGrace(active), {
    initialProps: { active: false },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("each new wait gets its own quiet interval", () => {
  it("stays quiet at 599 ms, gives a new wait a fresh count, and stops at once when settled", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const view = mountGrace();
      let waitMs = 0;
      const advanceWaiting = (ms: number) => {
        waitMs += ms;
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      };
      // The first wait begins
      act(() => view.rerender({ active: true }));
      advanceWaiting(599);
      expect(view.result.current, `seed ${seed}: 599 ms into the wait`).toBe(false);
      // Settle, idle two milliseconds, then a new wait begins
      act(() => view.rerender({ active: false }));
      act(() => {
        vi.advanceTimersByTime(2);
      });
      waitMs = 0;
      act(() => view.rerender({ active: true }));
      advanceWaiting(599);
      expect(view.result.current, `seed ${seed}: 599 ms into the new wait`).toBe(false);
      advanceWaiting(1);
      expect(view.result.current, `seed ${seed}: ${GRACE} ms into the new wait`).toBe(true);
      // Settling stops the sentence at once
      act(() => view.rerender({ active: false }));
      expect(view.result.current, `seed ${seed}: settled`).toBe(false);
      view.unmount();
      vi.clearAllTimers();
    }
  });

  it("holds over fifteen varied visits and leaves no timer behind", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const draws = makeDraws(seed);
      const idleTimers = vi.getTimerCount();
      const view = mountGrace();
      let waitMs = 0;
      const advanceWaiting = (ms: number) => {
        waitMs += ms;
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      };
      const where = (visit: number, part: string) =>
        `seed ${seed}, visit ${visit}, step ${draws.step()}, ${part}`;
      for (let visit = 1; visit <= VISITS; visit += 1) {
        // Each visit starts active
        act(() => view.rerender({ active: true }));
        advanceWaiting(draws.draw(900));
        expect(view.result.current, where(visit, "after the long draw")).toBe(waitMs >= GRACE);
        // A rerender while still waiting must not restart the grace
        act(() => view.rerender({ active: true }));
        advanceWaiting(draws.draw(400));
        expect(view.result.current, where(visit, "after the rerender")).toBe(waitMs >= GRACE);
        act(() => view.rerender({ active: false }));
        waitMs = 0;
      }
      // Settled: an idle stretch stays quiet
      const rest = draws.draw(700);
      act(() => {
        vi.advanceTimersByTime(rest);
      });
      expect(view.result.current, `seed ${seed}, step ${draws.step()}, settled`).toBe(false);
      // Unmount during a fresh wait: the pending timer must not survive
      act(() => view.rerender({ active: true }));
      act(() => {
        vi.advanceTimersByTime(150);
      });
      view.unmount();
      expect(vi.getTimerCount(), `seed ${seed}: timers after unmount`).toBe(idleTimers);
      vi.clearAllTimers();
    }
  });
});
