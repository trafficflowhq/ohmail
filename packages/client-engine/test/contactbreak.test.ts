import { describe, expect, it } from "vitest";
import { matchAddresses, type AddressBookEntry } from "../src/address-book.js";
import { withoutNameBreaks } from "@trafficflow/core/sender-name";

/**
 * A stored name may hide an invisible break control — a discretionary hyphen,
 * a zero width space — that reads as nothing on screen. The picker must find
 * the person the typed word names, and a typed word that hides the same
 * character must reach a plainly spelled name.
 */

// "Leonie Weber" with a discretionary hyphen behind the first part and a
// zero width space behind the second.
const brokenBook: AddressBookEntry[] = [
  { address: "lw@example.invalid", name: "Le\u00adonie We\u200bber", count: 1, lastAt: 1, evidence: "we_wrote" },
];
const plainBook: AddressBookEntry[] = [
  { address: "lw@example.invalid", name: "Leonie Weber", count: 1, lastAt: 1, evidence: "we_wrote" },
];

describe("lookups across invisible break controls", () => {
  it("a surname hidden behind a zero width space arrives in ordinary lookup", () => {
    expect(matchAddresses(brokenBook, "Weber").map((e) => e.address)).toEqual(["lw@example.invalid"]);
  });

  it("a given name and its initials reach the split name in phrase mode", () => {
    expect(matchAddresses(brokenBook, "Leonie", 6, true).map((e) => e.address)).toEqual(["lw@example.invalid"]);
    expect(matchAddresses(brokenBook, "Leonie W", 6, true).map((e) => e.address)).toEqual(["lw@example.invalid"]);
  });

  it("a typed hidden break reaches the plain name, a lone control still offers nobody", () => {
    expect(matchAddresses(plainBook, "Le\u2060onie").map((e) => e.address)).toEqual(["lw@example.invalid"]);
    expect(matchAddresses(plainBook, "\u200b")).toEqual([]);
  });

  it("the helper strips the four break controls and nothing else", () => {
    expect(withoutNameBreaks("Le\u00adonie We\u200bber\u2060")).toBe("Leonie Weber");
  });
});