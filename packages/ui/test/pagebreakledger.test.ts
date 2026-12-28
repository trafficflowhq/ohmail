/**
 * The single line break behind a page's end comes from the forward scan's own bookkeeping, not
 * from backward searches over the whole text: opening more of a long report must not rescan the
 * earlier pages' characters.
 */
import { describe, expect, it, vi } from "vitest";
import { pageEnd, pageEnds } from "@ohmail/ui/long-text";

describe("the page break ledger", () => {
  it("ends pages at the last break without searching backward", () => {
    const text = "x".repeat(14) + "\n" + "y".repeat(14) + "\n" + "z".repeat(18);
    let ends: number[] = [];
    let onText = 0;
    const spy = vi.spyOn(String.prototype, "lastIndexOf");
    try {
      ends = pageEnds(text, 2, 16);
      onText = spy.mock.contexts.filter((ctx) => String(ctx) === text).length;
    } finally {
      spy.mockRestore();
    }
    expect(ends).toEqual([15, 30]);
    expect(onText).toBe(0);
  });

  it("takes the break the forward scan last saw when its line feed sits at the floor", () => {
    expect(pageEnd("x".repeat(13) + "\r\n" + "y".repeat(4), 0, 16)).toBe(15);
  });
});
