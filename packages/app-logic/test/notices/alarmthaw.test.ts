/**
 * A frozen page: the wall clock passes the armed deadline without the timer running. On pageshow
 * or focus the due wake must run at once, exactly once, and stopping the schedule silences both
 * events afterwards.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { scheduleNoticeWake } from "../../src/notices/notice-delivery.js";

const inertReader = {} as EntityReader;
const SCOPE = "morning-page";

describe("scheduleNoticeWake thaw", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("pageshow then focus past the deadline gives one immediate wake and nothing after", () => {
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
    vi.setSystemTime(65000);
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    expect(seen).toEqual([[SCOPE, inertReader]]);
    vi.advanceTimersByTime(60000);
    expect(seen).toEqual([[SCOPE, inertReader]]);
    stop();
  });

  it("an early focus gives nothing, the timer wakes once, and stop silences both events", () => {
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
    window.dispatchEvent(new Event("focus"));
    expect(wakes).toBe(0);
    vi.advanceTimersByTime(60000);
    expect(wakes).toBe(1);
    stop();
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    expect(wakes).toBe(1);
  });
});
