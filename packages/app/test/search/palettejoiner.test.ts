import { describe, expect, test } from "vitest";
import { narrow } from "../../src/palette/narrow.js";
import { distanceOf } from "../../src/search/folder-word.js";

/* Pasted text may hide an invisible word joiner inside a word; find it without and with. */
const clean = "Rechnungen";
const joined = "Rech⁠nungen";

describe("word joiner in pasted words", () => {
  test("the palette finds the label through the joiner, whichever way round", () => {
    expect(narrow([{ label: "Tag: Rechnungen" }], "Tag: Rech⁠nungen")).toEqual([
      { label: "Tag: Rechnungen" },
    ]);
    expect(narrow([{ label: "Tag: Rech⁠nungen" }], "Tag: Rechnungen")).toEqual([
      { label: "Tag: Rech⁠nungen" },
    ]);
  });

  test("the folder distance ranks the joiner pair as the zero-width pair ranks", () => {
    expect(distanceOf(clean, joined)).toBe(4.25);
  });

  test("a visible hyphen still keeps the words distinct", () => {
    expect(narrow([{ label: clean }], "Rech-nungen")).toEqual([]);
    expect(distanceOf(clean, "Rech-nungen")).toBe(5);
  });
});
