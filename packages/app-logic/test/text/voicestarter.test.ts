import { describe, expect, it } from "vitest";
import { firstNames } from "../../src/text/first-name.js";

describe("a first word that is only an invisible mark", () => {
  it("skips the mark and keeps the visible first name beside a plain pair", () => {
    const names = ["\u200e Ada Lund", "Jo May"];
    const shown = firstNames(names);
    expect(names.map((name) => shown(name))).toEqual(["Ada", "Jo"]);
  });

  it("keeps both full names when the visible first words collide", () => {
    const names = ["\u034f Ada Lund", "Ada Beck"];
    const shown = firstNames(names);
    expect(names.map((name) => shown(name))).toEqual(names.slice());
  });

  it("keeps an interior joiner inside the first word", () => {
    const names = ["An\u200dna Lee", "Jo May"];
    const shown = firstNames(names);
    expect(names.map((name) => shown(name))).toEqual(["An\u200dna", "Jo"]);
  });
});
