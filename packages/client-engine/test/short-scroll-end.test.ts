import { describe, expect, it } from "vitest";
import { threadWalk, type WalkGeometry } from "../src/thread-walk.js";

/**
 * A thread whose scroll range is a fraction (max below a pixel): the very end of the scroll must
 * still be the end — the last square current there — while the start tolerance stays.
 */
describe("short scroll range end", () => {
  for (const max of [0.5, 0.25]) {
    it(`at a range of ${max}px the last square is current at the end`, () => {
      const g: WalkGeometry = { tops: [0, 250], max, view: 300, opened: 0 };
      const w = threadWalk(g);
      expect(w.current(0)).toBe(0);
      expect(w.scrollFor(1)).toBe(max);
      expect(w.current(w.scrollFor(1))).toBe(1);
      expect(w.current(2)).toBe(1);
    });
  }

  it("a pin still wins at the tiny end, and a zero range rings the opened one", () => {
    const g: WalkGeometry = { tops: [0, 250], max: 0.5, view: 300, opened: 0 };
    expect(threadWalk(g).current(0.5, { index: 0 })).toBe(0);
    const flat: WalkGeometry = { tops: [0, 250], max: 0, view: 300, opened: 1 };
    expect(threadWalk(flat).current(0)).toBe(1);
  });

  it("keeps the zoom tolerances on a normal range", () => {
    const g: WalkGeometry = { tops: [16, 600, 1400, 2200, 2900], max: 2184, view: 800, opened: 4 };
    const w = threadWalk(g);
    expect(w.current(2183.1)).toBe(4);
    expect(w.current(0.4)).toBe(0);
  });
});