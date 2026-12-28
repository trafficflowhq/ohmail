import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const ROWS = [{ label: "New message" }, { label: "Go to News" }] as const;

/* A pasted query can hide a zero-width space inside a word: it must not split the word apart. */
describe("a palette query with an invisible joiner inside a word", () => {
  it("reads New with a hidden zero-width space and an s as one joined word", () => {
    expect(narrow(ROWS, "New\uFEFFs")).toEqual([ROWS[1]]);
  });

  it("returns nothing for a query that is only a format mark", () => {
    expect(narrow(ROWS, "\uFEFF")).toEqual([]);
  });

  it("splits on a nonbreaking space so both rows stay, in order", () => {
    expect(narrow(ROWS, "New\u00a0s")).toEqual([ROWS[0], ROWS[1]]);
  });
});
