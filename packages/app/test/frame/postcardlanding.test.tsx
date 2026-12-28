/** @vitest-environment jsdom */
/** THE RETURN TO A RECEIPT UNDER A STAMPED ZOOM MUST LAND THE SAVED PLACE, NOT A VIEWPORT FACTOR OFF. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useListPosition } from "../../src/frame/list-position.js";
import type { ListEntryPosition } from "../../src/host/device.js";

const { paint } = vi.hoisted(() => ({ paint: [] as Array<() => void> }));
vi.mock("@ohmail/app-logic/lists/visit", () => ({
  afterPaint: (_list: HTMLElement, done: () => void) => {
    paint.push(done);
    return () => undefined;
  },
}));

afterEach(() => {
  cleanup();
  paint.length = 0;
  document.documentElement.style.removeProperty("--ui-zoom");
});

const saved: ListEntryPosition = {
  key: JSON.stringify(["x", "receipts-cards"]),
  id: "a",
  offset: 0,
  top: 300,
  footerOffset: null,
};

function mount(z: number, list: HTMLElement, position: ListEntryPosition) {
  document.documentElement.style.setProperty("--ui-zoom", String(z));
  Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 300 });
  Object.defineProperty(list, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ top: 0, bottom: 300 * z }),
  });
  document.body.appendChild(list);
  const address = { read: () => "", listPosition: { read: () => position, watch: () => () => undefined } };
  const frame = { api: { host: { session: { scope: "x" }, device: { address } } } } as unknown as FrameInner;
  renderHook(
    () =>
      useListPosition({
        name: "receipts-cards",
        scroller: { current: list },
        rowSelector: "[data-stream-item]",
        footerSelector: ".st-search-tail",
        ready: true,
        enabled: true,
        seek: () => false,
      }),
    {
      wrapper: ({ children }) => <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>,
    },
  );
}

type Rect = { top: number; bottom: number };

function box(list: HTMLElement, tail: boolean, rectAt: (scrollTop: number) => Rect) {
  const node = document.createElement("div");
  if (tail) node.className = "st-search-tail";
  else node.dataset.streamItem = "a";
  Object.defineProperty(node, "getBoundingClientRect", {
    configurable: true,
    value: () => rectAt(list.scrollTop),
  });
  list.appendChild(node);
}

describe("the return under a stamped text size", () => {
  it("lands the card at the saved place at 150 percent", () => {
    const list = document.createElement("section");
    box(list, false, (top) => ({ top: (200 - top) * 1.5, bottom: (240 - top) * 1.5 }));
    mount(1.5, list, saved);
    expect(list.scrollTop).toBe(200);
    paint.forEach((done) => done());
    expect(list.scrollTop).toBe(200);
  });

  it("lands the footer at the saved distance at 150 percent", () => {
    const list = document.createElement("section");
    box(list, false, (top) => ({ top: (100 - top) * 1.5, bottom: (140 - top) * 1.5 }));
    box(list, true, (top) => ({ top: (460 - top) * 1.5, bottom: (500 - top) * 1.5 }));
    mount(1.5, list, { ...saved, footerOffset: 0 });
    expect(list.scrollTop).toBe(200);
    paint.forEach((done) => done());
    expect(list.scrollTop).toBe(200);
  });

  it("lands the card at the saved place with no zoom stamped", () => {
    const list = document.createElement("section");
    box(list, false, (top) => ({ top: 200 - top, bottom: 240 - top }));
    mount(1, list, saved);
    expect(list.scrollTop).toBe(200);
    paint.forEach((done) => done());
    expect(list.scrollTop).toBe(200);
  });
});
