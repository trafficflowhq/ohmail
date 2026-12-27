/** @vitest-environment jsdom */
/** A PageDown after layout and before the next render keeps its place: the height wait holds the same
 * gesture guard the readiness wait uses, so a scroll the hand made while the pane measured zero stays. */
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useListPosition } from "../../src/frame/list-position.js";
import type { ListEntryPosition } from "../../src/host/device.js";

afterEach(cleanup);

const saved: ListEntryPosition = {
  key: JSON.stringify(["x", "receipts-cards"]),
  id: "a",
  offset: 0,
  top: 300,
  footerOffset: null,
};
const frame = {
  api: {
    host: {
      session: { scope: "x" },
      device: {
        address: {
          read: () => "",
          listPosition: {
            read: () => saved,
            watch: () => () => undefined,
          },
        },
      },
    },
  },
} as unknown as FrameInner;

let height = 0;

function scroller(): HTMLElement {
  const section = document.createElement("section");
  Object.defineProperty(section, "clientHeight", { configurable: true, get: () => height });
  document.body.appendChild(section);
  return section;
}

function mountList(section: HTMLElement, seek: (id: string) => boolean) {
  const scroller = { current: section };
  return renderHook(
    () =>
      useListPosition({
        name: "receipts-cards",
        scroller,
        rowSelector: "[data-stream-item]",
        footerSelector: ".st-search-tail",
        ready: true,
        seek,
      }),
    {
      wrapper: ({ children }) => <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>,
    },
  );
}

describe("a page down before the pane renders", () => {
  it("keeps the scroll a key chose while the pane measured zero", () => {
    height = 0;
    const list = scroller();
    const seek = vi.fn(() => false);
    const { rerender } = mountList(list, seek);
    height = 300;
    fireEvent.keyDown(list, { key: "PageDown" });
    list.scrollTop = 80;
    rerender();
    expect(seek).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(80);
    list.remove();
  });

  it("restores the saved place when no gesture reached the pane", () => {
    height = 0;
    const list = scroller();
    const seek = vi.fn(() => false);
    const { rerender } = mountList(list, seek);
    height = 300;
    rerender();
    expect(seek).toHaveBeenCalledTimes(1);
    expect(seek).toHaveBeenCalledWith("a");
    expect(list.scrollTop).toBe(300);
    list.remove();
  });
});
