import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * A parenthesis group whose every word is excluded goes whole, `or` included: nothing is left
 * of `( -old OR -new )` to search as a bare shape.
 */
describe("a group holding only excluded words", () => {
  it("asks nothing, opens no substring arm, and still lists its exclusions", () => {
    const q = "( -old OR -new )";
    expect(positiveText(q)).toBe("");
    expect(substringOpen(q)).toBe(false);
    expect(excludedOperands(q)).toEqual(["old", "new"]);
  });

  it("leaves the words outside the group as the whole ask", () => {
    expect(positiveText("invoice OR ( -old OR -new )")).toBe("invoice");
  });

  it("keeps an intact group beside an exclusion", () => {
    expect(positiveText("(invoice OR bill) -old")).toBe("(invoice OR bill)");
    expect(excludedOperands("(invoice OR bill) -old")).toEqual(["old"]);
  });
});