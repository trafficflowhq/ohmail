/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";

describe("the clock when a new zone crosses midnight", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T22:30:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("refreshes at once when the chosen zone is already on a new day", () => {
    const { result, rerender, unmount } = renderHook(
      ({ zone }: { zone: string }) => useDayClock(null, zone),
      { initialProps: { zone: "UTC" } },
    );
    expect(result.current.toISOString()).toBe("2026-12-20T22:30:00.000Z");

    // 23:30Z is past midnight in Zurich: the 21st is already there, no tick owed.
    vi.setSystemTime(new Date("2026-12-20T23:30:00Z"));
    rerender({ zone: "Europe/Zurich" });
    expect(result.current.toISOString()).toBe("2026-12-20T23:30:00.000Z");
    unmount();
  });

  it("keeps the same Date when the new zone still shows the same day", () => {
    const { result, rerender, unmount } = renderHook(
      ({ zone }: { zone: string }) => useDayClock(null, zone),
      { initialProps: { zone: "UTC" } },
    );
    const first = result.current;

    // 22:45Z is still the 20th in Zurich: nothing to refresh.
    vi.setSystemTime(new Date("2026-12-20T22:45:00Z"));
    rerender({ zone: "Europe/Zurich" });
    expect(result.current).toBe(first);
    unmount();
  });
});
