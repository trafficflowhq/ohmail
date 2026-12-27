/**
 * Microsoft's weekday words are compared however the server capitalizes them: a weekly Monday rule
 * must survive both "Monday" and "monday" for the day and both "Sunday" and "sunday" for the week
 * start, and keep reading as the same rule as the plain lower case pair.
 */
import { parseRRule } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { ruleOfRecurrence } from "../src/microsoft/convert.js";

const weekly = (day: unknown, first: unknown) =>
  ruleOfRecurrence({
    pattern: { type: "weekly", daysOfWeek: [day], firstDayOfWeek: first },
    range: { type: "noEnd" },
  });

const expected = parseRRule("FREQ=WEEKLY;BYDAY=MO;WKST=SU");

describe("the weekdays of a weekly rule whatever their capital", () => {
  it("reads a capital day with a lower case week start", () => {
    expect(weekly("Monday", "sunday")).toEqual(expected);
  });

  it("reads a lower case day with a capital week start", () => {
    expect(weekly("monday", "Sunday")).toEqual(expected);
  });

  it("keeps the plain lower case pair equal to the same rule", () => {
    const plain = weekly("monday", "sunday");
    expect(plain).not.toBeNull();
    expect(plain).toEqual(expected);
  });
});
