import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * A parenthesis group emptied by exclusions goes WHOLE, its stray separators included: `|` and `&`
 * left behind became the words asked, opening substring matching on a two-letter search.
 */
describe("an emptied exclusion pair leaves no stray mark", () => {
  it("empties a group of exclusions written with pipes", () => {
    const q = "( -old | -new )";
    expect(positiveText(q)).toBe("");
    expect(excludedOperands(q)).toEqual(["old", "new"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps only the word beside a group holding exclusions joined by an ampersand", () => {
    const q = "ab ( -alt & -neu )";
    expect(positiveText(q)).toBe("ab");
    expect(excludedOperands(q)).toEqual(["alt", "neu"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps an intact group beside an exclusion", () => {
    expect(positiveText("(ab | cd) -old")).toBe("(ab | cd)");
    expect(excludedOperands("(ab | cd) -old")).toEqual(["old"]);
  });
});