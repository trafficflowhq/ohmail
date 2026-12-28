import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * A colon with whitespace on both sides is a separator, not part of the search: it must not leave a
 * stray mark in the words asked, which would open substring matching for a short leftover word.
 * A colon attached to a word is part of that word.
 */
describe("a lone colon beside an exclusion", () => {
  it("leaves no colon behind in ab : -old", () => {
    const q = "ab : -old";
    expect(positiveText(q)).toBe("ab");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("leaves no mark behind in -old ! ab", () => {
    const q = "-old ! ab";
    expect(positiveText(q)).toBe("ab");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps a colon attached to a word: ID: -old", () => {
    const q = "ID: -old";
    expect(positiveText(q)).toBe("ID:");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(true);
  });

  it("keeps the attached colon and drops the lone one: ID: : -old", () => {
    const q = "ID: : -old";
    expect(positiveText(q)).toBe("ID:");
    expect(excludedOperands(q)).toEqual(["old"]);
    expect(substringOpen(q)).toBe(true);
  });
});