import { describe, expect, it, vi } from "vitest";
import { startSyncScheduler } from "../../src/session/sync-scheduler.js";

/**
 * An admitted push must drain even when wall time jumped backward or the machine slept: the floor
 * between push drains measured wall time alone, so a correction an hour back swallowed the next
 * push for a whole period. The countdown now runs on whichever clock moved further.
 */

interface Harness {
  syncOnce: ReturnType<typeof vi.fn>;
  push: () => void;
}

async function withScheduler(body: (h: Harness) => Promise<void>): Promise<void> {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  vi.setSystemTime(Date.UTC(2026, 11, 28, 12, 0, 0));
  let pushCb: (() => void) | undefined;
  let lastDrive = Date.now();
  const syncOnce = vi.fn(async () => {
    lastDrive = Date.now();
  });
  const engine = {
    hydrate: async () => undefined,
    syncOnce,
    lastDriveAt: () => lastDrive,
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
      wake: null,
      pushWakes: (onWake) => {
        pushCb = onWake;
        return () => {};
      },
    });
    await body({ syncOnce, push: () => pushCb?.() });
  } finally {
    stop?.();
    vi.useRealTimers();
  }
}

async function prefixToTwoDrains(h: Harness): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  expect(h.syncOnce, "the first drain ran").toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(4000);
  h.push();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.syncOnce, "the first push drained at once").toHaveBeenCalledTimes(2);
}

describe("pushes after a clock correction and after sleep", () => {
  it("drains the push even after the clock went back an hour", async () => {
    await withScheduler(async (h) => {
      await prefixToTwoDrains(h);
      vi.setSystemTime(Date.now() - 3_600_000);
      await vi.advanceTimersByTimeAsync(8000);
      expect(h.syncOnce, "the poll after the correction ran").toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(4000);
      h.push();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.syncOnce, "the push after the correction was swallowed").toHaveBeenCalledTimes(4);
    });
  });

  it("drains the push after the machine slept", async () => {
    await withScheduler(async (h) => {
      await prefixToTwoDrains(h);
      vi.setSystemTime(Date.now() + 60_000);
      await vi.advanceTimersByTimeAsync(4000);
      h.push();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.syncOnce, "the push after the sleep was swallowed").toHaveBeenCalledTimes(3);
    });
  });

  it("keeps the floor between two close pushes", async () => {
    await withScheduler(async (h) => {
      await prefixToTwoDrains(h);
      await vi.advanceTimersByTimeAsync(4000);
      h.push();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.syncOnce, "a second close push must not drain").toHaveBeenCalledTimes(2);
    });
  });
});
