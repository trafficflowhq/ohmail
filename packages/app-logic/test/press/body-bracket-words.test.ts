import { describe, expect, it } from "vitest";
import { detectBodyToken, subjectCandidates } from "../../src/press/subject-rule.js";

/**
 * The body detection must offer the same blank-bracket refusal the subject detection already makes:
 * a bracket pair holding only whitespace names no word, so "[     ] [Tax] Due" offers "[Tax]", never
 * the blank pair beside it — in the body text as well as in a subject.
 */
const blank = "[" + " ".repeat(5) + "]";

describe("a blank bracket is not a body suggestion", () => {
  it("offers the real tag of the body, not the blank bracket beside it", () => {
    expect(detectBodyToken(blank + " [Tax] Due", [blank + " [tax] Paid"])).toBe("[Tax]");
    expect(subjectCandidates(blank + " [Tax] Due")).toEqual(["[Tax]"]);
  });

  it("offers nothing for a blank bracket pair that repeats alone", () => {
    expect(detectBodyToken("(   ) Due", ["(   ) Paid"])).toBeNull();
  });

  it("still offers a bracketed tag that holds a word", () => {
    expect(detectBodyToken("Report: [OK] due", ["Report: [ok] paid"])).toBe("[OK]");
    expect(subjectCandidates("Report: [OK] due")).toEqual(["[OK]", "Report"]);
  });
});
