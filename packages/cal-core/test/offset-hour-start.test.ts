/** A date-time whose signed offset gives only the hour still reads as an instant. */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { oneEvent } from "./support.js";

const startOf = (value: string) => {
  const calendar = readCalendar(oneEvent([`DTSTART:${value}`]), DEFAULT_LIMITS);
  expect(calendar.ok).toBe(true);
  if (!calendar.ok) throw new Error(calendar.reason);
  return calendar.calendar.events[0]!.start!;
};

describe("a signed offset of an hour only on a date-time", () => {
  it("reads +02 as the instant two hours ahead of it", () => {
    expect(startOf("20270103T003000+02")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2027, 0, 2, 22, 30),
    });
  });

  it("reads -05 as the instant five hours behind it", () => {
    expect(startOf("20270103T223000-05")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2027, 0, 4, 3, 30),
    });
  });

  it("still reads +02:30 with its half hours", () => {
    expect(startOf("20270103T003000+02:30")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2027, 0, 2, 22, 0),
    });
  });
});
