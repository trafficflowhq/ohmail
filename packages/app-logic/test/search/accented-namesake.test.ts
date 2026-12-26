import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor, sharesName } from "../../src/search/people.js";

/**
 * The same name written once composed and once with a combining accent must still read as one name:
 * both people come up for either spelling, and neither is taken for the only one.
 */
const composed: AddressBookEntry = {
  address: "0@example.org",
  name: "Renée",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const decomposed: AddressBookEntry = {
  address: "1@example.org",
  name: "Rene\u0301e",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const book = [composed, decomposed];

describe("two people whose names differ only in accent encoding", () => {
  it("either spelling of the query lists both, in order, and no one person is meant", () => {
    for (const query of ["Renée", "Rene\u0301e"]) {
      expect(peopleFor(query, book)).toEqual([composed, decomposed]);
      expect(sharesName(composed, book)).toBe(true);
      expect(sharesName(decomposed, book)).toBe(true);
      expect(onePersonMeant(query, book)).toBeNull();
    }
  });

  it("the exact address still picks her", () => {
    expect(onePersonMeant("0@example.org", book)).toBe(composed);
  });
});
