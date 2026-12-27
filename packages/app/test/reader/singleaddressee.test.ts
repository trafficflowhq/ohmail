import { describe, expect, it } from "vitest";
import { whole } from "../../src/reader/head-names.js";

describe("whole on one person whose name repeats the address", () => {
  const address = ["team", "example.invalid"].join("@");

  it("prints the address alone when the name is exactly the address", () => {
    expect(whole({ name: address, address })).toBe(address);
  });

  it("prints the address alone when the name is the address padded with spaces", () => {
    expect(whole({ name: `  ${address}  `, address })).toBe(address);
  });

  it("still prints name and address for a distinct name", () => {
    expect(whole({ name: "  Team  ", address })).toBe(`Team ${address}`);
  });
});
