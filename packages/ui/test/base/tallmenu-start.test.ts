// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { revealMenuRow } from "../../src/base/Overlays/menu-choices.js";

function makeSurface(rowHeight: number) {
  const pane = document.createElement("div");
  const row = document.createElement("button");
  Object.defineProperty(pane, "offsetHeight", { value: 80 });
  Object.defineProperty(pane, "clientHeight", { value: 80 });
  Object.defineProperty(pane, "clientTop", { value: 0 });
  Object.defineProperty(row, "offsetHeight", { value: rowHeight });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 120, 80);
  row.getBoundingClientRect = () => new DOMRect(0, 100 - pane.scrollTop, 120, rowHeight);
  pane.append(row);
  return { pane, row };
}

function revealThreeTimes(rowHeight: number): number[] {
  const { pane, row } = makeSurface(rowHeight);
  return [0, 1, 2].map(() => {
    revealMenuRow(pane, row);
    return pane.scrollTop;
  });
}

describe("revealing the start of a tall menu choice", () => {
  it("keeps a row taller than the pane pinned to the top across repeated focus", () => {
    expect(revealThreeTimes(140)).toEqual([100, 100, 100]);
  });

  it("still brings a row that fits into view from the nearest edge", () => {
    expect(revealThreeTimes(40)).toEqual([60, 60, 60]);
  });
});
