import { describe, expect, it } from "vitest";
import { whole } from "../../src/reader/head-names.js";

describe("whole on a quoted copy of the address", () => {
  const address = ["oak", "example.invalid"].join("@");

  it("prints the address alone when the name is the address inside quotes", () => {
    expect(whole({ name: `“${address}”`, address })).toBe(address);
  });

  it("prints the address alone when the name is the address inside empty wrapped quotes", () => {
    expect(whole({ name: "„“", address })).toBe(address);
  });

  it("still prints name and address for a genuine name", () => {
    expect(whole({ name: "O’Neil", address })).toBe(`O’Neil ${address}`);
  });
});
