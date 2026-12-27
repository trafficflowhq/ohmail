import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * Two exclusions joined by a separator (`ab -old & -new`, `ab -old | -new`): the `&` / `|` between
 * them was left standing and became a word asked, so the search opened substring matching on two letters.
 */
describe("separators between excluded words leave the short search", () => {
  it("drops an ampersand between two exclusions", () => {
    const q = "ab -old & -new";
    expect(positiveText(q)).toBe("ab");
    expect(excludedOperands(q)).toEqual(["old", "new"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("drops a pipe between two exclusions", () => {
    const q = "ab -old | -new";
    expect(positiveText(q)).toBe("ab");
    expect(excludedOperands(q)).toEqual(["old", "new"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps an intact group beside an exclusion", () => {
    const q = "(ab | cd) -old";
    expect(positiveText(q)).toBe("(ab | cd)");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(true);
  });
});