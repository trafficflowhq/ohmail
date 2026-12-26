/** @vitest-environment jsdom */
/** WHEN A LAYOUT SWITCHES THE RESTORE OFF AND BACK ON BEFORE RECEIPTS ARE READY, THE CLEARED
 * PLACE MUST NOT SEEK OR SCROLL AGAIN, AND THE HOOK MUST NOT REPORT A RESTORE ANYMORE. */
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

describe("the phone place after the wider layout took over and left again", () => {
  it("keeps the current place when restore switches off and back on before ready", () => {
    const list = scroller();
    const seek = vi.fn(() => false);
    const { result, rerender } = mountList(list, seek, false, true);
    rerender({ ready: false, enabled: false });
    list.scrollTop = 71;
    rerender({ ready: true, enabled: true });
    expect(seek).toHaveBeenCalledTimes(0);
    expect(list.scrollTop).toBe(71);
    expect(result.current).toBe(false);
    list.remove();
  });

  it("still seeks and scrolls on a plain ready flip while it stays enabled", () => {
    const list = scroller();
    const seek = vi.fn(() => false);
    const { result, rerender } = mountList(list, seek, false, true);
    rerender({ ready: true, enabled: true });
    expect(seek).toHaveBeenCalledTimes(1);
    expect(seek).toHaveBeenCalledWith("a");
    expect(list.scrollTop).toBe(300);
    expect(result.current).toBe(true);
    list.remove();
  });
});
