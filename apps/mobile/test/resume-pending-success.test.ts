/**
 * A resume during a round in flight must not lose the change: the wake queues a single follow-up
 * after the round's success, so a returning phone sees the newer mailbox without waiting out an
 * idle interval — and backgrounding again before the round settles keeps the phone quiet.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepDraining, type AppLifecycle } from "../src/net/drain-cadence";

function start() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"], now: Date.UTC(2026, 11, 27, 9) });
  let status: string = "active";
  let version = 1;
  let listener: ((next: string) => void) | null = null;
  const seen: number[] = [];
  let release!: (value: number) => void;
  const first = new Promise<number>((resolve) => { release = resolve; });
  let calls = 0;
  const round = vi.fn((): Promise<number> => {
    calls += 1;
    seen.push(version);
    return calls === 1 ? first : Promise.resolve(0);
  });
  const lifecycle: AppLifecycle = {
    now: () => status,
    subscribe: (l) => { listener = l; return () => { listener = null; }; },
  };
  const stop = keepDraining({ round, lifecycle, changes: () => version });
  return {
    round,
    stop,
    seen,
    move: (next: string) => { status = next; listener?.(next); },
    advanceMailbox: () => { version = 2; },
    settle: () => release(0),
  };
}

afterEach(() => vi.useRealTimers());

describe("resuming during an old successful round", () => {
  it("queues a single follow-up after the round resolves", async () => {
    const world = start();
    try {
      await vi.advanceTimersByTimeAsync(8_000);
      expect(world.seen).toEqual([1]);
      world.move("background");
      world.advanceMailbox();
      world.move("active");
      world.move("active");
      expect(world.round).toHaveBeenCalledTimes(1);
      world.settle();
      await vi.advanceTimersByTimeAsync(0);
      expect(world.round, "the wake during the round was lost").toHaveBeenCalledTimes(2);
      expect(world.seen).toEqual([1, 2]);
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      world.stop();
      vi.useRealTimers();
    }
  });

  it("backgrounding again before the round settles keeps the phone quiet", async () => {
    const world = start();
    try {
      await vi.advanceTimersByTimeAsync(8_000);
      world.move("background");
      world.advanceMailbox();
      world.move("active");
      world.move("background");
      world.settle();
      await vi.advanceTimersByTimeAsync(0);
      expect(world.seen).toEqual([1]);
      expect(world.round).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      world.stop();
      vi.useRealTimers();
    }
  });
});