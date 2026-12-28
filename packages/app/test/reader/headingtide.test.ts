// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilterPosition } from "../../src/reader/reading-position.js";

let observed = new Set<Element>();
let callbacks: (() => void)[] = [];

beforeEach(() => {
  observed = new Set();
  callbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn((target: Element) => {
        observed.add(target);
      });
      disconnect = vi.fn(() => {
        observed.clear();
      });
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A pane with a header over a body: written offsets clamp to the heading height plus the free room. */
function headingPane(heading: () => number): { pane: HTMLElement; header: HTMLElement } {
  const pane = document.createElement("div");
  const header = document.createElement("div");
  pane.appendChild(header);
  pane.appendChild(document.createElement("div"));
  let held = 0;
  Object.defineProperty(pane, "scrollTop", {
    get: () => held,
    set: (value: number) => {
      held = Math.min(value, heading() + 780 - 600);
    },
    configurable: true,
  });
  return { pane, header };
}

describe("the conversation heading wraps", () => {
  it("clamps to the saved line while the heading is short", () => {
    let headingHeight = 70;
    const { pane } = headingPane(() => headingHeight);
    renderHook(() => useFilterPosition(pane, 300));
    expect(pane.scrollTop).toBe(250); // the saved 300 clamped under the small heading
  });

  it("returns to the saved line when only the heading grows", () => {
    let headingHeight = 70;
    const { pane, header } = headingPane(() => headingHeight);
    const view = renderHook(() => useFilterPosition(pane, 300));
    expect(pane.scrollTop).toBe(250);
    headingHeight = 130;
    act(() => {
      for (const callback of callbacks) if (observed.has(header)) callback();
    });
    expect(pane.scrollTop).toBe(300);
    expect(observed.size).toBe(0); // the restore landed, nothing left to watch
    view.unmount();

    // Control: after a wheel, even a late heading resize stays put.
    headingHeight = 70;
    const late = headingPane(() => headingHeight);
    renderHook(() => useFilterPosition(late.pane, 300));
    headingHeight = 130;
    fireEvent.wheel(late.pane);
    act(() => {
      for (const callback of callbacks) callback();
    });
    expect(late.pane.scrollTop).toBe(250);
    expect(observed.size).toBe(0);
  });
});
