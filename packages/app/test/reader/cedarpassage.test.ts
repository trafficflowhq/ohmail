// @vitest-environment jsdom
/** A composing Tab — isComposing or the legacy 229 — belongs to the input method: the reading place must not go. */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useThreadWalk } from "@ohmail/app-logic/reader";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilterPosition } from "../../src/reader/reading-position.js";
let made: { callback: () => void }[] = [];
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
function pressTab(target: HTMLElement, init: KeyboardEventInit & { keyCode?: number }): void {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Tab", ...init });
  Object.defineProperty(event, "keyCode", { value: init.keyCode ?? 0 });
  target.dispatchEvent(event);
}
function clampedPane() {
  const pane = document.createElement("div");
  const input = document.createElement("input");
  pane.append(input);
  let limit = 0;
  let top = 0;
  Object.defineProperty(pane, "scrollTop", {
    get: () => top,
    set: (value: number) => (top = Math.min(value, limit)),
    configurable: true,
  });
  return { pane, input, grow: (next: number) => (limit = next) };
}
describe("a Tab from an input while a filter offset is being restored", () => {
  const signals = [
    { name: "isComposing", init: { isComposing: true }, holds: 350 },
    { name: "keyCode 229", init: { keyCode: 229 }, holds: 350 },
    { name: "an ordinary Tab", init: {}, holds: 0 },
  ];
  for (const signal of signals) {
    it(`under ${signal.name} the saved offset stays put: ${signal.holds}`, () => {
      const { pane, input, grow } = clampedPane();
      renderHook(() => useFilterPosition(pane, 350));
      expect(pane.scrollTop).toBe(0);
      pressTab(input, signal.init);
      grow(600);
      act(() => made[0]?.callback());
      expect(pane.scrollTop).toBe(signal.holds);
    });
  }
});
it("a composing Tab in the opening leaves the open letter in place while the letter above grows", () => {
  const messages = [
    { id: "a", unread: false },
    { id: "b", unread: false },
  ] as EngineMessage[];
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
  letter("a");
  letter("b");
  const beside = document.createElement("input");
  document.body.append(scroller, beside);
  const opts = { scroller, scope, messages, openedId: "b", anchor: true, initialId: "b", onEnter: () => {} };
  const walk = renderHook(() => useThreadWalk(opts)).result;
  expect(scroller.scrollTop).toBe(486);
  pressTab(beside, { isComposing: true });
  act(() => {
    growth = 80;
    walk.current.refreshLayout();
  });
  expect(scroller.scrollTop).toBe(566);
});
