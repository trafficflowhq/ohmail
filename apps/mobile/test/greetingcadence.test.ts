/**
 * A late refusal of the greeting on a paired phone must not push the first mail check off the
 * plain cadence: a refusal landing mid-wait leaves the already-armed timer in place, and a
 * refusal at launch still lands the first check at the cadence.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepDraining } from "../src/net/drain-cadence";

function start() {
  let release!: (value: Response) => void;
  const hello = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const listen = (_path: string, _init: RequestInit): Promise<Response> => hello;
  const round = vi.fn(async () => 0);
  const stop = keepDraining({
    round,
    listen,
    lifecycle: { now: () => "active", subscribe: () => () => {} },
  });
  return { round, release, stop };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a late greeting refusal on a paired phone", () => {
  it("a refusal at 7,500 ms keeps the first check at 8,000 ms", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { round, release, stop } = start();
    try {
      await vi.advanceTimersByTimeAsync(7_500);
      release(new Response(null, { status: 503 }));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(499);
      expect(round, "the refusal fired a round early").toHaveBeenCalledTimes(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(round, "the refusal pushed the armed check off the cadence").toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("a refusal at launch still lands the first check at 8,000 ms", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { round, release, stop } = start();
    try {
      release(new Response(null, { status: 503 }));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(7_999);
      expect(round, "the refusal fired a round early").toHaveBeenCalledTimes(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(round, "the refusal at launch moved the first check").toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});