import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor, sharesName } from "../../src/search/people.js";

/**
 * The final sigma ς and the plain sigma σ are one letter: a name typed with either form must meet the other in the
 * book, both in the list and in the finished name.
 */
describe("a typed name that reaches a Greek sigma", () => {
  const costas: AddressBookEntry = {
    address: "quay@harbour.example",
    name: "ΚΩΣΤΑΣ",
    count: 3,
    lastAt: 0,
    evidence: "they_wrote",
  };
  const book = [costas];

  it("a partial Greek name in either sigma form lists and resolves the person", () => {
    for (const query of ["ΚΩΣ", "ΚΩΣΤ"]) {
      expect(peopleFor(query, book).map((p) => p.name)).toEqual(["ΚΩΣΤΑΣ"]);
      expect(onePersonMeant(query, book)).toBe(costas);
    }
  });

  const nikos: AddressBookEntry = {
    address: "olive@hill.example",
    name: "Νίκος",
    count: 2,
    lastAt: 0,
    evidence: "they_wrote",
  };
  const nikosFinal: AddressBookEntry = {
    address: "cedar@valley.example",
    name: "Νίκοσ",
    count: 1,
    lastAt: 0,
    evidence: "they_wrote",
  };
  const twoBook = [nikos, nikosFinal];

  it("a name ending in the final sigma is a namesake of the plain-sigma one", () => {
    expect(sharesName(nikos, twoBook)).toBe(true);
    expect(sharesName(nikosFinal, twoBook)).toBe(true);
    const listed = peopleFor("Νίκος", twoBook).map((p) => p.name);
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining(["Νίκος", "Νίκοσ"]));
    expect(onePersonMeant("Νίκος", twoBook)).toBeNull();
    expect(onePersonMeant(nikos.address, twoBook)).toBe(nikos);
  });
});
