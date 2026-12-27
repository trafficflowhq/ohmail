import { describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** The stand-alone window of the forward-detour fixture, so a fresh address can be written under a wait. */
function fakeWindow(state: unknown) {
  const win = new EventTarget() as unknown as Window;
  const go = vi.fn();
  const location = { hash: "#/reads", pathname: "/", search: "" };
  const history = { length: 4, state, go, pushState: vi.fn(), replaceState: vi.fn() };
  Object.defineProperty(win, "history", { value: history });
  Object.defineProperty(win, "location", { value: location });
  return { win, location, history, go };
}

/** The first entry of a page, stood on by a list whose open count can be changed and whose watcher is captured. */
function standOn() {
  const setup = fakeWindow({
    ohmailPage: "first",
    ohmailLayer: 0,
    ohmailPosition: { sequence: "frame:a", index: 0 },
  });
  const layers = layerHistory(setup.win, historyPosition(setup.win), () => false);
  const open = { count: 0 };
  let hears: (() => void) | null = null;
  const stop = layers.stand({
    open: () => open.count,
    close: vi.fn(),
    watch: (mine: () => void) => {
      hears = mine;
      return () => {
        hears = null;
      };
    },
  });
  return { ...setup, layers, stop, open, wake: () => hears?.() };
}

describe("a menu reopened during the wait for a step that leads nowhere", () => {
  it("the reopened menu's entry stands and no step back follows", () => {
    vi.useFakeTimers();
    const { win, history, go, open, wake, stop } = standOn();
    try {
      history.state = {
        ohmailPage: "first",
        ohmailLayer: 1,
        ohmailPosition: { sequence: "frame:a", index: 1 },
      };
      win.dispatchEvent(new Event("popstate"));
      vi.advanceTimersByTime(60);
      open.count = 1;
      wake();
      vi.advanceTimersByTime(300);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(go.mock.calls).toEqual([[1]]);
    expect(history.pushState).not.toHaveBeenCalled();
  });

  it("with nothing open the way back is still taken", () => {
    vi.useFakeTimers();
    const { win, history, go, wake, stop } = standOn();
    try {
      history.state = {
        ohmailPage: "first",
        ohmailLayer: 1,
        ohmailPosition: { sequence: "frame:a", index: 1 },
      };
      win.dispatchEvent(new Event("popstate"));
      vi.advanceTimersByTime(60);
      wake();
      vi.advanceTimersByTime(300);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(go.mock.calls).toEqual([[1], [-1]]);
  });
});
