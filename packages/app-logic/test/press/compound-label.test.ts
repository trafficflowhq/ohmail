import { describe, expect, it } from "vitest";
import { detectSubjectToken } from "../../src/press/subject-rule.js";

/**
 * A hyphen between two letters joins words (`Online-Banking`, `Zahn-Arzpraxis`); it is not a label
 * separator. Only a non-letter hyphen (date `2026-08`) or another separator cuts the label.
 */
describe("a hyphenated compound keeps its whole label", () => {
  it("does not offer the fragment Online for a banking subject", () => {
    expect(detectSubjectToken("Online-Banking: Auszug", ["Online-Shop: Versand"])).toBeNull();
  });

  it("offers the whole compound when it repeats", () => {
    expect(detectSubjectToken("Online-Banking: Auszug", ["Online-Banking: Post"])).toBe("Online-Banking");
  });

  it("still cuts a date hyphen between digits", () => {
    expect(detectSubjectToken("Rechnung 2026-08", ["Rechnung 2026-07"])).toBe("Rechnung 2026");
  });
});
