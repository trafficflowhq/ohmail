import { describe, expect, it } from "vitest";
import { detectSubjectToken, subjectCandidates } from "../../src/press/subject-rule.js";

/**
 * A bracket pair that holds only whitespace ("[     ]") carries no words: a rule keyed on it also
 * catches every other blank-bracketed subject the sender writes, so it is never offered as a token —
 * neither as a bracketed tag nor as a leading label before a colon.
 */
const blank = "[" + " ".repeat(5) + "]";

describe("an empty bracket pair is not a rule suggestion", () => {
  it("offers the real tag instead of the blank bracket of the same subject", () => {
    expect(detectSubjectToken(blank + " [Tax] Due", [blank + " [Tax] Paid", blank + " Lunch"])).toBe("[Tax]");
    expect(subjectCandidates(blank + " [Tax] Due")).toEqual(["[Tax]"]);
  });

  it("refuses each kind of empty bracket as a tag and as a leading label", () => {
    for (const pair of ["[ ]", "( )", "{ }"]) {
      expect(subjectCandidates(pair + ": Due")).toEqual([]);
    }
  });

  it("still offers a bracketed tag that holds a word", () => {
    expect(detectSubjectToken("[X] Due", ["[X] Paid"])).toBe("[X]");
  });
});
