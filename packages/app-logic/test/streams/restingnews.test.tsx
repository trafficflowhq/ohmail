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

describe("a fresh scroll after the window lost focus", () => {
  it("reads nothing on the scroll's rest while unattended, and reads on the fresh entry", () => {
    vi.useFakeTimers();
    const scroller = document.createElement("div");
    document.body.append(scroller);
    const write = vi.fn();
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
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      act(() => view.result.current.enter("b"));
      act(() => {
        vi.advanceTimersByTime(100);
        focus.mockReturnValue(false);
        window.dispatchEvent(new Event("blur"));
        scroller.scrollTop = 2;
        scroller.dispatchEvent(new Event("scroll"));
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(write).not.toHaveBeenCalled();
      expect(view.result.current.rule.read("b")).toBe(false);

      act(() => {
        focus.mockReturnValue(true);
        view.result.current.enter("b");
      });
      act(() => {
        vi.advanceTimersByTime(600);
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
