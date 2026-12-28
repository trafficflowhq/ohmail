import { describe, expect, it } from "vitest";
import { firstNames } from "../../src/text/first-name.js";

describe("a first word that is only an invisible break", () => {
  it("skips the empty word and keeps the visible first name", () => {
    const names = ["\u200b Ada Lund", "Jo May"];
    const shown = firstNames(names);
    expect(names.map((name) => shown(name))).toEqual(["Ada", "Jo"]);
  });

  it("keeps a word that hides a byte order mark whole", () => {
    const names = ["An\ufeffna Lee", "Anna May"];
    const shown = firstNames(names);
    expect(names.map((name) => shown(name))).toEqual(["An\ufeffna Lee", "Anna May"]);
  });
});
