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

describe("lock keys while a long letter loads", () => {
  it("keeps CapsLock alone from ending the pending offset", () => {
    const cap = { maximum: 0 };
    const sheet = cappedSheet(cap);
    mount(sheet, 350);
    expect(sheet.scrollTop).toBe(0);
    fireEvent.keyDown(sheet, { key: "CapsLock" });
    cap.maximum = 500;
    act(() => made[0].callback());
    expect(sheet.scrollTop).toBe(350);
  });

  it("keeps NumLock alone from ending the pending offset", () => {
    const cap = { maximum: 0 };
    const sheet = cappedSheet(cap);
    mount(sheet, 350);
    expect(sheet.scrollTop).toBe(0);
    fireEvent.keyDown(sheet, { key: "NumLock" });
    cap.maximum = 500;
    act(() => made[0].callback());
    expect(sheet.scrollTop).toBe(350);
  });

  it("ends the pending offset after Ctrl with a navigation key", () => {
    const cap = { maximum: 0 };
    const sheet = cappedSheet(cap);
    mount(sheet, 350);
    fireEvent.keyDown(sheet, { key: "ArrowDown", ctrlKey: true });
    cap.maximum = 500;
    act(() => made[0].callback());
    expect(sheet.scrollTop).toBe(0);
  });
});
