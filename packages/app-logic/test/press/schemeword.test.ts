import { describe, expect, it } from "vitest";
import { detectSubjectToken } from "../../src/press/subject-rule.js";

/**
 * A subject that opens with a pasted web address is a link, not a labelled mail: the scheme's colon
 * must not offer "https" or "HTTP" as a rule term, or one sender's links all share a bogus rule.
 * A real leading label elsewhere in the same sender's mail is still offered.
 */
describe("a pasted URL does not suggest a scheme rule", () => {
  const others = ["https://b.example/holiday", "http://b.example", "Status: Open"];

  it("offers nothing for a pasted https link", () => {
    expect(detectSubjectToken("https://a.example/meeting", others)).toBeNull();
  });

  it("offers nothing for a reply-prefixed upper-case scheme", () => {
    expect(detectSubjectToken("Re: HTTP://a.example", others)).toBeNull();
  });

  it("still offers a real leading label", () => {
    expect(detectSubjectToken("Status: Done", others)).toBe("Status");
  });
});
