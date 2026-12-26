/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANNOUNCE_MS, useGatedWords } from "../../src/frame/connection.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function firstSync() {
  return renderHook(({ say, done }) => useGatedWords(say, done / 100), {
    initialProps: { say: null as string | null, done: 0 },
  });
}

function steadyWallClock() {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const wall = { ms: 7_200_000 };
  vi.spyOn(Date, "now").mockImplementation(() => wall.ms);
  return wall;
}

describe("the first sync's sentence keeps time when the computer clock goes back", () => {
  it("holds the throttle across a backward clock step", () => {
    const wall = steadyWallClock();
    const { result, rerender } = firstSync();
    rerender({ say: "10 percent", done: 10 });
    expect(result.current).toBe("10 percent");
    wall.ms = 3_600_000;
    rerender({ say: "50 percent", done: 50 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS - 1));
    expect(result.current).toBe("10 percent");
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe("50 percent");
  });

  it("keeps its pace while the clock is steady", () => {
    steadyWallClock();
    const { result, rerender } = firstSync();
    rerender({ say: "10 percent", done: 10 });
    expect(result.current).toBe("10 percent");
    rerender({ say: "14 percent", done: 14 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    expect(result.current).toBe("10 percent");
  });
});
