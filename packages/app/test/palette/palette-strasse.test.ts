import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const ROWS = [{ label: "Tag: Straße…" }, { label: "Tag: Strasse…" }] as const;

describe("palette tag spelling", () => {
  it("finds both spellings from a query typed with ss", () => {
    expect(narrow(ROWS, "strasse tag")).toEqual([ROWS[0], ROWS[1]]);
  });

  it("finds both spellings from a query typed with the sharp s", () => {
    expect(narrow(ROWS, "STRAẞE")).toEqual([ROWS[0], ROWS[1]]);
  });

  it("still misses a row the query does not spell", () => {
    expect(narrow(ROWS, "strase")).toEqual([]);
  });

  it("returns the input rows by identity when only whitespace was typed", () => {
    expect(narrow(ROWS, "   ")).toBe(ROWS);
  });
});
