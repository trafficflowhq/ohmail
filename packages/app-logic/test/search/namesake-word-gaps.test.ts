import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor, sharesName } from "../../src/search/people.js";

/**
 * The same name written with an ordinary space and with a nonbreaking space must read as one name:
 * both people come up for either spelling, and neither is taken for the only one.
 */
const spaced: AddressBookEntry = {
  address: "0@example.org",
  name: "Anna Meier",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const narrowSpaced: AddressBookEntry = {
  address: "1@example.org",
  name: "Anna\u00a0Meier",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const book = [spaced, narrowSpaced];

describe("two people whose names differ only by the space before the family name", () => {
  it("either spelling of the query lists both, and no one person is meant", () => {
    for (const query of ["Anna Meier", "Anna\u00a0Meier"]) {
      expect(peopleFor(query, book)).toEqual([spaced, narrowSpaced]);
      expect(sharesName(spaced, book)).toBe(true);
      expect(sharesName(narrowSpaced, book)).toBe(true);
      expect(onePersonMeant(query, book)).toBeNull();
    }
  });

  it("the exact address still picks her", () => {
    expect(onePersonMeant("0@example.org", book)).toBe(spaced);
  });
});
