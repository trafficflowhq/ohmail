import { describe, expect, it } from "vitest";
import { matchAddresses, type AddressBookEntry } from "../src/address-book.js";

/**
 * A Greek keyboard can type the same letter as a plain one or as a capital
 * with a tonos; the folded name comparison must see through both. A query
 * with a space only reads in phrase mode.
 */

const greekBook: AddressBookEntry[] = [
  { address: "kostas@example.invalid", name: "Κώστας", count: 1, lastAt: 0, evidence: "we_wrote" },
  { address: "nikos@example.invalid", name: "Νίκος", count: 1, lastAt: 0, evidence: "we_wrote" },
];
const juliaBook: AddressBookEntry[] = [
  { address: "julia@example.invalid", name: "Julia van der Meer", count: 1, lastAt: 0, evidence: "we_wrote" },
];

describe("Greek lookups while typing the first few letters", () => {
  it("a capital-with-tonos query reaches the name in ordinary lookup", () => {
    expect(matchAddresses(greekBook, "ΚΏΣ").map((e) => e.address)).toEqual(["kostas@example.invalid"]);
  });

  it("a final-sigma query reaches the other name and no one else", () => {
    expect(matchAddresses(greekBook, "νίκοσ").map((e) => e.address)).toEqual(["nikos@example.invalid"]);
  });

  it("a multiword query stays absent in ordinary lookup", () => {
    expect(matchAddresses(juliaBook, "van d")).toEqual([]);
  });

  it("and arrives with phrase mode", () => {
    expect(matchAddresses(juliaBook, "van d", 6, true).map((e) => e.address)).toEqual(["julia@example.invalid"]);
  });
});