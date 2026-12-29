import { describe, expect, it } from "vitest";
import { firstNames } from "../../src/text/first-name.js";

describe("firstNames after a title or an initial", () => {
  it("pairs an abbreviated first name with a plain one, keeping it whole", () => {
    const names = ["Dr. Eva Roth", "Ben Meier"];
    expect(names.map(firstNames(names))).toEqual(["Dr. Eva Roth", "Ben"]);
  });

  it("keeps a one-letter initial whole", () => {
    const names = ["J. Keller", "Ben Meier"];
    expect(names.map(firstNames(names))).toEqual(["J. Keller", "Ben"]);
  });

  it("still shortens plain first names", () => {
    const names = ["Anna Keller", "Ben Meier"];
    expect(names.map(firstNames(names))).toEqual(["Anna", "Ben"]);
  });
});
