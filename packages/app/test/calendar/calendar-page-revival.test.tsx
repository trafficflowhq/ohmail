/** @vitest-environment jsdom */
/**
 * A frozen tab wakes days later: a persisted pageshow must take the new instant at once, not wait for the next
 * minute tick the suspended clock owes it.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useNow } from "../../src/calendar/where.js";

describe("useNow when the page wakes up", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes the new instant from a persisted pageshow and aligns the next minute", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T10:00:10.000Z"));
    const { result, unmount } = renderHook(() => useNow());
    expect(result.current).toBe(Date.parse("2026-12-22T10:00:10.000Z"));

    vi.setSystemTime(new Date("2026-12-25T10:00:55.000Z"));
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current).toBe(Date.parse("2026-12-25T10:00:55.000Z"));
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(Date.parse("2026-12-25T10:01:00.000Z"));
    unmount();
  });

  it("keeps the prior instant and no timers while inactive", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T10:00:10.000Z"));
    const { result, rerender, unmount } = renderHook(({ active }) => useNow(active), {
      initialProps: { active: true },
    });

    rerender({ active: false });
    vi.setSystemTime(new Date("2026-12-23T10:00:10.000Z"));
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current).toBe(Date.parse("2026-12-22T10:00:10.000Z"));
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });
});
