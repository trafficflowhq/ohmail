/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { revealMarked } from "../../src/base/Overlays/palette-reveal.js";

/** One marked row of thirty below an offset of sixty, in a box of its own height. */
function boxWithMarked(clientHeight: number): HTMLDivElement {
  const box = document.createElement("div");
  const row = document.createElement("div");
  row.setAttribute("aria-selected", "true");
  Object.defineProperty(row, "offsetTop", { value: 60 });
  Object.defineProperty(row, "offsetHeight", { value: 30 });
  Object.defineProperty(box, "clientHeight", { value: clientHeight });
  box.append(row);
  return box;
}

describe("the marked row stops jumping when the box leaves half a row", () => {
  it("settles on one place across three calls when the row is taller than the box", () => {
    const box = boxWithMarked(20);
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      revealMarked(box);
      seen.push(box.scrollTop);
    }
    expect(seen).toEqual([60, 60, 60]);
  });

  it("holds the place once the whole row is in sight", () => {
    const box = boxWithMarked(60);
    revealMarked(box);
    expect(box.scrollTop).toBe(30);
    revealMarked(box);
    expect(box.scrollTop).toBe(30);
  });
});
