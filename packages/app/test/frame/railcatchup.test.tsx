/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailboxActivity, useCheckClock } from "../../src/frame/sync-activity.js";

const BASE = Date.parse("2026-12-28T12:00Z");

describe("closed rail catches up when the device clock does", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("a closed mailbox turns live once its future check is in the past", () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    const box = {
      id: "north",
      status: "connected",
      initialImportCompletedAt: new Date(BASE).toISOString(),
      inboxCheckedAt: new Date(BASE + 45000).toISOString(),
      fetching: { behind: false },
    } as unknown as Parameters<typeof mailboxActivity>[0][number];
    const { result } = renderHook(() => {
      const now = Date.now();
      const rows = mailboxActivity([box], new Map(), true, now);
      useCheckClock(rows, false, now);
      return rows[0]!.live;
    });
    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(15000);
    });
    expect(result.current).toBe(true);
  });

  it("a mailbox whose checks lag behind arms no closed-rail timer", () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    const box = {
      id: "north",
      status: "connected",
      initialImportCompletedAt: new Date(BASE).toISOString(),
      inboxCheckedAt: new Date(BASE + 45000).toISOString(),
      fetching: { behind: true },
    } as unknown as Parameters<typeof mailboxActivity>[0][number];
    const before = vi.getTimerCount();
    renderHook(() => {
      const now = Date.now();
      const rows = mailboxActivity([box], new Map(), true, now);
      useCheckClock(rows, false, now);
      return rows[0]!.live;
    });
    expect(vi.getTimerCount()).toBe(before);
  });
});
