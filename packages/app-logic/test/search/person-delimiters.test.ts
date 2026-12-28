/** Pasted punctuation from other scripts around a mailbox is not a person's address. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY keeps pasted quotation marks out", () => {
  const a = ["desk", "example.invalid"].join("@");

  it("is not a match for the mailbox wrapped in fullwidth parentheses", () => {
    expect(ADDRESS_QUERY.test(`（${a}）`)).toBe(false);
  });

  it("is not a match for the mailbox wrapped in corner brackets", () => {
    expect(ADDRESS_QUERY.test(`「${a}」`)).toBe(false);
  });

  it("is not a match for the mailbox wrapped in curly single quotes", () => {
    expect(ADDRESS_QUERY.test(`‘${a}’`)).toBe(false);
  });

  it("is still a match for a quoted local part on an international domain", () => {
    expect(ADDRESS_QUERY.test(['"front desk"', "col·legi.invalid"].join("@"))).toBe(true);
  });
});
