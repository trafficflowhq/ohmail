import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * A separator whose neighbour an exclusion took ("ab & -old", "-alt | ab") is still asked as a
 * word, so the short search opens substring matching on the leftover letters.
 */
describe("a separator whose neighbour an exclusion took", () => {
  it("leaves no ampersand behind when the last term is excluded", () => {
    const q = "ab & -old";
    expect(positiveText(q)).toBe("ab");
    expect(substringOpen(q)).toBe(false);
    expect(excludedOperands(q)).toEqual(["old"]);
  });

  it("leaves no pipe behind when the first term is excluded", () => {
    const q = "-alt | ab";
    expect(positiveText(q)).toBe("ab");
    expect(substringOpen(q)).toBe(false);
    expect(excludedOperands(q)).toEqual(["alt"]);
  });

  it("drops a separator between two exclusions inside parentheses", () => {
    const q = "ab | (-old & -new)";
    expect(positiveText(q)).toBe("ab");
    expect(substringOpen(q)).toBe(false);
    expect(excludedOperands(q)).toEqual(["old", "new"]);
  });

  it("keeps an intact group beside an exclusion", () => {
    const q = "(ab | cd) -old";
    expect(positiveText(q)).toBe("(ab | cd)");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(true);
  });
});