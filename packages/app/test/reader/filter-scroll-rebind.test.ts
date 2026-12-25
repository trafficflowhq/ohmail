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

/** A sheet whose offset writes all land at zero while its body has not loaded. */
function clampedSheet(onWrite: (value: number) => void): HTMLElement {
  const sheet = document.createElement("div");
  sheet.appendChild(document.createElement("div"));
  Object.defineProperty(sheet, "scrollTop", {
    get: () => 0,
    set: (value: number) => onWrite(value),
    configurable: true,
  });
  return sheet;
}

/** A sheet that keeps whatever offset it is given. */
function writableSheet(): HTMLElement {
  const sheet = document.createElement("div");
  sheet.appendChild(document.createElement("div"));
  let top = 0;
  Object.defineProperty(sheet, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
    },
    configurable: true,
  });
  return sheet;
}

function mount(sheet: HTMLElement, top: number | undefined) {
  return renderHook(
    (props: { sheet: HTMLElement; top: number | undefined }) => useFilterPosition(props.sheet, props.top),
    {
      initialProps: { sheet, top },
    },
  );
}

describe("a loading sheet replaced by another", () => {
  it("moves the saved offset onto the sheet that follows the clamped one", () => {
    const writes = vi.fn();
    const first = clampedSheet(writes);
    const view = mount(first, 350);
    expect(first.scrollTop).toBe(0); // the saved offset did not fit on the clamped sheet
    const second = writableSheet();
    view.rerender({ sheet: second, top: 350 });
    expect(second.scrollTop).toBe(350);
    expect(made[0].disconnect).toHaveBeenCalledOnce();
    // A late resize of the first sheet must do nothing.
    act(() => made[0].callback());
    expect(second.scrollTop).toBe(350);
    expect(writes).toHaveBeenCalledTimes(1);
  });

  it("leaves the sheet that follows alone after a wheel on a clamped one", () => {
    const first = clampedSheet(() => {});
    const view = mount(first, 350);
    fireEvent.wheel(first);
    const second = writableSheet();
    view.rerender({ sheet: second, top: 350 });
    expect(second.scrollTop).toBe(0);
    expect(made).toHaveLength(1);
  });

  it("leaves the sheet that follows alone after a pointer press on a clamped one", () => {
    const first = clampedSheet(() => {});
    const view = mount(first, 350);
    fireEvent.pointerDown(first);
    const second = writableSheet();
    view.rerender({ sheet: second, top: 350 });
    expect(second.scrollTop).toBe(0);
  });

  it("restores nothing onto a sheet after a fit already landed", () => {
    const first = writableSheet();
    const view = mount(first, 350);
    expect(first.scrollTop).toBe(350);
    const second = writableSheet();
    view.rerender({ sheet: second, top: 350 });
    expect(second.scrollTop).toBe(0);
  });
});
