import { describe, expect, it } from "vitest";
import { firstNames } from "../../src/text/first-name.js";

describe("two recipients one direction mark apart", () => {
  it("keeps both whole names when a direction mark hides a first-name collision", () => {
    const pair = ["\u200eAda Lund", "Ada Beck"];
    const shown = firstNames(pair);
    expect(pair.map((name) => shown(name))).toEqual(pair.slice());
  });

  it("counts one person once when a direction mark sits inside the surname", () => {
    const pair = ["Ada Lund", "Ada Lu\u200end"];
    const shown = firstNames(pair);
    expect(pair.map((name) => shown(name))).toEqual(["Ada", "Ada"]);
  });

  it("keeps a joiner inside the first word significant beside a plain pair", () => {
    const pair = ["An\u200dna Lee", "Anna Beck"];
    const shown = firstNames(pair);
    expect(pair.map((name) => shown(name))).toEqual(["An\u200dna", "Anna"]);
  });
});
