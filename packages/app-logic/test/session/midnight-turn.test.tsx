/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";

const SECOND = 1_000;
const at = (month: number, day: number, hour: number, minute = 0, second = 0) =>
  new Date(Date.UTC(2026, month - 1, day, hour, minute, second));

describe("the day clock at midnight", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const clockFrom = (now: Date, zone: string) => {
    vi.setSystemTime(now);
    return renderHook(() => useDayClock(null, zone));
  };
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it.each([
    ["an ordinary night", at(12, 26, 22, 59, 50), "Europe/Zurich"],
    ["the eve of the clocks going back", at(10, 24, 21, 59, 50), "Europe/Zurich"],
    ["the evening after they went back", at(10, 25, 22, 59, 50), "Europe/Zurich"],
    ["the evening after they went forward", at(3, 29, 21, 59, 50), "Europe/Zurich"],
    ["a night whose midnight the clocks skip", at(9, 6, 3, 59, 50), "America/Santiago"],
  ])("turns at midnight itself, not at the next minute's look: %s", (_night, now, zone) => {
    const { result } = clockFrom(now, zone);
    const before = result.current;
    pass(9 * SECOND);
    expect(result.current).toBe(before);
    pass(SECOND);
    expect(result.current.getTime()).toBe(now.getTime() + 10 * SECOND);
  });

  it("waits with one timer, for the whole day, and then for the next midnight", () => {
    const armed = vi.spyOn(globalThis, "setTimeout");
    const { result, unmount } = clockFrom(at(12, 26, 11), "Europe/Zurich");
    const mine = () => armed.mock.calls.filter(([, ms]) => (ms ?? 0) > 60 * SECOND).length;
    expect(vi.getTimerCount()).toBe(1);
    pass(12 * 3_600 * SECOND - 1);
    expect(mine()).toBe(1);
    pass(1);
    expect(result.current).toEqual(at(12, 26, 23));
    expect(vi.getTimerCount()).toBe(1);
    pass(24 * 3_600 * SECOND);
    expect(result.current).toEqual(at(12, 27, 23));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a window that comes back late aims at the midnight ahead of it", () => {
    const { result } = clockFrom(at(12, 26, 11), "Europe/Zurich");
    /* The machine slept: the clock went on, the timer did not. */
    vi.setSystemTime(at(12, 27, 22, 59, 50));
    act(() => void globalThis.dispatchEvent(new Event("focus")));
    expect(result.current).toEqual(at(12, 27, 22, 59, 50));
    pass(10 * SECOND);
    expect(result.current).toEqual(at(12, 27, 23));
    expect(vi.getTimerCount()).toBe(1);
  });
});
