import { describe, expect, it } from "vitest";
import { detectSubjectToken } from "../../src/press/subject-rule.js";

/**
 * A combining accent sits between two letters of a hyphenated word: `Cafe\u0301` ends on the mark,
 * not on a letter, so a check of the single code unit before the hyphen calls the word cut and a
 * fragment rule is offered. The boundary must be a letter cluster — letters with their marks.
 */
describe("a hyphen after a combining accent keeps the whole label", () => {
  it("offers null for the probe pair whose compound differs", () => {
    expect(detectSubjectToken("Cafe\u0301-Shop: Paket", ["Cafe\u0301-Bar: Heute"])).toBeNull();
  });

  it("offers the whole accented compound when it repeats", () => {
    expect(detectSubjectToken("Cafe\u0301-Shop: Paket", ["Cafe\u0301-Shop: Heute"])).toBe("Cafe\u0301-Shop");
  });

  it("still cuts a hyphen before a non-letter cluster", () => {
    expect(detectSubjectToken("Cafe\u0301-2026: Paket", ["Cafe\u0301-2027: Heute"])).toBe("Cafe\u0301");
  });

  it("keeps the plain date cut", () => {
    expect(detectSubjectToken("Rechnung 2026-08", ["Rechnung 2026-07"])).toBe("Rechnung 2026");
  });
});
