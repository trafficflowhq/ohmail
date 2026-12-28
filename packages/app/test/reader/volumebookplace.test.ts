// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilterPosition } from "../../src/reader/reading-position.js";

type Observer = { callback: () => void };
let made: Observer[] = [];

beforeEach(() => {
  made = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: () => void) {
        made.push({ callback });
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
    {
      initialProps: { sheet, top },
    },
  );
}

/** Mount with the sheet capped below the saved offset, press one key, then let the sheet grow past the offset. */
function mountPressThenGrow(key: string): number {
  const cap = { maximum: 20 };
  const sheet = cappedSheet(cap);
  mount(sheet, 240);
  expect(sheet.scrollTop).toBe(20);
  fireEvent.keyDown(sheet, { key });
  cap.maximum = 350;
  act(() => made[0].callback());
  return sheet.scrollTop;
}

describe("volume keys while a loading letter keeps its place", () => {
  it("holds the saved offset through the volume-up key", () => {
    expect(mountPressThenGrow("AudioVolumeUp")).toBe(240);
  });

  it("holds the saved offset through the volume-down key", () => {
    expect(mountPressThenGrow("AudioVolumeDown")).toBe(240);
  });

  it("holds the saved offset through the mute key", () => {
    expect(mountPressThenGrow("AudioVolumeMute")).toBe(240);
  });

  it("still ends the pending offset after a plain PageDown", () => {
    expect(mountPressThenGrow("PageDown")).toBe(20);
  });
});
