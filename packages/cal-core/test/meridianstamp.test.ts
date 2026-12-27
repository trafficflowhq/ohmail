/** A date-time with a signed numeric UTC offset keeps its start as an instant. */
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

describe("a signed numeric UTC offset on a date-time", () => {
  it("reads +0530 as the instant five and a half hours ahead of it", () => {
    expect(startOf("20270101T003000+0530")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2026, 11, 31, 19),
    });
  });

  it("reads -04:00 as the instant four hours behind it, colon and all", () => {
    expect(startOf("20270101T003000-04:00")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2027, 0, 1, 4, 30),
    });
  });

  it("keeps the same clock without any suffix floating", () => {
    expect(startOf("20270101T003000")).toMatchObject({
      kind: "floating",
      wall: { year: 2027, month: 1, day: 1, hour: 0, minute: 30 },
    });
  });
});
