/**
 * Paging long unspaced text must not end a page inside a grapheme: an accent, a flag pair and
 * a skin tone each belong to one letter, so the hard cut moves back to the grapheme's start.
 * Where the browser has no Intl.Segmenter the old surrogate-safe bound stays.
 */
import { describe, expect, it } from "vitest";
import { pageEnd, pageEnds } from "@ohmail/ui/long-text";

describe("a long letter with no spaces", () => {
  it("keeps an accent with its letter at the hard bound", () => {
    const text = "文".repeat(65_535) + "e\u0301z";
    expect(pageEnds(text, 2)).toEqual([65_535, 65_538]);
  });

  it("keeps a flag whole at the hard bound", () => {
    const text = "文".repeat(65_534) + "\u{1F1E8}\u{1F1ED}z";
    expect(pageEnds(text, 2)).toEqual([65_534, 65_539]);
  });

  it("keeps the flags of a long run whole", () => {
    const flag = "\u{1F1E8}\u{1F1ED}";
    const text = "x".repeat(65_471) + flag.repeat(17) + "z";
    expect((pageEnds(text, 2)[0]! - 65_471) % flag.length).toBe(0);
  });

  it("keeps a skin tone with its sign at the hard bound", () => {
    const text = "文".repeat(65_534) + "\u{1F44D}\u{1F3FD}z";
    expect(pageEnds(text, 2)).toEqual([65_534, 65_539]);
  });

  it("still cuts at the bound where the browser has no segmenter", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
    try {
      Object.defineProperty(Intl, "Segmenter", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(pageEnd("abc\u{1F600}z", 0, 4)).toBe(3);
      expect(pageEnd("abe\u0301z", 0, 3)).toBe(3);
    } finally {
      if (descriptor) Object.defineProperty(Intl, "Segmenter", descriptor);
    }
  });
});
