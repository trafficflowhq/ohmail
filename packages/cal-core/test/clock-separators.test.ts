/** An exported calendar may write the date or clock of DTSTART with its ISO separators; the start still reads. */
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

describe("a start written with ISO date and clock separators", () => {
  it("reads a dashed date-time with a signed offset as an instant", () => {
    expect(startOf("2026-12-28T14:30:00+01:00")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2026, 11, 28, 13, 30),
    });
  });

  it("reads a dashed date alone as a date", () => {
    expect(startOf("2026-12-28")).toEqual({ kind: "date", year: 2026, month: 12, day: 28 });
  });

  it("reads a dashed clock with no offset as a floating wall", () => {
    expect(startOf("2026-12-28T14:30")).toEqual({
      kind: "floating",
      wall: { year: 2026, month: 12, day: 28, hour: 14, minute: 30, second: 0 },
    });
  });

  it("still reads an already compact instant unchanged", () => {
    expect(startOf("20261228T143000Z")).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2026, 11, 28, 14, 30),
    });
  });
});
