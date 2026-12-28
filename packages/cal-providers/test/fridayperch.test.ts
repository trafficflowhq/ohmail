/**
 * Microsoft's index words for the place of a monthly rule keep reading whatever the server
 * capitalizes them: "Last" and "Second" must give the same rules as the plain lower case words.
 */
import { parseRRule } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { ruleOfRecurrence } from "../src/microsoft/convert.js";

const monthly = (index: unknown) =>
  ruleOfRecurrence({
    pattern: { type: "relativeMonthly", daysOfWeek: ["Friday"], index },
    range: { type: "noEnd" },
  });

const lastFriday = parseRRule("FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1");
const secondFriday = parseRRule("FREQ=MONTHLY;BYDAY=FR;BYSETPOS=2");

describe("the index words of a monthly rule whatever their capital", () => {
  it("reads a capital Last as the last instance", () => {
    expect(monthly("Last")).toEqual(lastFriday);
  });

  it("reads a capital Second as the second instance", () => {
    expect(monthly("Second")).toEqual(secondFriday);
  });

  it("keeps the plain lower case word equal to the same rule", () => {
    const plain = monthly("last");
    expect(plain).toEqual(lastFriday);
  });
});
