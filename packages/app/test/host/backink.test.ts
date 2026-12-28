import { describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** A stand-alone window whose history refuses to be marked. */
function refusingWindow() {
  const win = new EventTarget() as unknown as Window;
  const go = vi.fn();
  const history = {
    length: 1,
    state: null,
    go,
    pushState: vi.fn(),
    replaceState: vi.fn(() => {
      throw new DOMException("limited", "SecurityError");
    }),
  };
  Object.defineProperty(win, "history", { value: history });
  Object.defineProperty(win, "location", { value: { hash: "#history", pathname: "/", search: "" } });
  return { win, history, go };
}

describe("a browser that refuses a position mark", () => {
  it("stands the layer stack anyway", () => {
    vi.useFakeTimers();
    const { win, go } = refusingWindow();
    const position = historyPosition(win);
    const unsubscribe = vi.fn();
    const watch = vi.fn(() => unsubscribe);
    const close = vi.fn();
    const stop = layerHistory(win, position, () => false).stand({
      open: () => 0,
      close,
      watch,
    });
    try {
      expect(watch).toHaveBeenCalledTimes(1);
      expect(position.current().index).toBe(0);
      expect(go).not.toHaveBeenCalled();
    } finally {
      // Stopped before any timer fires.
      stop();
      vi.useRealTimers();
    }
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("reads the browser's own index without writing", () => {
    const { win, history } = refusingWindow();
    Object.defineProperty(win, "navigation", { value: { currentEntry: { index: 4 } } });
    const position = historyPosition(win);
    expect(position.current()).toEqual({ sequence: "browser", index: 4 });
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});
