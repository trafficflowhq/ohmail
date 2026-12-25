/**
 * The line budget counts every break parsePlain renders as a line — bare CR, LF or CRLF alike —
 * so a body of bare-CR lines cannot push a page past the ceiling.
 */
import { describe, expect, it } from "vitest";
import { pageEnd, pageEnds } from "@ohmail/ui/long-text";

describe("a page of mixed line endings", () => {
  it("counts bare carriage returns against the line budget", () => {
    const ends = pageEnds("a\r".repeat(2050) + "End", 2);
    expect(ends).toEqual([4096, 4103]);
  });

  it("takes a bare carriage return as one break", () => {
    expect(pageEnd("a\rb\r\nc\nd", 0, 20, 2)).toBe(5);
  });

  it("takes a carriage-return line feed as one break", () => {
    expect(pageEnd("a\r\nb\r\nc", 0, 20, 2)).toBe(6);
  });

  it("takes a line feed as one break", () => {
    expect(pageEnd("a\nb\nc", 0, 20, 2)).toBe(4);
  });

  it("ends a page before a carriage-return line feed the character bound splits", () => {
    expect(pageEnd("ab\r\ncd", 0, 3, 1)).toBe(2);
  });

  it("consumes a split pair at the page's own start so the loop moves", () => {
    expect(pageEnd("\r\nab", 0, 1, 1)).toBe(2);
  });
});
