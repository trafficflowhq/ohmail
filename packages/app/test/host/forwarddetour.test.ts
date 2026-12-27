import { describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** A stand-alone window with a mutable hash, so a fresh address can be written under a wait that still stands. */
function fakeWindow(state: unknown) {
  const win = new EventTarget() as unknown as Window;
  const go = vi.fn();
  const location = { hash: "#/reads", pathname: "/", search: "" };
  const history = { length: 4, state, go, pushState: vi.fn(), replaceState: vi.fn() };
  Object.defineProperty(win, "history", { value: history });
  Object.defineProperty(win, "location", { value: location });
  return { win, location, history, go };
}

/** The first entry of a page with no open layer, stood on by a fresh list. */
function standOn() {
  const setup = fakeWindow({
    ohmailPage: "first",
    ohmailLayer: 0,
    ohmailPosition: { sequence: "frame:a", index: 0 },
  });
  const layers = layerHistory(setup.win, historyPosition(setup.win), () => false);
  const stop = layers.stand({ open: () => 0, close: vi.fn(), watch: () => () => {} });
  return { ...setup, layers, stop };
}

describe("a fresh page pushed during the wait for a step that leads nowhere", () => {
  it("leaves the new page alone", () => {
    vi.useFakeTimers();
    const { win, location, history, go, layers, stop } = standOn();
    try {
      history.state = {
        ohmailPage: "first",
        ohmailLayer: 1,
        ohmailPosition: { sequence: "frame:a", index: 1 },
      };
      win.dispatchEvent(new Event("popstate"));
      expect(go).toHaveBeenCalledWith(1);
      // A push to another page lands while the wait for the passed-over entry still stands.
      location.hash = "#/receipts";
      history.state = {
        ohmailPage: "next",
        ohmailLayer: 0,
        ohmailPosition: { sequence: "frame:a", index: 2 },
      };
      layers.note(true);
      vi.advanceTimersByTime(300);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(go.mock.calls).toEqual([[1]]);
  });

  it("still takes the way back when nothing is pushed", () => {
    vi.useFakeTimers();
    const { win, history, go, stop } = standOn();
    try {
      history.state = {
        ohmailPage: "first",
        ohmailLayer: 1,
        ohmailPosition: { sequence: "frame:a", index: 1 },
      };
      win.dispatchEvent(new Event("popstate"));
      vi.advanceTimersByTime(300);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(go.mock.calls).toEqual([[1], [-1]]);
  });
});
