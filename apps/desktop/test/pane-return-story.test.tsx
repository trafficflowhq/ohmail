/** @vitest-environment jsdom */
/**
 * A settings pane follows its newest reader across hidden days and a swap of readers.
 * The reread runs on focus, on being shown again, and on every tick, but only while the
 * window is visible; swapping the callback must never fire the old one, and after
 * unmount the pane goes quiet for good.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

import { useWindowReturn } from "../src/window-return";

const EVERY_MS = 1000;

describe("pane return story", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("rereads only the newest reader while the window is shown", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 12, 9, 0, 0));
    let state: "visible" | "hidden" = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);

    const spyA = vi.fn();
    const spyB = vi.fn();
    const counted = { a: 0, b: 0 };
    let which = 0; // 0: reader A is newest, 1: reader B is newest
    const bump = (): void => {
      if (which === 0) counted.a += 1;
      else counted.b += 1;
    };

    const { rerender, unmount } = renderHook(
      ({ reader }: { reader: () => void }): void => {
        useWindowReturn(reader, EVERY_MS);
      },
      { initialProps: { reader: spyA } },
    );

    // Setup: two days pass while hidden, focus adds nothing, the reader swaps A to B,
    // then the window is shown again and the newest reader rereads once.
    act(() => { vi.setSystemTime(new Date(2026, 0, 14, 9, 0, 0)); });
    act(() => { window.dispatchEvent(new Event("focus")); });
    act(() => { rerender({ reader: spyB }); });
    which = 1;
    expect(spyA).not.toHaveBeenCalled();
    expect(spyB).not.toHaveBeenCalled();
    state = "visible";
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(spyB).toHaveBeenCalledTimes(1);
    expect(spyA).toHaveBeenCalledTimes(0);
    counted.b = 1;

    // 24 draws per seed: show or hide with an event, focus, a tick, or swap readers.
    for (const seed of [91, 92]) {
      let s = seed;
      for (let step = 0; step < 24; step += 1) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        const pick = Math.floor((s / 4294967296) * 4);
        if (pick === 0) {
          state = state === "hidden" ? "visible" : "hidden";
          act(() => { document.dispatchEvent(new Event("visibilitychange")); });
          if (state === "visible") bump();
        } else if (pick === 1) {
          act(() => { window.dispatchEvent(new Event("focus")); });
          if (state === "visible") bump();
        } else if (pick === 2) {
          act(() => { vi.advanceTimersByTime(EVERY_MS); });
          if (state === "visible") bump();
        } else {
          act(() => { rerender({ reader: which === 0 ? spyB : spyA }); });
          which = 1 - which;
        }
        if (spyA.mock.calls.length !== counted.a || spyB.mock.calls.length !== counted.b) {
          throw new Error(
            `seed ${seed} step ${step}: expected A ${counted.a} and B ${counted.b}, `
              + `saw A ${spyA.mock.calls.length} and B ${spyB.mock.calls.length}`,
          );
        }
      }
    }

    // Unmounted: shown again, both events, two seconds of ticks — still nothing.
    const settled = { a: spyA.mock.calls.length, b: spyB.mock.calls.length };
    act(() => { unmount(); });
    state = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    act(() => { vi.advanceTimersByTime(2000); });
    expect(spyA).toHaveBeenCalledTimes(settled.a);
    expect(spyB).toHaveBeenCalledTimes(settled.b);
  });
});