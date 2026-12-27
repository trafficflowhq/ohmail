import { describe, expect, test } from "vitest";
import { narrow } from "../../src/palette/narrow.js";
import { distanceOf } from "../../src/search/folder-word.js";

/* A pasted word may hide a zero-width space; find it without and with, in either order. */
const hyphenless = "Rechnungen";
const zeroWidthSpace = "Rech\u200bnungen";

describe("zero-width space in pasted words", () => {
  test("narrow finds the label from either spelling, whichever way round", () => {
    expect(narrow([{ label: hyphenless }], zeroWidthSpace)).toEqual([{ label: hyphenless }]);
    expect(narrow([{ label: zeroWidthSpace }], hyphenless)).toEqual([{ label: zeroWidthSpace }]);
  });

  test("folder distance ranks the zero-width pair as near as the soft-hyphen pair", () => {
    expect(distanceOf(hyphenless, zeroWidthSpace)).toBe(4.25);
    expect(distanceOf(zeroWidthSpace, hyphenless)).toBe(4.25);
  });

  test("a lone zero-width space against the whole word still misses", () => {
    expect(narrow([{ label: hyphenless }], "\u200b")).toEqual([]);
    expect(distanceOf(hyphenless, "\u200b")).toBe(5);
  });
});
