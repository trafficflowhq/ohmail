/** A local part quoted whole may hold a space or an @, but the address as a whole stays out of quotes. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY reads a quoted local part", () => {
  const host = "bücher.invalid";

  it("is a match for a local part quoted with a space inside", () => {
    expect(ADDRESS_QUERY.test(['"front desk"', host].join("@"))).toBe(true);
  });

  it("is a match for a local part quoted with an @ inside", () => {
    expect(ADDRESS_QUERY.test(['"front@desk"', host].join("@"))).toBe(true);
  });

  it("is not a match for a bare pair of names separated by a comma", () => {
    expect(ADDRESS_QUERY.test(["desk,team", host].join("@"))).toBe(false);
  });

  it("is still a match for a plain tag local part", () => {
    expect(ADDRESS_QUERY.test(["desk+tax", host].join("@"))).toBe(true);
  });

  it("is not a match for the whole mailbox wrapped in double quotes", () => {
    expect(ADDRESS_QUERY.test(`"${["desk+tax", host].join("@")}"`)).toBe(false);
  });
});
