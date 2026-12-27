import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/**
 * A surname typed a word at a time: while the second word is still partial, the person whose surname holds it after
 * a word boundary must stay ahead of one whose name only happens to carry the letters inside a word.
 */
describe("the surname typed a word at a time", () => {
  const eva: AddressBookEntry = {
    address: "eva@kiln.example",
    name: "Eva Van Dyke",
    count: 1,
    lastAt: 0,
    evidence: "they_wrote",
  };
  const ivan: AddressBookEntry = {
    address: "ivan@kiln.example",
    name: "Ivan Dyke",
    count: 20,
    lastAt: 0,
    evidence: "they_wrote",
  };
  /* Ivan listed first: he wins any tie on mail volume, so the order can only come from the rank. */
  const book = [ivan, eva];

  it("the second word keeps the surname at a word boundary, even with a stray extra space", () => {
    for (const query of ["van d", "van  d"]) {
      expect(peopleFor(query, book).map((p) => p.name)).toEqual(["Eva Van Dyke", "Ivan Dyke"]);
      expect(onePersonMeant(query, book)).toBe(eva);
    }
  });

  it("the first word alone still puts the surname holder first", () => {
    expect(peopleFor("van", book).map((p) => p.name)).toEqual(["Eva Van Dyke", "Ivan Dyke"]);
  });
});
