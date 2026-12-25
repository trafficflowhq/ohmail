/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** A list that stood first and was replaced keeps its timer: its settle must do nothing after the replacement. */

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, "", "#");
});

/** The open layers by name, as the kit's list hands them to an address. */
function layerStack() {
  let names: string[] = [];
  const told = new Set<() => void>();
  const set = (next: string[]) => {
    names = next;
    for (const changed of told) changed();
  };
  return {
    open: () => names,
    layers: {
      open: () => names.length,
      close: (left: number) => set(names.slice(0, left)),
      push: (name: string) => set([...names, name]),
      watch(changed: () => void) {
        told.add(changed);
        return () => void told.delete(changed);
      },
    },
  };
}

const standNew = () => layerHistory(window, historyPosition(window), () => false);

describe("a panel replaced on the same window", () => {
  it("pushes nothing from a pending settle after a later list has taken the window", () => {
    vi.useFakeTimers();
    const first = layerStack();
    first.layers.push("menu");
    first.layers.push("sheet");
    const early = standNew();
    const stopEarly = early.stand(first.layers);
    const now = layerStack();
    const current = standNew();
    const stopCurrent = current.stand(now.layers);
    const before = window.history.length;
    try {
      vi.runAllTimers();
      expect(window.history.length).toBe(before);
      expect(early.depth()).toBe(0);
    } finally {
      stopEarly();
      stopCurrent();
    }
  });

  it("keeps a replaced list silent while the current one still stands a layer", () => {
    vi.useFakeTimers();
    const first = layerStack();
    first.layers.push("menu");
    first.layers.push("sheet");
    const early = standNew();
    const stopEarly = early.stand(first.layers);
    const now = layerStack();
    const current = standNew();
    const stopCurrent = current.stand(now.layers);
    const before = window.history.length;
    try {
      first.layers.push("another");
      vi.runAllTimers();
      expect(window.history.length).toBe(before);
      now.layers.push("third");
      vi.runAllTimers();
      expect(window.history.length).toBe(before + 1);
      expect(current.depth()).toBe(1);
    } finally {
      stopEarly();
      stopCurrent();
    }
  });
});
