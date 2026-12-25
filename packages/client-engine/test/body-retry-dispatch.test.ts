import { describe, expect, it, vi } from "vitest";
import { createSessionBodyDoor } from "../src/session-body.js";

/**
 * A retry whose ask throws synchronously must not disturb the ask already pending:
 * the generation is recorded only after a successful dispatch, so the pending ask's
 * later answer still settles the key.
 */

/** Hand-driven asks: every dispatch's promise resolves from the test, in any order. */
function deferredRig() {
  const pending: Array<{ resolve: (o: string) => void; reject: (e: unknown) => void }> = [];
  const ask = (): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  return { ask, pending };
}

/** Let a resolved ask's completion handlers run — a handful of microtask turns, no timers. */
const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("createSessionBodyDoor — a synchronous throw from a retry leaves the pending ask alive", () => {
  it("the pending first ask still settles after a retry's ask threw before dispatching", async () => {
    const onChange = vi.fn();
    const door = createSessionBodyDoor<string>({ onChange });
    const { ask, pending } = deferredRig();
    expect(door.open("cedar", ask)).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    const before = door.snapshot();

    expect(() =>
      door.open(
        "cedar",
        () => {
          throw new Error("the retry refused before dispatching");
        },
        { retry: true },
      ),
    ).toThrow("the retry refused before dispatching");
    // The session is untouched: the very same map, and no further notification.
    expect(door.snapshot()).toBe(before);
    expect(onChange).toHaveBeenCalledTimes(1);

    // The original ask — still pending, its generation never taken over — settles.
    pending[0]!.resolve("the cedar body");
    await flush();
    expect(door.held("cedar")).toEqual({ phase: "settled", outcome: "the cedar body" });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("a live retry still owns the key; a throw on a fresh key costs no attempt number", async () => {
    const onChange = vi.fn();
    const door = createSessionBodyDoor<string>({ onChange });
    const { ask, pending } = deferredRig();
    expect(door.open("cedar", ask)).toBe(true);
    expect(door.open("cedar", ask, { retry: true })).toBe(true);
    expect(door.held("cedar")).toEqual({ phase: "loading", attempt: 2 });
    // The original resolves while the retry is pending — its answer is dropped.
    pending[0]!.resolve("the stale answer");
    await flush();
    expect(door.held("cedar")).toEqual({ phase: "loading", attempt: 2 });
    pending[1]!.resolve("the retry's answer");
    await flush();
    expect(door.held("cedar")).toEqual({ phase: "settled", outcome: "the retry's answer" });

    // A fresh key whose first ask throws synchronously: nothing held, and the
    // next successful dispatch is still the first attempt.
    const fresh = createSessionBodyDoor<string>({ onChange: () => {} });
    expect(() =>
      fresh.open("birch", () => {
        throw new Error("no answer at all");
      }),
    ).toThrow("no answer at all");
    expect(fresh.held("birch")).toBeUndefined();
    expect(fresh.open("birch", ask)).toBe(true);
    expect(fresh.held("birch")).toEqual({ phase: "loading", attempt: 1 });
  });
});