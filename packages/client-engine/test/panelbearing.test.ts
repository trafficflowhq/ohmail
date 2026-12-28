import { describe, expect, it } from "vitest";
import { threadWalk, type WalkGeometry } from "../src/thread-walk.js";

/**
 * A panel without a measured top must not take the walk's answer: while the reading line is past
 * the previous measured panel's top, that earlier panel stays current, and once the line passes a
 * measured top again the walk carries on with it.
 */
describe("threadWalk over panels missing a measured top", () => {
  it("a missing panel never takes the current index while its borrowed top is crossed", () => {
    const g: WalkGeometry = { tops: [16, 350, Number.NaN, 1200], max: 820, view: 800, opened: 3 };
    const w = threadWalk(g);
    expect(w.current(200)).toBe(1);
  });

  it("a missing second panel keeps the first current until a measured top is crossed", () => {
    const w = threadWalk({ tops: [16, Number.NaN, 580, 1200], max: 820, view: 800, opened: 3 });
    expect(w.current(100)).toBe(0);
    expect(w.current(500)).toBe(2);
  });

  it("measured tops walk unchanged", () => {
    const w = threadWalk({ tops: [16, 350, 580, 1200], max: 820, view: 800, opened: 3 });
    expect(w.current(300)).toBe(2);
  });
});