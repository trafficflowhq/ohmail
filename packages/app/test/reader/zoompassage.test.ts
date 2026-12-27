// @vitest-environment jsdom
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { useThreadWalk } from "@ohmail/app-logic/reader";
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
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** A pane whose scrollTop clamps at a ceiling that starts at zero and rises when the body loads. */
function clampedPane(): { pane: HTMLElement; grow: (limit: number) => void } {
  const pane = document.createElement("div");
  pane.appendChild(document.createElement("div"));
  let limit = 0;
  let top = 0;
  Object.defineProperty(pane, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = Math.min(value, limit);
    },
    configurable: true,
  });
  return {
    pane,
    grow: (next: number) => {
      limit = next;
    },
  };
}

describe("a wheel while the body is still loading", () => {
  const spins = [
    { name: "a Ctrl wheel", init: { ctrlKey: true, deltaY: 32 }, holds: 350 },
    { name: "a Shift wheel", init: { shiftKey: true, deltaY: 32 }, holds: 350 },
    { name: "a sideways wheel", init: { deltaX: 32 }, holds: 350 },
    { name: "a plain vertical wheel", init: { deltaY: 32 }, holds: 0 },
  ];
  for (const spin of spins) {
    it(`keeps the saved offset in place under ${spin.name}: ${spin.holds}`, () => {
      const { pane, grow } = clampedPane();
      renderHook(() => useFilterPosition(pane, 350));
      expect(pane.scrollTop).toBe(0);
      fireEvent.wheel(pane, spin.init);
      grow(600);
      act(() => made[0]?.callback());
      expect(pane.scrollTop).toBe(spin.holds);
    });
  }
});

describe("the open anchor under a zoom wheel", () => {
  const messages = [
    { id: "a", unread: false },
    { id: "b", unread: false },
  ] as EngineMessage[];

  it("holds the open letter when the pane grows after a Ctrl wheel", () => {
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { value: 400 });
    Object.defineProperty(scroller, "scrollHeight", { value: 1600 });
    const scope = document.createElement("div");
    scroller.append(scope);
    let growth = 0;
    const letter = (id: string): HTMLElement => {
      const el = document.createElement("div");
      el.setAttribute("data-conv-id", id);
      el.setAttribute("data-body-ready", "");
      el.getBoundingClientRect = () => {
        const top = (id === "a" ? 0 : 500 + growth) - scroller.scrollTop;
        const bottom = (id === "a" ? 500 + growth : 1300) - scroller.scrollTop;
        return new DOMRect(0, top, 400, bottom - top);
      };
      scope.append(el);
      return el;
    };
    const first = letter("a");
    letter("b");
    document.body.append(scroller);
    const walk = renderHook(() =>
      useThreadWalk({
        scroller,
        scope,
        messages,
        openedId: "b",
        anchor: true,
        initialId: "b",
        onEnter: () => {},
      }),
    ).result;
    expect(scroller.scrollTop).toBe(486);
    act(() => {
      first.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: 32, bubbles: true }));
    });
    act(() => {
      growth = 80;
      walk.current.refreshLayout();
    });
    expect(scroller.scrollTop).toBe(566);
  });
});
