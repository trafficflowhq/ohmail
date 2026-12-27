import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/**
 * Two letters typed inside a name must not pick anyone, whichever encoding the accent arrives in: the three-letter
 * threshold counts the folded query, so e plus combining acute plus l is still two letters.
 */
const entry: AddressBookEntry = {
  address: "quill@fen.example",
  name: "Amélie",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const book = [entry];

describe("typed inside a name", () => {
  it("two accented letters, in either encoding, match nobody yet", () => {
    expect(peopleFor("él", book)).toEqual([]);
    expect(peopleFor("e\u0301l", book)).toEqual([]);
    expect(onePersonMeant("él", book)).toBeNull();
    expect(onePersonMeant("e\u0301l", book)).toBeNull();
  });

  it("three folded letters match the one who holds them inside", () => {
    expect(peopleFor("e\u0301li", book)).toEqual([entry]);
    expect(onePersonMeant("e\u0301li", book)).toBe(entry);
  });
});
