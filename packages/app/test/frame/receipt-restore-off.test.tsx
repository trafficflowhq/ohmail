/** @vitest-environment jsdom */
/** WHEN A WIDER LAYOUT TAKES OVER AND DISABLES THE RESTORE, THE HOOK MUST STOP: no seek, no
 * scroll and no "restores" report, even though a saved place was read while it was enabled. */
import { cleanup, renderHook } from "@testing-library/react";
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

function scroller(): HTMLElement {
  const section = document.createElement("section");
  Object.defineProperty(section, "clientHeight", { configurable: true, get: () => 300 });
  document.body.appendChild(section);
  return section;
}

function mountList(section: HTMLElement, seek: (id: string) => boolean, ready: boolean, enabled: boolean) {
  return renderHook(
    ({ ready, enabled }) =>
      useListPosition({
        name: "receipts-cards",
        scroller: { current: section },
        rowSelector: "[data-stream-item]",
        footerSelector: ".st-search-tail",
        ready,
        enabled,
        seek,
      }),
    {
      initialProps: { ready, enabled },
      wrapper: ({ children }) => <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>,
    },
  );
}

describe("a saved phone place when the wider layout takes over", () => {
  it("seeks nothing and scrolls nowhere once restore is disabled", () => {
    const list = scroller();
    const seek = vi.fn(() => false);
    const { result, rerender } = mountList(list, seek, false, true);
    rerender({ ready: true, enabled: false });
    expect(seek).toHaveBeenCalledTimes(0);
    expect(list.scrollTop).toBe(0);
    expect(result.current).toBe(false);
    list.remove();
  });

  it("still seeks and scrolls while it stays enabled", () => {
    const list = scroller();
    const seek = vi.fn(() => false);
    const { rerender } = mountList(list, seek, false, true);
    rerender({ ready: true, enabled: true });
    expect(seek).toHaveBeenCalledTimes(1);
    expect(seek).toHaveBeenCalledWith("a");
    expect(list.scrollTop).toBe(300);
    list.remove();
  });
});
