/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailboxActivity, useCheckClock } from "../../src/frame/sync-activity.js";
import { useCalendarWake } from "../../src/calendar/connection-notice.js";

/** Two days in ms: enough that a check from before the sleep is long expired. */
const AWAKE = 172800000;

describe("restored sleeping tab refreshes check deadlines", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("a persisted pageshow re-runs the mail check clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const box = {
      id: "north",
      status: "connected",
      initialImportCompletedAt: new Date(0).toISOString(),
      inboxCheckedAt: new Date(0).toISOString(),
      fetching: { behind: false },
    } as unknown as Parameters<typeof mailboxActivity>[0][number];
    const { result } = renderHook(() => {
      const now = Date.now();
      const rows = mailboxActivity([box], new Map(), true, now);
      useCheckClock(rows, false, now);
      return rows[0]!.live;
    });
    expect(result.current).toBe(true);

    vi.setSystemTime(AWAKE);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    });
    expect(result.current).toBe(true);

    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a persisted pageshow wakes the calendar deadline reader", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const deadline = 1801001;
    const { result } = renderHook(() => {
      const overdue = Date.now() >= deadline;
      useCalendarWake(overdue ? Infinity : deadline);
      return overdue;
    });
    expect(result.current).toBe(false);

    vi.setSystemTime(AWAKE);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
