import { describe, expect, test } from "vitest";
import { narrow } from "../../src/palette/narrow.js";
import { distanceOf } from "../../src/search/folder-word.js";

/* A pasted word may carry an invisible soft hyphen; find it without and with, in either order. */
const hyphenless = "Rechnungen";
const softHyphen = "Rech\u00adnungen";

describe("soft hyphen in pasted words", () => {
  test("narrow finds the label from either spelling, whichever way round", () => {
    expect(narrow([{ label: hyphenless }], softHyphen)).toEqual([{ label: hyphenless }]);
    expect(narrow([{ label: softHyphen }], hyphenless)).toEqual([{ label: softHyphen }]);
  });

  test("folder distance ranks the soft-hyphen pair as near as the sigma fold", () => {
    expect(distanceOf(hyphenless, softHyphen)).toBe(4.25);
    expect(distanceOf(softHyphen, hyphenless)).toBe(4.25);
  });

  test("a visible hyphen still separates the words", () => {
    expect(narrow([{ label: hyphenless }], "Rech-nungen")).toEqual([]);
    expect(distanceOf(hyphenless, "Rech-nungen")).toBe(5);
  });
});
