import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { channelLocks } from "../../src/screener/channel-locks.js";

/** The stand-in for the browser's locks, over a real channel, by the clock alone. */
let at = 0;
const name = (): string => `unit-${at}`;
beforeEach(() => {
  at += 1;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const holdOf = () => {
  let free = (): void => {};
  const held = new Promise<void>((done) => {
    free = done;
  });
  return { held, free };
};

it("grants a name nobody answers for, and keeps it from the next tab until it is let go", async () => {
  const a = channelLocks(name())!;
  const b = channelLocks(name())!;
  const order: string[] = [];
  const first = holdOf();
  void a.request("press", () => {
    order.push("a");
    return first.held;
  });
  await wait(2_500);
  expect(order).toEqual(["a"]);
  void b.request("press", () => {
    order.push("b");
  });
  await wait(60_000);
  expect(order, "a held name was given away").toEqual(["a"]);
  first.free();
  await wait(2_500);
  expect(order).toEqual(["a", "b"]);
});

it("gives one name to one of two tabs that ask at the same moment", async () => {
  const running = new Set<string>();
  let most = 0;
  const ends: string[] = [];
  for (const tab of ["a", "b", "c"]) {
    void channelLocks(name())!.request("press", async () => {
      running.add(tab);
      most = Math.max(most, running.size);
      await new Promise((done) => setTimeout(done, 1_000));
      running.delete(tab);
      ends.push(tab);
    });
  }
  await wait(60_000);
  expect(most).toBe(1);
  expect(ends.sort()).toEqual(["a", "b", "c"]);
});

it("an aborted request is never granted", async () => {
  const a = channelLocks(name())!;
  const b = channelLocks(name())!;
  const first = holdOf();
  void a.request("press", () => first.held);
  await wait(2_500);
  const stop = new AbortController();
  const taken = vi.fn();
  const asked = b.request("press", { signal: stop.signal }, taken).then(
    () => "granted",
    () => "aborted",
  );
  await wait(2_500);
  stop.abort();
  first.free();
  await wait(60_000);
  expect(await asked).toBe("aborted");
  expect(taken).not.toHaveBeenCalled();
});

it("a page without a channel has no stand-in", () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  expect(channelLocks("unit")).toBeNull();
});

it("a name of its own is held from the first moment, before anybody could ask", async () => {
  const a = channelLocks(name())!;
  const b = channelLocks(name())!;
  const mine = holdOf();
  const taken = vi.fn();
  a.own!("mine", () => mine.held);
  void b.request("mine", taken);
  await wait(60_000);
  expect(taken).not.toHaveBeenCalled();
  mine.free();
  await wait(2_500);
  expect(taken).toHaveBeenCalledOnce();
});
