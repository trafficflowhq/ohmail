import { describe, expect, it } from "vitest";
import { firstNames } from "../../src/reader/head-names.js";

describe("firstNames on a surname-first recipient", () => {
  it("keeps a name written surname-first whole instead of cutting at the comma", () => {
    const names = ["Lindt, Nora", "Alex White"];
    const short = firstNames(names);
    expect(names.map((name) => short(name))).toEqual(["Lindt, Nora", "Alex"]);
  });

  it("still keeps two people of one first name whole", () => {
    const names = ["Alex White", "Alex North"];
    const short = firstNames(names);
    expect(names.map((name) => short(name))).toEqual(["Alex White", "Alex North"]);
  });
});
