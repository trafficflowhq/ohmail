/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useStreamRead } from "../../src/streams/stream-read-dom.js";

vi.mock("../../src/streams/stream-measure.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/streams/stream-measure.js")>()),
  measureStream: () => ({
    scrollTop: 0,
    viewHeight: 600,
    scrollHeight: 600,
    at: 1000,
    items: [{ id: "a", top: 0, height: 300, ready: true, unread: true }],
  }),
}));

function openStream() {
  const scroller = document.createElement("div");
  document.body.append(scroller);
  const write = vi.fn();
  const view = renderHook(() =>
    useStreamRead({
      scroller,
      order: ["a"],
      factsOf: () => ({ ready: true, unread: true }),
      write,
      now: () => 1000,
    }),
  );
  return { scroller, write, done: view.unmount };
}

describe("wheel zoom over unread news", () => {
  it("leaves ctrl wheel to the browser and reads nothing", () => {
    const { scroller, write, done } = openStream();
    try {
      const zoom = new WheelEvent("wheel", { deltaY: 10, ctrlKey: true, cancelable: true });
      scroller.dispatchEvent(zoom);
      expect(write).not.toHaveBeenCalled();
      expect(zoom.defaultPrevented).toBe(false);
    } finally {
      done();
      scroller.remove();
    }
  });

  it("still reads a plain wheel right after a zoom on the same scroller", () => {
    const { scroller, write, done } = openStream();
    try {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10, ctrlKey: true, cancelable: true }));
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(["a"]);
    } finally {
      done();
      scroller.remove();
    }
  });
});
