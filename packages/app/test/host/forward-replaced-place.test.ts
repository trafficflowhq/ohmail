import { describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** A stand-alone window with a mutable hash, so a replacement can be written under a wait that still stands. */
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

describe("a place replaced while the wait for a step that leads nowhere stands", () => {
  it("keeps the new page when the address is replaced", () => {
    vi.useFakeTimers();
    const { win, location, history, go, layers, stop } = standOn();
    try {
      vi.advanceTimersByTime(0);
      history.state = {
        ohmailPage: "first",
        ohmailLayer: 1,
        ohmailPosition: { sequence: "frame:a", index: 1 },
      };
      win.dispatchEvent(new Event("popstate"));
      vi.advanceTimersByTime(60);
      // The place is given a new address, with the entry's state kept.
      location.hash = "#/receipts";
      layers.note(false);
      vi.advanceTimersByTime(300);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(go.mock.calls).toEqual([[1]]);
  });

  it("still takes the way back when nothing is written", () => {
    vi.useFakeTimers();
    const { win, history, go, stop } = standOn();
    try {
      vi.advanceTimersByTime(0);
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
