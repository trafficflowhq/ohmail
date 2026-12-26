import { describe, expect, it } from "vitest";
import { squaresWindow } from "../src/squares-window.js";

/**
 * A keyboard focus in a narrow heading: the pulled run must contain the focused square whole, even when
 * the destination run counts two edges and so fits fewer letters than the run being left.
 */
describe("the keyboard's destination in a narrow heading", () => {
  const base = { n: 30, pitch: 20, count: 28 };
  const holds = (w: ReturnType<typeof squaresWindow>, focus: number): void => {
    expect(focus, "the focused square stands in the run").toBeGreaterThanOrEqual(w.from);
    expect(focus, "and is inside it").toBeLessThan(w.to);
    expect(w.scale[focus], "whole, not tapered away").toBe(1);
  };
  it("room 76: focus 2 from the first square and 27 from the last are in the run and whole", () => {
    holds(squaresWindow({ ...base, room: 76, current: 0, focus: 2 }), 2);
    holds(squaresWindow({ ...base, room: 76, current: 29, focus: 27 }), 27);
  });
  it("room 96: focus 3 is whole; at room 76 a focus of 1 leaves the window untouched", () => {
    holds(squaresWindow({ ...base, room: 96, current: 0, focus: 3 }), 3);
    expect(squaresWindow({ ...base, room: 76, current: 0, focus: 1 })).toEqual(
      squaresWindow({ ...base, room: 76, current: 0 }),
    );
  });
});
