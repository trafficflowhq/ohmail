import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/**
 * The book holds the punycode spelling of an address while its name shows the readable one.
 * A query for the readable address must pick that person, not an earlier entry whose name
 * only happens to contain the text.
 */
const namedWithText: AddressBookEntry = {
  address: "help@example.org",
  name: "info@bücher.de Support",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const punycode: AddressBookEntry = {
  address: "info@xn--bcher-kva.de",
  name: "Sales info@bücher.de",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const book = [namedWithText, punycode];

describe("the readable spelling of an address held as punycode", () => {
  it("the full address picks the punycode entry ahead of a name match", () => {
    expect(onePersonMeant("info@bücher.de", book)).toBe(punycode);
    expect(peopleFor("info@bücher.de", book)).toEqual([punycode, namedWithText]);
  });

  it("a shorter spelling still picks the earlier name match", () => {
    expect(onePersonMeant("info@bü", book)).toBe(namedWithText);
    expect(peopleFor("info@bü", book)).toEqual([namedWithText, punycode]);
  });

  it("two domains that differ in the last letter alone stay two people", () => {
    const other: AddressBookEntry = { ...punycode, address: "a@xn--pxavbm.example", name: "a@οδος.example" };
    const meant: AddressBookEntry = { ...punycode, address: "a@xn--pxavbq.example", name: "B" };
    expect(onePersonMeant("a@οδοσ.example", [other, meant])).toBe(meant);
  });
});
