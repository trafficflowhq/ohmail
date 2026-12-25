import { describe, expect, it } from "vitest";
import { proseDestination } from "../src/session/open-external.js";

const book = "https://example.invalid/book";
const path = "https://example.invalid/a(b)";

const pairs = [
  { opener: "„", closer: "“", label: "german" },
  { opener: "“", closer: "”", label: "english" },
  { opener: "«", closer: "»", label: "swiss" },
  { opener: "»", closer: "«", label: "swiss inner" },
];

describe("quote pairs around a destination", () => {
  for (const pair of pairs) {
    it(`peels the ${pair.label} closing quote with its period`, () => {
      expect(proseDestination(`${book}${pair.closer}.`, pair.opener)).toBe(book);
    });

    it(`keeps a balanced path in ${pair.label} prose`, () => {
      expect(proseDestination(`${path}${pair.closer}`, pair.opener)).toBe(path);
    });
  }

  it("keeps a terminal » with no opener", () => {
    expect(proseDestination(`${book}»`)).toBe(`${book}»`);
  });

  it("keeps a ” that does not close «", () => {
    expect(proseDestination(`${book}”`, "«")).toBe(`${book}”`);
  });

  it("still peels a straight apostrophe", () => {
    expect(proseDestination(`${book}'`, "'")).toBe(book);
  });

  it("peels an apostrophe pair around a parenthesised path", () => {
    expect(proseDestination(`${path}).`, "'")).toBe(path);
  });
});
