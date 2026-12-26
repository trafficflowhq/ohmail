import { describe, expect, it } from "vitest";
import { detectSubjectToken, subjectCandidates } from "../../src/press/subject-rule.js";

/**
 * A tag whose inside is too long for the tag regex, or a bracket left unclosed, yields no complete
 * tag — but the separator inside it must not then cut a leading label out of the fragment either:
 * `[Order` from `[Order-999] Paid` would match every order of the sender.
 */
describe("a long or unclosed tag offers no leading label", () => {
  it("offers nothing when the tag regex cannot take the inside", () => {
    const subject = "[Order-" + "x".repeat(81) + "] Ready";
    expect(subjectCandidates(subject)).toEqual([]);
    expect(detectSubjectToken(subject, ["[Order-999] Paid"])).toBeNull();
  });

  it("offers nothing for a bracket that never closes", () => {
    const subject = "[Order-123 Ready";
    expect(subjectCandidates(subject)).toEqual([]);
    expect(detectSubjectToken(subject, ["[Order-999] Paid"])).toBeNull();
  });

  it("still offers tag and label when the tag is closed", () => {
    expect(subjectCandidates("[News] Alert: update")).toEqual(["[News]", "[News] Alert"]);
  });
});
