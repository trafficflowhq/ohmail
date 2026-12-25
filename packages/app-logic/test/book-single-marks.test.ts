import { describe, expect, it } from "vitest";
import { proseDestination } from "../src/session/open-external.js";

const book = "https://example.invalid/book";

const pairs = [
  { opener: "‘", closer: "’", label: "curly single" },
  { opener: "‚", closer: "‘", label: "lower single" },
  { opener: "‹", closer: "›", label: "single guillemet" },
  { opener: "›", closer: "‹", label: "single guillemet inner" },
];

describe("single marks around a destination", () => {
  for (const pair of pairs) {
    it(`peels the ${pair.label} closing mark with its period`, () => {
      expect(proseDestination(`${book}${pair.closer}.`, pair.opener)).toBe(book);
    });
  }

  it("keeps a final curly single mark with no opener", () => {
    expect(proseDestination(`${book}’`)).toBe(`${book}’`);
  });
});
