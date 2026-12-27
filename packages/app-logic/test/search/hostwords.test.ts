/** A whole mailbox wearing quotes, one in parentheses or one followed by a comma is punctuation, not an address. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY keeps punctuation around a mailbox out", () => {
  const a = ["desk", "example.invalid"].join("@");

  it("is not a match for the mailbox enclosed in ASCII double quotes", () => {
    expect(ADDRESS_QUERY.test(`"${a}"`)).toBe(false);
  });

  it("is not a match for the mailbox wrapped in parentheses", () => {
    expect(ADDRESS_QUERY.test(`(${a})`)).toBe(false);
  });

  it("is not a match for the mailbox followed by a comma", () => {
    expect(ADDRESS_QUERY.test(`${a},`)).toBe(false);
  });

  it("is still a match for a tag before an international host with a mark of its own", () => {
    expect(ADDRESS_QUERY.test(["desk+news", "col·legi.invalid"].join("@"))).toBe(true);
  });

  it("is still a match for a quoted local part alone on an international domain", () => {
    const person = ['"desk"', "bücher.invalid"].join("@");
    expect(ADDRESS_QUERY.test(person)).toBe(true);
  });
});
