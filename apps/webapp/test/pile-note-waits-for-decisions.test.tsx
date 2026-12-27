/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePileNote, type PileNoteDoor } from "@ohmail/app-logic/lists/pile-note";
import { handOff, writePress } from "../../../packages/app-logic/src/screener/screener-presses.js";

/**
 * A NOTE ON NEWS THAT A DECISION IS ABOUT TO CHANGE SAYS NOTHING.
 *
 * Filing a sender into News from the Screener, then opening News, read "72 letters in News come from senders you
 * haven't screened yet" with "Screen 72" — the server had not been told yet, and the press would have sent the fresh
 * decision back to the Screener. It stayed until a reload. While a decision taken here waits out its Undo the note
 * says nothing, and once its rule lands the pile asks again.
 */

const SCOPE = "acct-1";
let listeners: Array<() => void> = [];
let rules: Array<{ id: string; updatedAt: string }> = [];
let total = 72;
let asks = 0;

const door: PileNoteDoor = {
  pileUnscreened: async () => { asks += 1; return { total, atLeast: false }; },
  screenPileUnscreened: async () => 0,
  subscribe: (listener) => {
    listeners.push(listener);
    return () => { listeners = listeners.filter((l) => l !== listener); };
  },
  read: () => ({ list: <T,>(type: string) => (type === "rule" ? rules : []) as unknown as readonly T[] }),
  waitingOnOrganizer: () => [],
};

const notify = () => { for (const l of listeners) l(); };

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  listeners = [];
  rules = [];
  total = 72;
  asks = 0;
});
afterEach(() => { vi.useRealTimers(); });

it("says nothing while a decision taken here waits out its Undo, and asks again once its rule lands", async () => {
  writePress({
    v: 2, press: "press-1", owner: "this tab", at: Date.now(),
    rows: [{
      key: "key-1",
      intent: {
        v: 1, id: "rep-1", dest: "reads", read: false, scope: "sender", quiet: false, at: Date.now(), derived: true,
        heldIds: ["m1"], from: { name: null, address: ["news", "beacon.example"].join("@") },
      },
    }],
  }, SCOPE);
  const hook = renderHook(() => usePileNote(door, "news", true, () => {}, SCOPE));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(asks).toBe(1);
  expect(hook.result.current, "a count the decision is about to change was offered").toBeNull();

  // The Undo ran out: the decision is sent, the journal empties, and its rule arrives.
  handOff("press-1", "rep-1", SCOPE);
  total = 0;
  rules = [{ id: "rule-1", updatedAt: "2026-11-30T22:00:00.000Z" }];
  await act(async () => { notify(); await vi.advanceTimersByTimeAsync(1100); });
  expect(asks).toBe(2);
  expect(hook.result.current).toBeNull();
  hook.unmount();
});

it("still offers the count when nothing taken here is on its way", async () => {
  const hook = renderHook(() => usePileNote(door, "news", true, () => {}, SCOPE));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(hook.result.current?.count).toBe(72);
  hook.unmount();
});
