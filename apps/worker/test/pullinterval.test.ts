import { afterEach, expect, it, vi } from "vitest";
import { startSyncKickBell, type SyncKickBell } from "../src/sync-kick.js";

/**
 * A step of the wall clock must not stretch the pull interval: signal spacing, the recovery deadline
 * and the adaptive floor count elapsed time, so a jump of Date changes nothing.
 */

afterEach(() => { vi.useRealTimers(); });

async function pullAfter(jump: number): Promise<Array<[number, string]>> {
  vi.useFakeTimers({
    now: 1_770_000_000_000,
    toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const seen: Array<[number, string]> = [];
  let bell: SyncKickBell | null = null;
  try {
    bell = startSyncKickBell({
      floorMs: 3_000,
      quietFloorMs: 10_000,
      gapMs: 1_000,
      isStopped: () => false,
      pass: async (by) => {
        seen.push([performance.now(), by]);
        return false;
      },
    });
    bell.ring("account");
    await vi.advanceTimersByTimeAsync(100);
    vi.setSystemTime(Date.now() + jump);
    bell.ring("account");
    await vi.advanceTimersByTimeAsync(3_900);
    return seen;
  } finally {
    bell?.stop();
    vi.useRealTimers();
  }
}

it("a backward step of the wall clock keeps the signal and floor schedule", async () => {
  expect(await pullAfter(-60_000)).toEqual([[0, "signal"], [1_000, "signal"], [4_000, "floor"]]);
});

it("an untouched clock runs the same schedule", async () => {
  expect(await pullAfter(0)).toEqual([[0, "signal"], [1_000, "signal"], [4_000, "floor"]]);
});