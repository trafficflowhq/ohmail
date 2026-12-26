/**
 * A link after a tab or a nonbreaking space stays whole at the page bound, as one after an
 * ordinary space does: the page break is looked for in the same whitespace class the plain
 * link scanner excludes, not in plain spaces alone.
 */
import { describe, expect, it } from "vitest";
import { BODY_PAGE_CHARS, pageEnd } from "../src/format/long-text.js";

const LINK = "https://example.test/ticket";

describe("a link after whitespace a plain-space lookup misses", () => {
  for (const [name, separator] of [
    ["tab", "\t"],
    ["nonbreaking space", "\u00a0"],
  ] as const) {
    it(`keeps a ${name}-split link whole`, () => {
      const text = "x".repeat(BODY_PAGE_CHARS - 12) + separator + LINK;
      const end = pageEnd(text, 0);
      expect(end).toBe(BODY_PAGE_CHARS - 11);
      expect(text.slice(end)).toBe(LINK);
    });
  }

  it("ends hard at the bound when the page holds no whitespace", () => {
    expect(pageEnd("x".repeat(BODY_PAGE_CHARS + 5), 0)).toBe(BODY_PAGE_CHARS);
  });
});
