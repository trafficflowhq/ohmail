import { describe, expect, it } from "vitest";

import { firstNames } from "../../src/reader/head-names.js";

describe("firstNames with two spellings of one accent", () => {
  it("keeps both whole when the accents differ by encoding", () => {
    // "René" precomposed and "René" decomposed read alike but differ bytewise.
    const names = ["René Blanc", "Rene\u0301 Sommer"];
    expect(names.map(firstNames(names))).toEqual(names);
  });

  it("shortens only spellings that are truly alike after normalising", () => {
    const names = ["René Blanc", "Rene\u0301 Blanc", "Rene West"];
    expect(names.map(firstNames(names))).toEqual(["René", "Rene\u0301", "Rene"]);
  });
});
