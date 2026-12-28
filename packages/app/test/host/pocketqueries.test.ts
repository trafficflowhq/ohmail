/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserWindowFacts } from "../../src/host/browser/window-facts.js";

/** A tablet window whose media queries do not follow today's event API. */

const COARSE = "(pointer: coarse)";
const MOTION = "(prefers-reduced-motion: reduce)";

let frame: HTMLIFrameElement | null = null;

function tabletWith(coarse: object, motion: object): Window {
  frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow!;
  const queries: Record<string, object> = { [COARSE]: coarse, [MOTION]: motion };
  Object.defineProperty(win, "matchMedia", {
    configurable: true,
    value: (q: string) => queries[q],
  });
  return win;
}

/** An old host: listeners live in a Set, only addListener and removeListener exist. */
function legacyQuery(matches: boolean) {
  const listeners = new Set<() => void>();
  return {
    matches,
    listeners,
    addListener: (fn: () => void): void => listeners.add(fn),
    removeListener: (fn: () => void): void => listeners.delete(fn),
    change: (): void => {
      for (const fn of listeners) fn();
    },
  };
}

/** A today's host: EventTarget events, legacy spies that must never be reached. */
function eventQuery(matches: boolean) {
  const target = new EventTarget();
  return {
    matches,
    addEventListener: (type: string, fn: () => void): void => target.addEventListener(type, fn),
    removeEventListener: (type: string, fn: () => void): void => target.removeEventListener(type, fn),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    change: (): void => target.dispatchEvent(new Event("change")),
  };
}

afterEach(() => {
  frame?.remove();
  frame = null;
});

describe("media queries on a tablet window", () => {
  it("a legacy host subscribes with addListener and leaves empty sets on stop", () => {
    const coarse = legacyQuery(false);
    const motion = legacyQuery(false);
    const win = tabletWith(coarse, motion);
    try {
      const facts = browserWindowFacts(win);
      const heard = vi.fn();
      const stop = facts.subscribe(heard);
      coarse.matches = true;
      coarse.change();
      expect(heard).toHaveBeenCalledTimes(1);
      expect(facts.read().pointer).toBe("coarse");
      stop();
      expect(coarse.listeners.size).toBe(0);
      expect(motion.listeners.size).toBe(0);
    } finally {
      frame?.remove();
      frame = null;
    }
  });

  it("event queries never reach the legacy spies, and stop silences them", () => {
    const coarse = eventQuery(false);
    const motion = eventQuery(true);
    const win = tabletWith(coarse, motion);
    try {
      const facts = browserWindowFacts(win);
      const heard = vi.fn();
      const stop = facts.subscribe(heard);
      motion.change();
      expect(heard).toHaveBeenCalledTimes(1);
      expect(coarse.addListener).not.toHaveBeenCalled();
      expect(motion.addListener).not.toHaveBeenCalled();
      stop();
      motion.change();
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      frame?.remove();
      frame = null;
    }
  });
});
