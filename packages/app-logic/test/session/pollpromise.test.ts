import { describe, expect, it, vi } from "vitest";
import { startSyncScheduler } from "../../src/session/sync-scheduler.js";

/**
 * A wake between two drains must not SLIDE the next one. The armed timer was recorded on the wall
 * clock, so a correction that moved wall time back an hour made "is something already armed?"
 * read false: the next drain was re-armed a full poll period later than it already was. The
 * countdown is now kept on the monotonic clock a correction cannot move.
 */

interface FakeStream {
  readyState: number;
  addEventListener(type: string, listener: () => void): void;
  close: () => void;
}

async function runCase(what: "error" | "push", backTheClockHour: boolean): Promise<void> {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  const start = Date.UTC(2026, 11, 26, 12, 0, 0);
  vi.setSystemTime(start);
  const errors: Array<() => void> = [];
  let pushCb: (() => void) | undefined;
  const stream: FakeStream = {
    readyState: 0,
    addEventListener: (type, listener) => {
      if (type === "error") errors.push(listener);
    },
    close: vi.fn(),
  };
  const syncOnce = vi.fn(async () => undefined);
  const engine = {
    hydrate: async () => undefined,
    syncOnce,
    lastDriveAt: () => start,
    prefetchRecentBodies: () => {},
    stopEagerBodies: () => {},
    reportSyncFailure: vi.fn(),
  } as unknown as Parameters<typeof startSyncScheduler>[0];
  let stop: (() => void) | undefined;
  try {
    stop = startSyncScheduler(engine, {
      visibility: null,
      online: null,
      gate: null,
      renewals: null,
      wake: () => stream,
      pushWakes: (onWake) => {
        pushCb = onWake;
        return () => {};
      },
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(syncOnce, "the first drain ran").toHaveBeenCalledTimes(1);
    if (backTheClockHour) vi.setSystemTime(Date.now() - 3_600_000);
    if (what === "error") errors[0]!();
    else pushCb?.();
    await vi.advanceTimersByTimeAsync(4999);
    expect(syncOnce, "the wake moved the next drain later").toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(syncOnce, "the next drain was lost").toHaveBeenCalledTimes(2);
  } finally {
    stop?.();
    vi.useRealTimers();
  }
}

describe("a wake between two drains", () => {
  it.each([
    ["error", true, "a stream error after the clock went back an hour"],
    ["push", true, "a push after the clock went back an hour"],
    ["error", false, "a stream error with the clock unchanged"],
  ] as const)("%s keeps the next drain on time", async (what, rolledBack) => {
    await runCase(what, rolledBack);
  });
});
