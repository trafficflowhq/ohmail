/** @vitest-environment jsdom */
/**
 * THE STALE OFFER: a count from the device before a rule arrived from another device is not this
 * one's; when the rule lands the note shows nothing until the read that follows lands.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PileNoteDoor } from "../../src/lists/pile-note.js";
import { usePileNote } from "../../src/lists/pile-note.js";

let door: PileNoteDoor;
let notify: () => void;
let reader: { id: string; updatedAt: string };
let calls = 0;
let releases: Array<(v: { total: number; atLeast: boolean } | null) => void> = [];

beforeEach(() => {
  calls = 0;
  releases = [];
  reader = { id: "first-rule", updatedAt: "2026-12-01T09:00:00Z" };
  door = {
    pileUnscreened: () =>
      new Promise((resolve) => {
        calls += 1;
        releases.push(resolve);
      }),
    screenPileUnscreened: async () => 0,
    subscribe: (listener) => {
      notify = listener;
      return () => undefined;
    },
    read: () => ({ list: () => [reader] as unknown as readonly { id: string; updatedAt: string }[] }),
  };
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the offer after a rule arrives", () => {
  it("retires the read begun before the rule and re-asks", async () => {
    const { result } = renderHook(() => usePileNote(door, "news", true, () => undefined, null));
    await act(async () => undefined);
    reader = { id: "second-rule", updatedAt: "2026-12-02T09:00:00Z" };
    act(() => notify());
    await act(async () => {
      releases[0]?.({ total: 8, atLeast: false });
    });
    expect(result.current, "the stale count is gone at once").toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(calls, "a fresh read began").toBe(2);
    expect(result.current, "the second read still answers nothing").toBeNull();
    await act(async () => {
      releases[1]?.({ total: 3, atLeast: false });
    });
    expect(calls, "two reads in all").toBe(2);
    expect(result.current?.count).toBe(3);
  });

  it("keeps a shown count when nothing about the rules changed", async () => {
    const { result } = renderHook(() => usePileNote(door, "receipts", true, () => undefined, null));
    await act(async () => {
      releases[0]?.({ total: 8, atLeast: false });
    });
    expect(result.current?.count).toBe(8);
    act(() => notify());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(calls, "an unchanged notification asks nothing").toBe(1);
    expect(result.current?.count).toBe(8);
    reader = { id: "first-rule", updatedAt: "2026-12-21T09:00:00Z" };
    act(() => notify());
    expect(result.current, "the shown count is retired at once").toBeNull();
  });
});
