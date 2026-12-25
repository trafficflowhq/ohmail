/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailboxActivity, useCheckClock, type ActivityRow } from "../../src/frame/sync-activity.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("check clock catch-up", () => {
  it("shows zero once the device clock catches up with a future check", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const box = {
      id: "north",
      status: "connected",
      initialImportCompletedAt: new Date(0).toISOString(),
      inboxCheckedAt: new Date(45000).toISOString(),
    } as unknown as Parameters<typeof mailboxActivity>[0][number];
    const { result } = renderHook(() => {
      const now = Date.now();
      const rows = mailboxActivity([box], new Map(), true, now);
      useCheckClock(rows, true, now);
      return rows[0]!.age;
    });
    expect(result.current).toBe(-45000);

    act(() => {
      vi.advanceTimersByTime(14999);
    });
    expect(result.current).toBe(-45000);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(0);
  });

  it("schedules no timer while the card is closed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const rows = [
      { age: -45000, live: false, issue: null, loading: false, due: 0, percent: null, m: {} },
    ] as ActivityRow[];
    renderHook(() => useCheckClock(rows, false, Date.now()));
    expect(vi.getTimerCount()).toBe(0);
  });
});
