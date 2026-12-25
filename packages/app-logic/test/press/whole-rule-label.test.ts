import { describe, expect, it } from "vitest";
import { detectSubjectToken, subjectCandidates } from "../../src/press/subject-rule.js";

/**
 * A bracketed tag whose inside contains the separator character (`[Order-123]`, `(Case:123)`,
 * `{Track-123}`) must not also offer the fragment cut at that separator as a leading label.
 * The fragment `[Order` matches EVERY order of the sender; the whole tag matches one kind of mail.
 */
describe("a leading label is never a fragment of a bracketed tag", () => {
  it("answers null for tags that differ only in the number, and lists the whole tag", () => {
    expect(detectSubjectToken("[Order-123] Ready", ["[Order-456] Ready"])).toBeNull();
    const c = subjectCandidates("[Order-123] Ready");
    expect(c).toContain("[Order-123]");
    expect(c).not.toContain("[Order");
  });

  it("does the same for a parenthesised tag with a colon inside", () => {
    expect(detectSubjectToken("(Case:123) Ready", ["(Case:456) Ready"])).toBeNull();
    const c = subjectCandidates("(Case:123) Ready");
    expect(c).toContain("(Case:123)");
    expect(c).not.toContain("Case");
  });

  it("does the same for a braced tag with a hyphen inside", () => {
    expect(detectSubjectToken("{Track-123} Ready", ["{Track-456} Ready"])).toBeNull();
    const c = subjectCandidates("{Track-123} Ready");
    expect(c).toContain("{Track-123}");
    expect(c).not.toContain("Track");
  });

  it("still yields the complete tag when the very same tag repeats", () => {
    expect(detectSubjectToken("[Order-123] Ready", ["[Order-123] Late"])).toBe("[Order-123]");
  });

  it("still offers the plain hyphenated label with no bracket involved", () => {
    expect(detectSubjectToken("Rechnung 2026-08", ["Rechnung 2026-07"])).toBe("Rechnung 2026");
  });

  it("keeps the label after a closed tag when the separator sits outside it", () => {
    const c = subjectCandidates("[News] Alert: update");
    expect(c).toContain("[News]");
    expect(c).toContain("[News] Alert");
  });
});
