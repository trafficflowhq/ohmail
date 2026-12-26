import { describe, expect, it } from "vitest";
import { threadWalk, type WalkGeometry } from "../src/thread-walk.js";

/**
 * While a second panel is not laid out yet its top is missing and stands at the first's place: the
 * first square stays current at scroll 0, whatever coordinate the panel inherited.
 */
describe("threadWalk with an unmeasured second panel", () => {
  const g: WalkGeometry = { tops: [16, Number.NaN, 580, 1200], max: 820, view: 800, opened: 3 };

  it("at scroll 0 the first is current although the second's top is missing", () => {
    const w = threadWalk(g);
    expect(w.current(0)).toBe(0);
    expect(w.current(0.4)).toBe(0);
  });

  it("the same holds when the missing top is measured as the first's place", () => {
    const w = threadWalk({ ...g, tops: [16, 16, 580, 1200] });
    expect(w.current(0)).toBe(0);
    expect(w.current(0.4)).toBe(0);
  });

  it("a press still pins its square and the end still rings the last", () => {
    const w = threadWalk(g);
    expect(w.current(0, { index: 2 })).toBe(2);
    expect(w.current(820)).toBe(3);
  });
});