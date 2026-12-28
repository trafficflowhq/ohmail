import { describe, expect, it } from "vitest";
import { detectBodyToken, detectSubjectToken } from "../../src/press/subject-rule.js";

/**
 * A bracket pair padded with zero-width spaces looks empty on screen; the sender's real tag is
 * the one beside it. The sheet must offer that visible tag, not the blank-looking pair, in the
 * subject and in the body alike.
 */
const zwsp = String.fromCharCode(0x200b);
const emptyTag = "[" + zwsp + zwsp + zwsp + "]";

describe("an empty-looking bracket is not a suggestion", () => {
  it("offers the real tag, not the zero-width-padded pair (subject)", () => {
    expect(detectSubjectToken(emptyTag + " [OK] Due", [emptyTag + " [OK] Paid"])).toBe("[OK]");
  });

  it("offers the real tag, not the zero-width-padded pair (body)", () => {
    expect(detectBodyToken(emptyTag + " [OK] Due", [emptyTag + " [OK] Paid"])).toBe("[OK]");
  });

  it("keeps a tag whose brackets hold visible letters with an invisible one inside", () => {
    const tag = "[A" + zwsp + "B]";
    expect(detectSubjectToken(tag + " Due", [tag + " Paid"])).toBe(tag);
    expect(detectBodyToken(tag + " Due", [tag + " Paid"])).toBe(tag);
  });
});
