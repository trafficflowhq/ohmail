/**
 * The line budget counts a bare CR as a break, but the character-limit fallback must also see it as
 * a place to end: otherwise a page can split a working link in two. At the single line break step
 * the later of the last LF and the last CR before the bound wins, still inside the floor.
 */
import { describe, expect, it } from "vitest";
import { pageEnds } from "@ohmail/ui/long-text";

const url = "https://example.org/report";

describe("a long body keeps a link whole across the character bound", () => {
  it("ends the page at a bare carriage return before the bound", () => {
    const body = "x".repeat(65_520) + "\r" + url;
    const ends = pageEnds(body, 2);
    expect(ends).toEqual([65_521, body.length]);
    expect(body.slice(ends[0], ends[1])).toBe(url);
  });

  it("ends the page after the line feed of a carriage-return line feed pair", () => {
    const body = "x".repeat(65_520) + "\r\n" + url;
    const ends = pageEnds(body, 2);
    expect(ends).toEqual([65_522, body.length]);
    expect(body.slice(ends[0], ends[1])).toBe(url);
  });
});
