import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const ROWS = [{ label: "Go to the Ohbox" }, { label: "Zur Ohbox" }, { label: "Open Search" }] as const;

/* Pasted query text can hide a zero-width space or a soft hyphen between two words. */
describe("a palette command pasted with an invisible word between spaces", () => {
  it("ignores a zero-width space standing alone between words", () => {
    expect(narrow(ROWS, "go \u200b ohbox")).toEqual([ROWS[0]]);
  });

  it("ignores a soft hyphen standing alone between words", () => {
    expect(narrow(ROWS, "Ohbox \u00ad Zur")).toEqual([ROWS[1]]);
  });

  it("returns nothing when the words match no single label", () => {
    expect(narrow(ROWS, "go \u200b search")).toEqual([]);
    expect(narrow(ROWS, " \u200b ")).toEqual([]);
  });

  it("returns the original rows for an empty or whitespace-only query", () => {
    expect(narrow(ROWS, " ")).toBe(ROWS);
    expect(narrow(ROWS, "\t")).toBe(ROWS);
  });
});
