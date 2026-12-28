/** Pasted markup — asterisks, backticks, a backslash and notes — must not pass as a mailbox. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY keeps pasted markup and notes out", () => {
  const a = ["desk", "example.invalid"].join("@");

  it("is not a match for the mailbox enclosed in asterisks", () => {
    expect(ADDRESS_QUERY.test(`**${a}**`)).toBe(false);
  });

  it("is not a match for the mailbox wrapped in backticks", () => {
    expect(ADDRESS_QUERY.test("`" + a + "`")).toBe(false);
  });

  it("is not a match for the mailbox followed by a backslash and notes", () => {
    expect(ADDRESS_QUERY.test(`${a}\\notes`)).toBe(false);
  });

  it("is still a match for a slash-and-tag name on an international host", () => {
    expect(ADDRESS_QUERY.test(["team/desk+tax", "col·legi.invalid"].join("@"))).toBe(true);
  });
});
