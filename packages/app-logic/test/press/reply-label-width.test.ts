import { describe, expect, it } from "vitest";

import { detectSubjectToken } from "../../src/press/subject-rule.js";

/**
 * Reply prefixes whose colon is fullwidth (CJK mail) must strip the same way as the ASCII one:
 * otherwise the bracket count `[3]` looks like the sender's tag and the real label past a
 * differently-spelled prefix is missed.
 */
describe("suggested subject label with a fullwidth reply colon", () => {
  it("keeps a plain company label", () => {
    expect(detectSubjectToken("BLS: Ride", ["BLS: Trip"])).toBe("BLS");
  });

  it("does not offer the reply bracket count as the token", () => {
    expect(detectSubjectToken("Re[3]： Invoice", ["Re[3]： Holiday"])).toBeNull();
  });

  it("finds the label past prefixes spelled with a fullwidth colon", () => {
    expect(detectSubjectToken(" AW： Status: Montag", ["WG： Status: Freitag"])).toBe("Status");
  });
});
