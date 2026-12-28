/** @vitest-environment jsdom */
/** A zoom or sideways gesture on the list while it is still unready keeps the saved place: only a
 * reading scroll or a key that moves may cancel the restore. */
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

function mountList(section: HTMLElement) {
  const scroller = { current: section };
  return renderHook(
    ({ ready }: { ready: boolean }) =>
      useListPosition({
        name: "receipts-cards",
        scroller,
        rowSelector: "[data-stream-item]",
        footerSelector: ".st-search-tail",
        ready,
        seek: () => false,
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

const gestures: Array<[string, () => Event, number]> = [
  ["a lone Shift key", () => new KeyboardEvent("keydown", { key: "Shift", bubbles: true }), 300],
  ["a zoom chord key", () => new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true }), 300],
  ["a zooming wheel", () => new WheelEvent("wheel", { deltaY: 42, ctrlKey: true, bubbles: true }), 300],
  ["a sideways wheel", () => new WheelEvent("wheel", { deltaX: 42, bubbles: true }), 300],
  ["a reading wheel", () => new WheelEvent("wheel", { deltaY: 42, bubbles: true }), 0],
];

describe("keeping your place while zooming on return to receipts", () => {
  it.each(gestures)("after %s the saved place holds or a reading scroll wins", (_name, make, top) => {
    const list = scroller();
    const { rerender } = mountList(list);
    list.dispatchEvent(make());
    rerender({ ready: true });
    expect(list.scrollTop).toBe(top);
    rerender({ ready: true });
    expect(take).toBeDefined();
    list.remove();
  });
});
