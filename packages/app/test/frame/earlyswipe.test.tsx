/** @vitest-environment jsdom */
/** A swipe before the list is ready keeps its place: the unready hold lets the person scroll, and the
 * restore after the paint leaves the row where the hand left it. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useListPosition } from "../../src/frame/list-position.js";
import type { ListEntryPosition } from "../../src/host/device.js";

afterEach(cleanup);
let take: (() => ListEntryPosition | undefined) | undefined;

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
            watch: (capture: () => ListEntryPosition | undefined) => {
              take = capture;
              return () => undefined;
            },
          },
        },
      },
    },
  },
} as unknown as FrameInner;

function mountList(section: HTMLElement, seek: (id: string) => boolean) {
  const scroller = { current: section };
  return renderHook(
    ({ ready }: { ready: boolean }) =>
      useListPosition({
        name: "receipts-cards",
        scroller,
        rowSelector: "[data-stream-item]",
        footerSelector: ".st-search-tail",
        ready,
        seek,
      }),
    {
      wrapper: ({ children }) => <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>,
      initialProps: { ready: false },
    },
  );
}
function scroller(): HTMLElement {
  const section = document.createElement("section");
  Object.defineProperty(section, "clientHeight", { configurable: true, get: () => 300 });
  document.body.appendChild(section);
  return section;
}
function addChild(section: HTMLElement): HTMLElement {
  const top = () => 300 - section.scrollTop;
  const child = document.createElement("div");
  child.dataset.streamItem = "a";
  child.getBoundingClientRect = () => ({ top: top(), bottom: top() + 50, height: 50 }) as DOMRect;
  section.appendChild(child);
  return child;
}

describe("a scroll made before the list is ready", () => {
  it("keeps the place a touch chose while the list was unready", () => {
    const list = scroller();
    let seeks = 0;
    const { rerender } = mountList(list, () => {
      seeks += 1;
      return false;
    });
    addChild(list).dispatchEvent(new Event("touchstart", { bubbles: true }));
    list.scrollTop = 80;
    rerender({ ready: true });
    expect(list.scrollTop).toBe(80);
    expect(seeks).toBe(0);
    expect(take?.()?.top).toBe(80);
    list.remove();
  });

  it("restores the saved place when the gesture never reached the list", () => {
    const list = scroller();
    addChild(list);
    const { rerender } = mountList(list, () => true);
    document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    rerender({ ready: true });
    expect(list.scrollTop).toBe(300);
    list.remove();
  });
});
