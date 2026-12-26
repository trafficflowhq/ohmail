/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { layerHistory } from "../../src/host/browser/layer-history.js";

/** Two registrations on one browser address: dropping the first must leave the second still standing. */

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

describe("one address kept by two registrations at once", () => {
  it("closes the current menu after the earlier registration drops", () => {
    vi.useFakeTimers();
    const first = layerStack();
    const second = layerStack();
    const host = layerHistory(window, historyPosition(window), () => false);
    const stopFirst = host.stand(first.layers);
    const stopSecond = host.stand(second.layers);
    const before = window.history.length;
    try {
      stopFirst();
      vi.runAllTimers();
      second.layers.push("a menu");
      vi.runAllTimers();
      expect(host.depth()).toBe(1);
      expect(window.history.length).toBe(before + 1);
    } finally {
      stopFirst();
      stopSecond();
    }
  });

  it("keeps the standing layer after the last registration drops", () => {
    vi.useFakeTimers();
    const first = layerStack();
    const second = layerStack();
    const host = layerHistory(window, historyPosition(window), () => false);
    const stopFirst = host.stand(first.layers);
    const stopSecond = host.stand(second.layers);
    try {
      stopFirst();
      second.layers.push("a menu");
      vi.runAllTimers();
      stopSecond();
      second.layers.push("another");
      vi.runAllTimers();
      expect(host.depth()).toBe(1);
    } finally {
      stopFirst();
      stopSecond();
    }
  });
});
