import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const LABELS = [
  { label: "Tag Bu\u0308ro" },
  { label: "Tag Büro" },
  { label: "Tag Buch" },
  { label: "Tag Cafe\u0301" },
  { label: "Tag Café" },
] as const;

describe("command match keeps the decomposed spelling out", () => {
  it("Bu returns only the plain Buch row, not the decomposed one", () => {
    expect(narrow(LABELS, "Bu")).toEqual([LABELS[2]]);
  });

  it("Bü returns both umlaut rows in order", () => {
    expect(narrow(LABELS, "Bü")).toEqual([LABELS[0], LABELS[1]]);
  });

  it("CafE returns neither accented row", () => {
    expect(narrow(LABELS, "CafE")).toEqual([]);
  });
});
