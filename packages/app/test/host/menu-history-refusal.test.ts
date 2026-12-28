import { describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** A plain window double, with the popstate listener kept so it can be called directly. */
function fakeWindow(state: unknown) {
  let pop: (() => void) | null = null;
  const location = { hash: "#/reads", pathname: "/", search: "" };
  const history = { length: 4, state, go: vi.fn(), pushState: vi.fn(), replaceState: vi.fn() };
  const win = {
    history,
    location,
    addEventListener: (name: string, listener: () => void) => {
      if (name === "popstate") pop = listener;
    },
  } as unknown as Window;
  return { win, history, location, pop: () => pop?.() };
}

/** The window stood on a layer's entry at depth one, with one layer open. */
function standOn() {
  const setup = fakeWindow({
    ohmailPage: "first",
    ohmailLayer: 1,
    ohmailPosition: { sequence: "frame:a", index: 1 },
  });
  const layers = layerHistory(setup.win, historyPosition(setup.win), () => false);
  const open = { count: 1 };
  const close = vi.fn((left: number) => {
    open.count = left;
  });
  const stop = layers.stand({
    open: () => open.count,
    close,
    watch: () => () => {},
  });
  return { ...setup, layers, stop, close, open };
}

/** Back to an entry under it, on the same page but with another address. */
function stepBack(setup: ReturnType<typeof standOn>) {
  setup.history.state = {
    ohmailPage: "first",
    ohmailLayer: 0,
    ohmailPosition: { sequence: "frame:a", index: 0 },
  };
  setup.location.hash = "#/ohbox";
  setup.pop();
}

describe("a step back whose address replacement is refused", () => {
  it("the refusal leaves the menu to close and never steps the history", () => {
    vi.useFakeTimers();
    const setup = standOn();
    try {
      setup.history.replaceState.mockImplementation(() => {
        throw new Error("refused");
      });
      expect(() => stepBack(setup)).not.toThrow();
    } finally {
      setup.stop();
      vi.useRealTimers();
    }
    expect(setup.close).toHaveBeenCalledTimes(1);
    expect(setup.close).toHaveBeenCalledWith(0);
    expect(setup.history.go).not.toHaveBeenCalled();
    expect(setup.open.count).toBe(0);
  });

  it("with a working replacement the entry is given back its old address, and the menu closes", () => {
    vi.useFakeTimers();
    const setup = standOn();
    try {
      stepBack(setup);
    } finally {
      setup.stop();
      vi.useRealTimers();
    }
    expect(setup.history.replaceState).toHaveBeenCalledTimes(1);
    expect(setup.history.replaceState.mock.calls[0][2]).toBe("#/reads");
    expect(setup.close).toHaveBeenCalledTimes(1);
    expect(setup.close).toHaveBeenCalledWith(0);
    expect(setup.history.go).not.toHaveBeenCalled();
  });
});
