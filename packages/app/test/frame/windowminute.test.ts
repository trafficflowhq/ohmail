/** @vitest-environment jsdom */
/**
 * A day asleep with timers paused, then a visible window regains focus: the minute clock shows the new
 * time and the deadline check sees the time past. A hidden window gains focus but stays untouched.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCheckDeadline } from "../../src/frame/use-check-deadline.js";
import { useNow } from "../../src/frame/minute-clock.js";

let view = "visible";

const startStamp = Date.parse("2026-12-27T09:00:00.000Z");
const jumpStamp = Date.parse("2026-12-28T09:00:00.000Z");
const dueStamp = startStamp + 3_600_000;

beforeEach(() => {
  vi.useFakeTimers();
  view = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => view);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const focusWindow = () => {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
};

const renderDeadline = () =>
  renderHook(() => {
    const late = Date.now() >= dueStamp;
    useCheckDeadline(late ? Number.POSITIVE_INFINITY : dueStamp);
    return late;
  });

it("a visible window regains focus after a sleeping day and refreshes", () => {
  vi.setSystemTime(startStamp);
  const minute = renderHook(() => useNow());
  const deadline = renderDeadline();
  expect(minute.result.current).toBe(startStamp);
  expect(deadline.result.current).toBe(false);

  /* The window slept: the system clock jumped a day ahead without the timers moving. */
  vi.setSystemTime(jumpStamp);
  focusWindow();

  expect(minute.result.current).toBe(jumpStamp);
  expect(deadline.result.current).toBe(true);
});

it("a hidden window that regains focus leaves the stale readings alone", () => {
  view = "hidden";
  vi.setSystemTime(startStamp);
  const minute = renderHook(() => useNow());
  const deadline = renderDeadline();
  expect(minute.result.current).toBe(startStamp);
  expect(deadline.result.current).toBe(false);

  vi.setSystemTime(jumpStamp);
  focusWindow();

  expect(minute.result.current).toBe(startStamp);
  expect(deadline.result.current).toBe(false);

  act(() => {
    minute.unmount();
    deadline.unmount();
  });
  expect(vi.getTimerCount()).toBe(0);
});
