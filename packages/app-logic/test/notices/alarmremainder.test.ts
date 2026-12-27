/**
 * Returning from suspension just before the deadline: the timer stops running while the page is
 * frozen but the wall clock moved. On focus or pageshow the wake must still ring at the promised
 * wall-clock minute, not a full interval after the return.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { scheduleNoticeWake } from "../../src/notices/notice-delivery.js";

const inertReader = {} as EntityReader;
const SCOPE = "morning-page";

describe("scheduleNoticeWake remainder", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("focus just before the deadline after a clock jump rings at the promised minute", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let seen: Array<[string, EntityReader]> = [];
    let firstDone = false;
    const stop = scheduleNoticeWake(
      {
        nextAtMs: () => (firstDone ? null : 60000),
        wake: (scope, reader) => {
          firstDone = true;
          seen = [...seen, [scope, reader]];
        },
      },
      SCOPE,
      inertReader,
    );
    try {
      vi.setSystemTime(59000);
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(999);
      expect(seen).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(seen).toEqual([[SCOPE, inertReader]]);
      vi.advanceTimersByTime(60000);
      expect(seen).toEqual([[SCOPE, inertReader]]);
    } finally {
      stop();
    }
  });

  it("focus at the start without a jump still wakes once at the full interval", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let wakes = 0;
    let firstDone = false;
    const stop = scheduleNoticeWake(
      {
        nextAtMs: () => (firstDone ? null : 60000),
        wake: () => {
          firstDone = true;
          wakes += 1;
        },
      },
      SCOPE,
      inertReader,
    );
    try {
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(60000);
      expect(wakes).toBe(1);
    } finally {
      stop();
    }
  });
});
