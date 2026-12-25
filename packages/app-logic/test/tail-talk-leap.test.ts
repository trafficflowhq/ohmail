/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { followRows } from "../src/lists/list-window.js";

/** A reply leaps its conversation to the top while only that row stands below the scroll edge. */
describe("staying at the foot of a short view when the last conversation leaps to the top", () => {
  const rows = (...ids: string[]) =>
    ids.map((id, index) => ({ ids: [id], index, top: 40 + index * 88, height: 88 }));
  const before = rows("a", "b", "c", "d", "e", "f");
  const edge = 490;

  it("stays put when the leap carried the row past the neighbour that still follows it", () => {
    expect(followRows(before, rows("f", "a", "b", "c", "d", "e"), edge)).toBe(0);
  });

  it("stays put when the leapt row stands off the drawn slice, instead of seeking to its slot", () => {
    const drawn = rows("a", "b", "c", "d", "e").map((row) => ({
      ...row,
      index: row.index + 1,
      top: row.top + 88,
    }));
    const order = ["f", "a", "b", "c", "d", "e"];
    expect(followRows(before, drawn, edge, (id) => order.indexOf(id))).toBe(0);
  });

  it("still follows an arrival, and an ordinary rise where the neighbour stays above", () => {
    expect(followRows(before, rows("x", "a", "b", "c", "d", "e", "f"), edge)).toBe(88);
    expect(followRows(before, rows("b", "c", "d", "e", "f"), edge)).toBe(-88);
  });
});
