/** @vitest-environment jsdom */
/**
 * A sleeping tab that shows again: a visibilitychange back to visible must refresh the mail check
 * clock and the calendar deadline reader, while one to hidden leaves both alone.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailboxActivity, useCheckClock } from "../../src/frame/sync-activity.js";
import { useCalendarWake } from "../../src/calendar/connection-notice.js";

/** Two minutes in ms: enough that a check from before the sleep is expired. */
const SLEPT = 120000;
const STALE = Date.parse("2026-12-26T09:00:00.000Z");

let view = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(STALE);
  view = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => view);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const show = () => {
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
};

describe("a sleeping tab that shows again refreshes check times", () => {
  it("a visibility change re-runs the mail check clock", () => {
    const box = {
      id: "north",
      status: "connected",
      initialImportCompletedAt: new Date(STALE).toISOString(),
      inboxCheckedAt: new Date(STALE).toISOString(),
      fetching: { behind: false },
    } as unknown as Parameters<typeof mailboxActivity>[0][number];
    const { result } = renderHook(() => {
      const now = Date.now();
      const rows = mailboxActivity([box], new Map(), true, now);
      useCheckClock(rows, false, now);
      return rows[0]!.live;
    });
    expect(result.current).toBe(true);

    vi.setSystemTime(STALE + SLEPT);
    view = "hidden";
    show();
    expect(result.current).toBe(true);

    view = "visible";
    show();
    expect(result.current).toBe(false);
  });

  it("a visibility change wakes the calendar deadline reader", () => {
    const deadline = STALE + 60000;
    const { result } = renderHook(() => {
      const overdue = Date.now() >= deadline;
      useCalendarWake(overdue ? Infinity : deadline);
      return overdue;
    });
    expect(result.current).toBe(false);

    vi.setSystemTime(STALE + SLEPT);
    show();
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
