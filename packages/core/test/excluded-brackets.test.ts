import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * The same emptied group with the parentheses pressed against the operands: the ends were cut as
 * stray marks, so the old order removed only the edges and left the separator searching.
 */
describe("a group of excluded words with no space at the parentheses", () => {
  it("empties a pipe-joined group when the parentheses touch the operands", () => {
    const q = "(-old | -new)";
    expect(positiveText(q)).toBe("");
    expect(excludedOperands(q)).toEqual(["old", "new"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps only the word beside an ampersand-joined group whose parentheses touch the operands", () => {
    const q = "ab (-alt & -neu)";
    expect(positiveText(q)).toBe("ab");
    expect(excludedOperands(q)).toEqual(["alt", "neu"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps an intact group beside an exclusion", () => {
    const q = "(ab | cd) -old";
    expect(positiveText(q)).toBe("(ab | cd)");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(true);
  });
});