// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilterPosition } from "../../src/reader/reading-position.js";

type Observer = {
  callback: () => void;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};
let made: Observer[] = [];
let watched = new Set<Element>();

beforeEach(() => {
  made = [];
  watched = new Set();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn((target: Element) => {
        watched.add(target);
      });
      disconnect = vi.fn(() => {
        watched.clear();
      });
      constructor(callback: () => void) {
        made.push({ callback, observe: this.observe, disconnect: this.disconnect });
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A pane whose visible height moves: written offsets clamp to the letter minus the height. */
function paneClampedByHeight(height: () => number): HTMLElement {
  const pane = document.createElement("div");
  pane.appendChild(document.createElement("div"));
  let held = 0;
  Object.defineProperty(pane, "scrollTop", {
    get: () => held,
    set: (value: number) => {
      held = Math.min(value, 900 - height());
    },
    configurable: true,
  });
  return pane;
}

/** Fire the resize callbacks of observers that watch a given element. */
function fireFor(target: Element) {
  for (const observer of made) {
    if (observer.observe.mock.calls.some(([element]) => element === target)) observer.callback();
  }
}

describe("the reading pane gets shorter", () => {
  it("returns to the saved line once the pane can hold it again", () => {
    let height = 700;
    const pane = paneClampedByHeight(() => height);
    renderHook(() => useFilterPosition(pane, 350));
    expect(pane.scrollTop).toBe(200); // the saved 350 clamped to the tall pane
    expect(watched.has(pane)).toBe(true);
    height = 500;
    act(() => fireFor(pane));
    expect(pane.scrollTop).toBe(350);
    expect(watched.size).toBe(0); // the restore landed, nothing left to watch
  });

  it("stays clamped after a wheel, even for a late resize callback", () => {
    let height = 700;
    const pane = paneClampedByHeight(() => height);
    renderHook(() => useFilterPosition(pane, 350));
    const late = made[0].callback;
    fireEvent.wheel(pane);
    height = 500;
    act(() => late());
    expect(pane.scrollTop).toBe(200);
  });
});
