import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/** A complete address on enter must take that exact person, over a busier longer address or a name that starts with it. */
const ada: AddressBookEntry = {
  name: "Ada",
  address: "ada@unit.test",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const longer: AddressBookEntry = {
  name: "Ben",
  address: "ada@unit.test.uk",
  count: 70,
  lastAt: 0,
  evidence: "they_wrote",
};
const desk: AddressBookEntry = {
  name: "ada@unit.test Desk",
  address: "c@unit.test",
  count: 70,
  lastAt: 0,
  evidence: "they_wrote",
};

describe("the exact person a completed address means", () => {
  it("a whole address beats the busier longer address", () => {
    const book = [longer, ada];
    expect(peopleFor("ADA@UNIT.TEST", book)).toEqual([ada, longer]);
    expect(onePersonMeant("ADA@UNIT.TEST", book)).toBe(ada);
  });

  it("a whole address beats a name that starts with it", () => {
    const book = [desk, ada];
    expect(peopleFor("ADA@UNIT.TEST", book)).toEqual([ada, desk]);
    expect(onePersonMeant("ADA@UNIT.TEST", book)).toBe(ada);
  });

  it("a partial address keeps its ranking and names no single person", () => {
    const book = [longer, ada];
    expect(peopleFor("ada@unit", book)).toEqual([longer, ada]);
    expect(onePersonMeant("ada@unit", book)).toBeNull();
  });
});
