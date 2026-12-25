import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/**
 * A quoted local part may legally hold an @ itself, so the domain is what follows the LAST @ —
 * the same reading the display side takes. The short domain behind it still finds the person.
 */
const cedar: AddressBookEntry = {
  address: '"a@b"@xy.example',
  name: "Cedar",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const birch: AddressBookEntry = {
  address: "l@xy.example",
  name: "Birch",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};

describe("a short domain after a quoted mailbox name", () => {
  it("finds the person by the short domain, whatever the case of the query", () => {
    expect(peopleFor("xy", [cedar])).toEqual([cedar]);
    expect(peopleFor("XY", [cedar])).toEqual([cedar]);
    expect(onePersonMeant("xy", [cedar])).toBe(cedar);
    expect(onePersonMeant("XY", [cedar])).toBe(cedar);
  });

  it("does not rank two letters of the quoted part as a domain prefix", () => {
    expect(peopleFor('b"', [cedar])).toEqual([]);
  });

  it("both persons come up for the shared domain, and no one person is meant", () => {
    const book = [cedar, birch];
    const hits = peopleFor("xy", book);
    expect(hits).toHaveLength(2);
    expect(hits).toContain(cedar);
    expect(hits).toContain(birch);
    expect(onePersonMeant("xy", book)).toBeNull();
  });

  it("the whole quoted address still selects only her", () => {
    const book = [cedar, birch];
    expect(peopleFor('"a@b"@xy.example', book)).toEqual([cedar]);
    expect(onePersonMeant('"a@b"@xy.example', book)).toBe(cedar);
  });
});
