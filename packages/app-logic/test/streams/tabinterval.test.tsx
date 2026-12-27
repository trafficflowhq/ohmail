/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useStreamRead } from "../../src/streams/stream-read-dom.js";

vi.mock("../../src/streams/stream-measure.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/streams/stream-measure.js")>()),
  measureStream: () => ({
    scrollTop: 0,
    viewHeight: 600,
    scrollHeight: 1200,
    at: 1000,
    items: [{ id: "b", top: 0, height: 140, ready: true, unread: true }],
  }),
}));

describe("a hidden tab across the rest interval", () => {
  it("keeps the entered letter unread until it is entered again", () => {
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
        now: () => 1000,
      }),
    );
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      act(() => view.result.current.enter("b"));
      act(() => {
        vi.advanceTimersByTime(100);
        spy.mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      act(() => {
        vi.advanceTimersByTime(420);
        spy.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      act(() => {
        vi.advanceTimersByTime(80);
      });
      expect(write).not.toHaveBeenCalled();
      expect(view.result.current.rule.read("b")).toBe(false);

      act(() => view.result.current.enter("b"));
      act(() => {
        vi.advanceTimersByTime(599);
      });
      expect(write).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(["b"]);
    } finally {
      view.unmount();
      scroller.remove();
      spy.mockRestore();
      vi.useRealTimers();
    }
  });
});
