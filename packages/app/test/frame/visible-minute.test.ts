/** @vitest-environment jsdom */
/**
 * A sleeping tab that becomes visible again: with timers suspended the clock jumps days ahead; a
 * visibilitychange back to visible refreshes the reading at once, while one to hidden leaves it alone.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNow } from "../../src/frame/minute-clock.js";

let view = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  view = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => view);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wakeTab = () => {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
};

it("refreshes on a visibility change and rests once unmounted", () => {
  const stale = Date.parse("2026-12-26T09:00:05.000Z");
  vi.setSystemTime(stale);
  const { result, unmount } = renderHook(() => useNow());
  expect(result.current).toBe(stale);

  /* The tab slept: the system clock jumped days ahead without the timers moving. */
  const fresh = Date.parse("2026-12-29T08:05:13.000Z");
  vi.setSystemTime(fresh);

  view = "hidden";
  wakeTab();
  expect(result.current).toBe(stale);

  view = "visible";
  wakeTab();
  expect(result.current).toBe(fresh);

  act(() => {
    vi.advanceTimersByTime(47_000);
  });
  expect(result.current).toBe(Date.parse("2026-12-29T08:06:00.000Z"));

  unmount();
  wakeTab();
  expect(vi.getTimerCount()).toBe(0);
});
