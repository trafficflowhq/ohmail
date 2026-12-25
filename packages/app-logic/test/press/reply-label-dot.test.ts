import { describe, expect, it } from "vitest";

import { detectSubjectToken } from "../../src/press/subject-rule.js";

/**
 * A dotted reply prefix ("Antw.:") must be stripped before the subject label is extracted, so the
 * sheet offers the real term ("Status") and not the broad prefix word for unrelated replies.
 */
describe("suggested subject label after a dotted reply prefix", () => {
  it("offers the label past a dotted reply prefix", () => {
    expect(detectSubjectToken("Antw.: Status: Monday", ["Antw.: Status: Friday"])).toBe("Status");
  });

  it("answers null when the dotted replies share nothing", () => {
    expect(detectSubjectToken("Antw.: Invoice", ["Antw.: Holiday"])).toBeNull();
  });

  it("keeps the undotted spelling beside a forward prefix", () => {
    expect(detectSubjectToken("AW: Status: Monday", ["WG: Status: Friday"])).toBe("Status");
  });
});
