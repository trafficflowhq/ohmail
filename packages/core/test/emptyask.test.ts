import { describe, expect, it } from "vitest";
import { excludedOperands, positiveText, substringOpen } from "../src/search-rank.js";

/**
 * An exclusion-only query joined by separators: the separators were read as search text, so the
 * query asked for everything instead of nothing.
 */
describe("separators between exclusions only", () => {
  it("treats a pipe-joined pair of exclusions as asking nothing", () => {
    const q = "-old | -new";
    expect(positiveText(q)).toBe("");
    expect(excludedOperands(q)).toEqual(["old", "new"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("treats an ampersand-joined pair of exclusions as asking nothing", () => {
    const q = "-old & -new";
    expect(positiveText(q)).toBe("");
    expect(excludedOperands(q)).toEqual(["old", "new"]);
    expect(substringOpen(q)).toBe(false);
  });

  it("keeps a lone pipe as search text", () => {
    const q = "|";
    expect(positiveText(q)).toBe("|");
    expect(excludedOperands(q)).toEqual([]);
    expect(substringOpen(q)).toBe(true);
  });
});