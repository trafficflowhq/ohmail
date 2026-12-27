import { expect, it, vi } from "vitest";
import { changeWait } from "../../src/session/change-wait.js";

/** Four prompt replies, then one reply that takes two seconds while the device clock steps back. */
it("paces the next check with monotonic time when a slow reply outlives a clock correction", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 12)));
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const stream = changeWait(async () => {
    calls += 1;
    if (calls === 4) {
      await held;
      vi.setSystemTime(Date.now() - 30_000);
    }
    return Response.json({ seq: "1" });
  });
  try {
    await vi.advanceTimersByTimeAsync(3_500);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(5);
  } finally {
    stream.close();
    vi.useRealTimers();
  }
});

/** Same replies with steady time: the prompt replies stay prompt. */
it("paces the next check the same when the clock keeps steady time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 12)));
  let calls = 0;
  const stream = changeWait(async () => {
    calls += 1;
    return Response.json({ seq: "1" });
  });
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(calls).toBe(5);
  } finally {
    stream.close();
    vi.useRealTimers();
  }
});
