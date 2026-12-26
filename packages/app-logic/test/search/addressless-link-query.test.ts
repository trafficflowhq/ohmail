/** A pasted link — https, http or mailto — is not an address, address and all. */
import { describe, expect, it } from "vitest";
import { ADDRESS_QUERY } from "../../src/search/constants.js";

describe("ADDRESS_QUERY refuses links", () => {
  const address = ["desk+tax", "bücher.invalid"].join("@");

  it("is not a match for a pasted https link with the address in its query", () => {
    expect(ADDRESS_QUERY.test(`https://example.invalid/?user=${address}`)).toBe(false);
  });

  it("is not a match for a pasted mailto link, upper case", () => {
    expect(ADDRESS_QUERY.test(`MAILTO:${address}`)).toBe(false);
  });

  it("is still a match for the address alone", () => {
    expect(ADDRESS_QUERY.test(address)).toBe(true);
  });
});
