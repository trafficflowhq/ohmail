/**
 * A wake that stops the schedule must not let the timer arm itself again from inside its own
 * callback. Once stopped, nothing else fires; without cancellation the wake keeps coming until
 * nextAtMs runs out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { scheduleNoticeWake } from "../../src/notices/notice-delivery.js";

const inertReader = {} as EntityReader;
const SCOPE = "morning-page";

describe("scheduleNoticeWake retire", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a wake that calls the returned stop leaves no pending timer and no second wake", () => {
    vi.useFakeTimers();
    const seen: Array<[string, EntityReader]> = [];
    let stop: () => void = () => undefined;
    stop = scheduleNoticeWake(
      {
        nextAtMs: () => Date.now() + 10,
        wake: (scope, reader) => {
          seen.push([scope, reader]);
          stop();
        },
      },
      SCOPE,
      inertReader,
    );
    vi.advanceTimersByTime(30);
    expect(seen).toEqual([[SCOPE, inertReader]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("without cancellation two successive wakes come, then the schedule ends when the time runs out", () => {
    vi.useFakeTimers();
    let remaining = 2;
    let wakes = 0;
    const stop = scheduleNoticeWake(
      {
        nextAtMs: () => (remaining > 0 ? Date.now() + 10 : null),
        wake: () => {
          wakes += 1;
          remaining -= 1;
        },
      },
      SCOPE,
      inertReader,
    );
    vi.advanceTimersByTime(25);
    expect(wakes).toBe(2);
    stop();
  });

  it("stopping twice before the first deadline gives no wake at all", () => {
    vi.useFakeTimers();
    const wake = vi.fn();
    const stop = scheduleNoticeWake(
      {
        nextAtMs: () => Date.now() + 10,
        wake,
      },
      SCOPE,
      inertReader,
    );
    stop();
    stop();
    vi.advanceTimersByTime(30);
    expect(wake).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
