/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";

describe("restoring a frozen tab refreshes the day", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the new day at once when a persisted pageshow arrives", () => {
    const { result, unmount } = renderHook(() => useDayClock(null, "UTC"));
    expect(result.current.toISOString()).toBe("2026-12-24T12:00:00.000Z");

    // A tab frozen since the 24th comes back on the 27th: the persisted pageshow must look at once.
    vi.setSystemTime(new Date("2026-12-27T13:00:00Z"));
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current.toISOString()).toBe("2026-12-27T13:00:00.000Z");

    // Restored again an hour later on the same day: the identical Date stays on screen.
    vi.setSystemTime(new Date("2026-12-27T14:00:00Z"));
    const before = result.current;
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current).toBe(before);
    unmount();
  });
});
