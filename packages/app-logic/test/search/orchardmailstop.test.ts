/** Pasted sentence endings after a mailbox stay out of the address a person picks. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY keeps sentence endings out of the exact person choice", () => {
  const a = ["desk", "example.invalid"].join("@");

  it("is not a match for the mailbox followed by a fullwidth comma", () => {
    expect(ADDRESS_QUERY.test(`${a}\uFF0C`)).toBe(false);
  });

  it("is not a match for the mailbox followed by an ideographic full stop", () => {
    expect(ADDRESS_QUERY.test(`${a}\u3002`)).toBe(false);
  });

  it("is not a match for the mailbox followed by an Arabic comma", () => {
    expect(ADDRESS_QUERY.test(`${a}\u060C`)).toBe(false);
  });

  it("is not a match for the mailbox followed by a zero-width space", () => {
    expect(ADDRESS_QUERY.test(`${a}\u200B`)).toBe(false);
  });

  it("is still a match for a quoted local part on an international domain", () => {
    expect(ADDRESS_QUERY.test(['"front desk"', "col·legi.invalid"].join("@"))).toBe(true);
  });

  it("is still a match for a final label ending in a combining mark", () => {
    expect(ADDRESS_QUERY.test(["desk", "example.cafe\u0301"].join("@"))).toBe(true);
  });

  it.each(["\u05d0\u05f3.example", "\u30a2\u30fb.example"])(
    "is still a match for the domain %s",
    (domain) => {
      expect(ADDRESS_QUERY.test(["desk", domain].join("@"))).toBe(true);
    },
  );
});
