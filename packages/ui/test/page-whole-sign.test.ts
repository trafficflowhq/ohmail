/**
 * A page must never split an emoji pair in half: a lone high surrogate at the end of a page
 * paints as a broken box. At the hard fallback the bound gives the high half back, and a page
 * of size one that begins on the pair carries the whole pair.
 */
import { describe, expect, it } from "vitest";
import { pageEnd, pageEnds } from "@ohmail/ui/long-text";

describe("a long letter at a larger size", () => {
  it("ends the first page before an emoji pair the hard bound splits", () => {
    const text = "a".repeat(65_535) + "\u{1F600}z";
    const ends = pageEnds(text, 2);
    expect(ends).toEqual([65_535, 65_538]);
    let from = 0;
    let joined = "";
    for (const end of ends) {
      joined += text.slice(from, end);
      from = end;
    }
    expect(joined).toBe(text);
  });

  it("keeps each pair whole across three small pages", () => {
    const text = "abc\u{1F600}xyz";
    const ends = pageEnds(text, 3, 4);
    expect(ends).toEqual([3, 7, 8]);
    let from = 0;
    let joined = "";
    for (const end of ends) {
      joined += text.slice(from, end);
      from = end;
    }
    expect(joined).toBe(text);
  });

  it("carries a whole pair when a page of size one begins on it", () => {
    expect(pageEnd("\u{1F600}z", 0, 1)).toBe(2);
  });

  it("leaves an intact pair inside the page at the bound", () => {
    expect(pageEnd("ab\u{1F600}z", 0, 4)).toBe(4);
  });

  it("keeps the soft break before the size bound", () => {
    expect(pageEnd("ab\ncd", 0, 5, 1)).toBe(3);
  });
});
