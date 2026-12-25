/** @vitest-environment jsdom */
/**
 * The clock the body reads now by must turn over at midnight itself, not at some fixed gap after it last looked,
 * so a minute change at the turn shows the new minute at once and stays exact after that.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useNow } from "../../src/calendar/where.js";

describe("useNow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("turns the minute over at midnight itself, not a full minute late", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T23:59:59.000Z"));
    const { result, unmount } = renderHook(() => useNow());
    expect(result.current).toBe(Date.parse("2026-12-25T23:59:59.000Z"));

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(Date.parse("2026-12-26T00:00:00Z"));

    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(result.current).toBe(Date.parse("2026-12-26T00:01:00Z"));
    unmount();
  });

  it("keeps the last timestamp while inactive", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T23:59:59.000Z"));
    const { result, rerender, unmount } = renderHook(({ active }) => useNow(active), {
      initialProps: { active: true },
    });

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(Date.parse("2026-12-26T00:00:00Z"));

    rerender({ active: false });
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(result.current).toBe(Date.parse("2026-12-26T00:00:00Z"));
    unmount();
  });
});
