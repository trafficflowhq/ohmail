/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useStreamRead } from "../../src/streams/stream-read-dom.js";

vi.mock("../../src/streams/stream-measure.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/streams/stream-measure.js")>()),
  measureStream: (el: { scrollTop: number }, _factsOf: unknown, at: number) => ({
    scrollTop: el.scrollTop,
    viewHeight: 600,
    scrollHeight: 1200,
    at,
    items: [{ id: "b", top: 0, height: 140, ready: true, unread: true }],
  }),
}));

describe("a wheel scroll after the window lost focus", () => {
  const mount = (write: (ids: readonly string[]) => void) => {
    const scroller = document.createElement("div");
    document.body.append(scroller);
    const view = renderHook(() =>
      useStreamRead({
        scroller,
        order: ["b"],
        openId: "b",
        factsOf: () => ({ ready: true, unread: true }),
        write,
        now: () => Date.now(),
      }),
    );
    return { scroller, view };
  };

  const wheelThenScroll = (scroller: HTMLElement, scrollTop: number) => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
    scroller.scrollTop = scrollTop;
    scroller.dispatchEvent(new Event("scroll"));
  };

  it("reads nothing on a wheel and scroll once the window is blurred", () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { scroller, view } = mount(write);
    try {
      act(() => view.result.current.enter("b"));
      act(() => {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
        focus.mockReturnValue(false);
        window.dispatchEvent(new Event("blur"));
        scroller.scrollTop = 180;
        scroller.dispatchEvent(new Event("scroll"));
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(write).not.toHaveBeenCalled();
      expect(view.result.current.rule.read("b")).toBe(false);
    } finally {
      view.unmount();
      scroller.remove();
      visibility.mockRestore();
      focus.mockRestore();
      vi.useRealTimers();
    }
  });

  it("reads on the same wheel and scroll while the window keeps focus", () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { scroller, view } = mount(write);
    try {
      act(() => view.result.current.enter("b"));
      act(() => {
        wheelThenScroll(scroller, 180);
      });
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(["b"]);
      expect(view.result.current.rule.read("b")).toBe(true);
    } finally {
      view.unmount();
      scroller.remove();
      visibility.mockRestore();
      focus.mockRestore();
      vi.useRealTimers();
    }
  });
});
