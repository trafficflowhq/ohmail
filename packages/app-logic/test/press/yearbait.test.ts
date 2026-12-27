import { describe, expect, it } from "vitest";
import { detectSubjectToken } from "../../src/press/subject-rule.js";

describe("a date at the start of a subject suggests no rule for the whole year", () => {
  it("offers nothing for two unrelated dated subjects sharing only the year", () => {
    expect(detectSubjectToken("2026-12-14 Invoice", ["2026-12-15 Password reset"])).toBeNull();
    expect(detectSubjectToken("2026-12-14 [Rail] Ticket", ["2026-12-15 [Bus] Ticket"])).toBeNull();
  });

  it("keeps offering a repeated sender tag behind a date", () => {
    expect(detectSubjectToken("2026-12-14 [Rail] Ticket", ["2026-12-15 [Rail] Ticket"])).toBe("[Rail]");
  });
});
