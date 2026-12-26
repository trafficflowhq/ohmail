/** A pasted path or an angle-bracketed address is not a bare mailbox, bracket and all. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY keeps pasted paths and brackets out", () => {
  const address = ["pasted", "example.invalid"].join("@");

  it("is not a match for the address wearing a pasted path", () => {
    expect(ADDRESS_QUERY.test(`${address}/notes`)).toBe(false);
  });

  it("is not a match for the address in an ftp link", () => {
    expect(ADDRESS_QUERY.test(`ftp://${address}`)).toBe(false);
  });

  it("is not a match for the address wrapped in literal angle brackets", () => {
    expect(ADDRESS_QUERY.test(`<${address}>`)).toBe(false);
  });

  it("is still a match for a slash-and-plus local part on an international domain", () => {
    const person = ["team/desk+tax", "bücher.invalid"].join("@");
    expect(ADDRESS_QUERY.test(person)).toBe(true);
  });
});
