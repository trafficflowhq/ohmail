import { describe, expect, it, vi } from "vitest";
import { startSyncScheduler, WAKE_STREAM_CLOSED } from "../../src/session/sync-scheduler.js";

/**
 * A REFUSED STREAM IS ASKED FOR AGAIN A MINUTE ON, AND THE MINUTE IS MEASURED ON A CLOCK THE
 * DEVICE CANNOT MOVE BACKWARDS. The cooldown read only the wall clock, so a correction that put
 * wall time an hour back froze the re-ask until the wall caught up. Elapsed time is now the larger
 * of the wall's and the monotonic one, so a backwards correction cannot strand the stream.
 */

interface FakeStream {
  readyState: number;
  addEventListener(type: "open" | "ready" | "ping" | "sync" | "error", listener: () => void): void;
  close: () => void;
  fireError: () => void;
}

async function runCase(backTheClockHour: boolean): Promise<void> {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  vi.setSystemTime(Date.UTC(2026, 11, 26, 12, 0, 0));
  const streams: FakeStream[] = [];
  const wake = (): FakeStream => {
    const errors: Array<() => void> = [];
    const stream: FakeStream = {
      readyState: 0,
      addEventListener: (type, listener) => {
        if (type === "error") errors.push(listener);
      },
      close: vi.fn(),
      fireError: () => {
        for (const listener of errors) listener();
      },
    };
    streams.push(stream);
    return stream;
  };
  const reportSyncFailure = vi.fn();
  const engine = {
    hydrate: async () => undefined,
    syncOnce: async () => undefined,
    prefetchRecentBodies: () => {},
    stopEagerBodies: () => {},
    reportSyncFailure,
  } as unknown as Parameters<typeof startSyncScheduler>[0];
  let stop: (() => void) | undefined;
  try {
    stop = startSyncScheduler(engine, {
      visibility: null,
      online: null,
      gate: null,
      renewals: null,
      wake,
    });
    await vi.advanceTimersByTimeAsync(0);
    streams[0]!.readyState = WAKE_STREAM_CLOSED;
    streams[0]!.fireError();
    if (backTheClockHour) vi.setSystemTime(Date.UTC(2026, 11, 26, 11, 0, 0));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(streams.length, "asked again inside the minute").toBe(1);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(streams.length, "the re-ask never landed").toBe(2);
    expect(reportSyncFailure).not.toHaveBeenCalled();
  } finally {
    stop?.();
    vi.useRealTimers();
  }
}

describe("a refused stream after the device clock is corrected", () => {
  it("is asked again once a monotonic minute passed even with wall time back an hour", async () => {
    await runCase(true);
  });
  it("is asked again once a minute with the clock unchanged", async () => {
    await runCase(false);
  });
});
