import { describe, expect, it } from "vitest";
import type { AddressBookEntry } from "../src/address-book.js";
import { matchAddresses } from "../src/address-book.js";

function entry(name: string, address: string): AddressBookEntry {
  return { address, name, count: 1, lastAt: 0, evidence: "they_wrote" };
}

/** Query spellings against the name as stored — one guest, three keyboards. */
const probes: ReadonlyArray<readonly [string, string]> = [
  ["weiss", "Eva Weiß"],
  ["weiß", "Eva Weiss"],
  ["Eva weis", "Eva WEIẞ"],
];

describe("guest surname spelled ss when the keyboard types it", () => {
  for (const [query, name] of probes) {
    it(`reaches ${JSON.stringify(name)} typed as ${JSON.stringify(query)} in the picker`, () => {
      const book = [entry(name, "guest@unrelated.invalid")];
      expect(matchAddresses(book, query, 6, true)).toEqual(book);
    });
  }

  it("reaches the same name in the default mode", () => {
    const book = [entry("Eva Weiß", "guest@unrelated.invalid")];
    expect(matchAddresses(book, "weiss", 6)).toEqual(book);
  });

  it("keeps the address check on the raw query, not the fold", () => {
    const book = [entry("", "weiss@example.invalid")];
    expect(matchAddresses(book, "weiß", 6)).toEqual([]);
  });

  it("still matches a plain surname prefix", () => {
    const book = [entry("Lena Eich", "guest@unrelated.invalid")];
    expect(matchAddresses(book, "eich", 6, true)).toEqual(book);
  });
});