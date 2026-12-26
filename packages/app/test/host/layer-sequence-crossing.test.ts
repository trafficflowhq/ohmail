import { describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** A stand-alone window with only the history and the address the history list reads. */
function fakeWindow(state: unknown) {
  const win = new EventTarget() as unknown as Window;
  const go = vi.fn();
  const history = { length: 4, state, go, pushState: vi.fn(), replaceState: vi.fn() };
  Object.defineProperty(win, "history", { value: history });
  Object.defineProperty(win, "location", { value: { hash: "#history", pathname: "/", search: "" } });
  return { win, history, go };
}

/** One step through the history from `start` to `next`, with the timers run past the wait for a step that leads nowhere. */
function oneStep(start: unknown, next: unknown) {
  vi.useFakeTimers();
  const { win, history, go } = fakeWindow(start);
  const stop = layerHistory(win, historyPosition(win), () => false).stand({
    open: () => 0,
    close: vi.fn(),
    watch: () => () => {},
  });
  try {
    history.state = next;
    win.dispatchEvent(new Event("popstate"));
    vi.advanceTimersByTime(300);
  } finally {
    stop();
    vi.useRealTimers();
  }
  return go;
}

describe("a step back into a page the app has left", () => {
  it("makes no step through the history into another counting", () => {
    const go = oneStep(
      { ohmailPosition: { sequence: "frame:current", index: 0 } },
      { ohmailPage: "older", ohmailLayer: 1, ohmailPosition: { sequence: "frame:older", index: 3 } },
    );
    expect(go).not.toHaveBeenCalled();
  });

  it("still passes over a newer entry within the same counting", () => {
    const go = oneStep(
      { ohmailPosition: { sequence: "frame:current", index: 0 } },
      { ohmailPage: "older", ohmailLayer: 1, ohmailPosition: { sequence: "frame:current", index: 3 } },
    );
    expect(go.mock.calls).toEqual([[1], [-1]]);
  });
});
