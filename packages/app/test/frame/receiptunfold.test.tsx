/** @vitest-environment jsdom */
/** A ready list mounted at zero height: a resize notice repeats the owed restore once the pane gets height. */
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useListPosition } from "../../src/frame/list-position.js";
import type { ListEntryPosition } from "../../src/host/device.js";

const saved: ListEntryPosition = {
  key: JSON.stringify(["x", "receipts-cards"]),
  id: "invoice",
  offset: -20,
  top: 300,
  footerOffset: null,
};
let take: (() => ListEntryPosition | undefined) | undefined;
function watch(ask: () => ListEntryPosition | undefined) {
  take = ask;
  return () => undefined;
}
const address = { read: () => "", listPosition: { read: () => saved, watch } };
const frame = { api: { host: { session: { scope: "x" }, device: { address } } } } as unknown as FrameInner;

let height = 0;
const observers: StubObserver[] = [];
class StubObserver {
  readonly nodes = new Set<Element>();
  constructor(private readonly notify: (targets: { target: Element }[]) => void) {
    observers.push(this);
  }
  observe(node: Element) {
    this.nodes.add(node);
  }
  disconnect() {
    this.nodes.clear();
  }
}
beforeEach(() => {
  globalThis.ResizeObserver = StubObserver as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  observers.length = 0;
  Reflect.deleteProperty(globalThis, "ResizeObserver");
});
function mount(): { section: HTMLElement; seek: ReturnType<typeof vi.fn> } {
  const section = document.createElement("section");
  Object.defineProperty(section, "clientHeight", { configurable: true, get: () => height });
  section.getBoundingClientRect = () => ({ top: 0, bottom: height }) as DOMRect;
  const row = document.createElement("div");
  row.dataset.streamItem = "invoice";
  row.getBoundingClientRect = () =>
    ({ top: 280 - section.scrollTop, bottom: 1080 - section.scrollTop }) as DOMRect;
  section.appendChild(row);
  document.body.appendChild(section);
  const scroller = { current: section };
  const seek = vi.fn(() => false);
  renderHook(
    () =>
      useListPosition({
        name: "receipts-cards",
        scroller,
        rowSelector: "[data-stream-item]",
        footerSelector: ".st-search-tail",
        ready: true,
        seek,
      }),
    { wrapper: ({ children }) => <FrameContext.Provider value={frame}>{children}</FrameContext.Provider> },
  );
  return { section, seek };
}
describe("a ready list that measured zero", () => {
  it("restores the saved place when a resize gives the pane its height", () => {
    height = 0;
    const { section } = mount();
    expect(observers.some((observed) => observed.nodes.has(section))).toBe(true);
    height = 600;
    act(() => {
      for (const observed of observers) observed.notify([{ target: section }]);
    });
    expect(section.scrollTop).toBe(300);
    expect(take?.().id).toBe("invoice");
    section.remove();
  });
  it("keeps the scroll a key made while the pane measured zero", () => {
    height = 0;
    const { section, seek } = mount();
    fireEvent.keyDown(section, { key: "PageDown" });
    section.scrollTop = 80;
    height = 600;
    act(() => {
      for (const observed of observers) observed.notify([{ target: section }]);
    });
    expect(section.scrollTop).toBe(80);
    expect(seek).not.toHaveBeenCalled();
    section.remove();
  });
});
