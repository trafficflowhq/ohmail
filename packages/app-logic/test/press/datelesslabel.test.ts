import { describe, expect, it } from "vitest";
import { detectSubjectToken } from "../../src/press/subject-rule.js";

describe("a date prefix shared by unrelated letters suggests no filing rule", () => {
  it.each(["14.12.2026", "12/14/2026"])("offers nothing for %s - Invoice vs %s - Holiday", (prefix) => {
    expect(detectSubjectToken(`${prefix} - Invoice`, [`${prefix} - Holiday`])).toBeNull();
  });

  it("keeps offering a letter prefix with digits in it", () => {
    expect(detectSubjectToken("Büro 42 - Invoice", ["Büro 42 - Holiday"])).toBe("Büro 42");
  });
});
