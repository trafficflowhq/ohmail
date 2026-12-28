import { describe, expect, it } from "vitest";
import { firstNames } from "../../src/text/first-name.js";

const breaks = [
  ["zero-width space", "\u200b"],
  ["soft hyphen", "\u00ad"],
] as const;

describe("two senders of one first name, one spelling hiding an invisible break", () => {
  for (const [word, breakChar] of breaks) {
    it(`keeps both surnames apart when the second name carries a ${word}`, () => {
      const second = `An${breakChar}na Roth`;
      const names = ["Anna Berg", second, "Jo Lee"];
      const shown = firstNames(names);
      expect(names.map((name) => shown(name))).toEqual(["Anna Berg", second, "Jo"]);
    });
  }

  it("still cuts names that differ only in case to the first name", () => {
    const names = ["Anna Berg", "ANNA Berg", "Jo Lee"];
    const shown = firstNames(names);
    expect(names.map((name) => shown(name))).toEqual(["Anna", "ANNA", "Jo"]);
  });
});
