import { describe, expect, it } from "vitest";
import { matchAddresses, type AddressBookEntry } from "@ohmail/client-engine";

/**
 * A keyboard can type the same umlaut two ways: one ü, or u plus a combining
 * diaeresis. Prefix matching on a name must see through both spellings.
 */

const splitBook: AddressBookEntry[] = [
  { address: "lea@example.invalid", name: "Lea Mu\u0308ller", count: 4, lastAt: 0, evidence: "we_wrote" },
];
const composedBook: AddressBookEntry[] = [
  { address: "lea@example.invalid", name: "Lea M\u00fcller", count: 4, lastAt: 0, evidence: "we_wrote" },
];

describe("a surname whose umlaut arrives as a combining mark", () => {
  it("a composed MÜLL query reaches the name spelled with a split umlaut", () => {
    expect(matchAddresses(splitBook, "M\u00dcLL").map((e) => e.address)).toEqual(["lea@example.invalid"]);
  });

  it("a split umlaut query reaches the composed name", () => {
    expect(matchAddresses(composedBook, "Mu\u0308ll").map((e) => e.address)).toEqual(["lea@example.invalid"]);
  });

  it("a plain prefix keeps working against the split spelling", () => {
    expect(matchAddresses(splitBook, "Mu").map((e) => e.address)).toEqual(["lea@example.invalid"]);
  });

  it("Mull without an umlaut still misses the composed name", () => {
    expect(matchAddresses(composedBook, "Mull")).toEqual([]);
  });
});