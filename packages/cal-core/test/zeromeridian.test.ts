/** A clock whose UTC clock ends in an explicit zero offset is an instant, not a rejected time. */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { oneEvent } from "./support.js";

const startOf = (suffix: string) => {
  const calendar = readCalendar(oneEvent([`DTSTART:20270115T093000${suffix}`]), DEFAULT_LIMITS);
  expect(calendar.ok).toBe(true);
  if (!calendar.ok) throw new Error(calendar.reason);
  return calendar.calendar.events[0]!.start!;
};

describe("an explicit zero UTC offset on a date-time", () => {
  it("reads +0000 as the same instant the trailing Z gives", () => {
    expect(startOf("+0000")).toEqual({ kind: "instant", epochMs: Date.UTC(2027, 0, 15, 9, 30) });
  });

  it("reads +00:00 as the same instant the trailing Z gives", () => {
    expect(startOf("+00:00")).toEqual({ kind: "instant", epochMs: Date.UTC(2027, 0, 15, 9, 30) });
  });

  it("keeps the same clock without any suffix floating", () => {
    expect(startOf("")).toMatchObject({
      kind: "floating",
      wall: { year: 2027, month: 1, day: 15, hour: 9, minute: 30 },
    });
  });
});
