/** @vitest-environment jsdom */
/** A SAVED ROW THAT ARRIVES LATE KEEPS THE PLACE A PERSON CHOSE: a gesture (here the wheel) while the list
 * waits for the row makes the landing the saved place; the late row does not pull the list back. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useListPosition } from "../../src/frame/list-position.js";
import type { ListEntryPosition } from "../../src/host/device.js";

afterEach(cleanup);
let take: (() => ListEntryPosition | undefined) | undefined;

const saved: ListEntryPosition = {
  key: JSON.stringify(["x", "ohbox"]),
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
    () =>
      useListPosition({
        name: "ohbox",
        scroller,
        rowSelector: ".oh-row[data-id]",
        footerSelector: ".oh-listtail",
        ready: true,
        seek,
      }),
    {
      wrapper: ({ children }) => <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>,
    },
  );
}

function scroller(): HTMLElement {
  const section = document.createElement("section");
  Object.defineProperty(section, "clientHeight", { configurable: true, get: () => 300 });
  document.body.appendChild(section);
  return section;
}
function addRow(section: HTMLElement, top: () => number): void {
  const row = document.createElement("div");
  row.className = "oh-row";
  row.dataset.id = "a";
  row.getBoundingClientRect = () => ({ top: top(), bottom: top() + 50, height: 50 }) as DOMRect;
  section.appendChild(row);
}
describe("the place kept while a saved row still mounts", () => {
  it("holds the place a wheel chose when the saved row arrives late", () => {
    const list = scroller();
    let seeks = 0;
    const { rerender } = mountList(list, () => {
      seeks += 1;
      return true;
    });
    rerender();
    list.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    list.scrollTop = 80;
    expect(take?.().top).toBe(80);
    addRow(list, () => 300 - list.scrollTop);
    rerender();
    expect(take?.().top).toBe(80);
    expect(seeks).toBe(1);
    list.remove();
  });

  it("restores the saved place when the row arrives without a gesture", () => {
    const list = scroller();
    const { rerender } = mountList(list, () => true);
    rerender();
    addRow(list, () => 300 - list.scrollTop);
    rerender();
    expect(list.scrollTop).toBe(300);
    list.remove();
  });
});
