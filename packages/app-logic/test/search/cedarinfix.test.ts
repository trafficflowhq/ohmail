import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/**
 * A single name of two letters inside must not pick anyone, while prefixes and the longer fragment still do: the
 * three-letter threshold counts the folded query, so 𠮷 (two UTF-16 units) inside 山本 is still below three letters.
 */
const entry: AddressBookEntry = {
  address: "y@example.invalid",
  name: "山本𠮷郎",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
};
const book = [entry];

describe("two-letter fragment inside a name", () => {
  it("matches nobody yet", () => {
    expect(peopleFor("𠮷郎", book)).toEqual([]);
    expect(onePersonMeant("𠮷郎", book)).toBeNull();
  });

  it("the longer fragment and short prefixes still match", () => {
    expect(peopleFor("本𠮷郎", book)).toEqual([entry]);
    expect(onePersonMeant("本𠮷郎", book)).toBe(entry);
    expect(peopleFor("山本", book)).toEqual([entry]);
    expect(onePersonMeant("山本", book)).toBe(entry);
  });
});
