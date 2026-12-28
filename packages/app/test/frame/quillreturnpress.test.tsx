/** @vitest-environment jsdom */
/** While an input method still owns Enter, the saved list place must hold: a composing keydown and
 * the input method's own keyCode 229 must not cancel the pending restore. Only a plain Enter may. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
function pressEnter(list: HTMLElement, init: KeyboardEventInit = {}) {
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init }));
}

describe("keeping the saved place while the input method owns Enter", () => {
  it.each([
    ["an Enter the composition still owns", { isComposing: true }],
    ["an Enter the input method marks with keyCode 229", { keyCode: 229 }],
  ])("after %s the saved place holds", (_name, init) => {
    const list = scroller();
    const { rerender } = mountList(list);
    pressEnter(list, init);
    rerender({ ready: true });
    expect(list.scrollTop).toBe(300);
    list.remove();
  });

  it("after a plain Enter the saved place gives up", () => {
    const list = scroller();
    const { rerender } = mountList(list);
    pressEnter(list);
    rerender({ ready: true });
    expect(list.scrollTop).toBe(0);
    list.remove();
  });
});
