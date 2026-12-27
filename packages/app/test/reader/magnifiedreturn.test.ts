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

beforeEach(() => {
  made = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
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

/** A sheet that discards any offset write beyond its current maximum, like a loading body. */
function cappedSheet(cap: { maximum: number }): HTMLElement {
  const sheet = document.createElement("div");
  sheet.appendChild(document.createElement("div"));
  let stored = 0;
  Object.defineProperty(sheet, "scrollTop", {
    get: () => stored,
    set: (value: number) => {
      stored = Math.min(value, cap.maximum);
    },
    configurable: true,
  });
  return sheet;
}

function mount(sheet: HTMLElement, top: number) {
  return renderHook(
    (props: { sheet: HTMLElement; top: number }) => useFilterPosition(props.sheet, props.top),
    { initialProps: { sheet, top } },
  );
}

/** Mount fresh with the body too small for the saved offset, zoom with Ctrl, then let the sheet grow. */
function mountAndZoom(key: string): number {
  const cap = { maximum: 0 };
  const sheet = cappedSheet(cap);
  mount(sheet, 350);
  expect(sheet.scrollTop).toBe(0);
  fireEvent.keyDown(sheet, { key, ctrlKey: true });
  cap.maximum = 500;
  act(() => made[0].callback());
  return sheet.scrollTop;
}

describe("zoom keys while a loading letter keeps its place", () => {
  it("holds the saved offset through the Ctrl and plus zoom", () => {
    expect(mountAndZoom("+")).toBe(350);
  });

  it("holds the saved offset through the Ctrl and zero zoom", () => {
    expect(mountAndZoom("0")).toBe(350);
  });

  it("still ends the pending offset after a navigation chord with Ctrl", () => {
    const cap = { maximum: 0 };
    const sheet = cappedSheet(cap);
    mount(sheet, 350);
    fireEvent.keyDown(sheet, { key: "PageDown", ctrlKey: true });
    cap.maximum = 500;
    act(() => made[0].callback());
    expect(sheet.scrollTop).toBe(0);
  });
});
