/** @vitest-environment jsdom */
/**
 * THE STALE OFFER: a count read while the organizer was waiting is not this pile's answer; when the
 * wait ends the note shows nothing until the read that follows shows a fresh count.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PileNoteDoor } from "../../src/lists/pile-note.js";
import { usePileNote } from "../../src/lists/pile-note.js";

let door: PileNoteDoor;
let notify: () => void;
let waiting = true;
let calls = 0;
let releases: Array<(v: { total: number; atLeast: boolean } | null) => void> = [];

beforeEach(() => {
  calls = 0;
  releases = [];
  waiting = true;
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
    waitingOnOrganizer: () => (waiting ? [{ state: "waiting" as const }] : []),
  };
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the answer after the wait ends", () => {
  it("keeps the stale count out of news until the fresh read lands", async () => {
    const { result } = renderHook(() => usePileNote(door, "news", true, () => undefined, null));
    await act(async () => undefined);
    // The wait ends before the first promise answers.
    waiting = false;
    act(() => notify());
    await act(async () => {
      releases[0]?.({ total: 8, atLeast: false });
    });
    expect(result.current, "the count from while the wait stood").toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(result.current, "still no offer during the last millisecond").toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      releases[1]?.({ total: 3, atLeast: false });
    });
    expect(calls, "one read at once, one after the wait").toBe(2);
    expect(result.current?.count).toBe(3);
  });
});
