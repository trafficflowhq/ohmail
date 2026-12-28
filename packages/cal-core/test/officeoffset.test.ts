/**
 * A fixed-offset meeting whose zone block gives only a start date: one block with the same offset on
 * both sides recovers midnight of that day as the onset and the meeting lands on its moment. A block
 * whose offsets differ is not guessed at, and a complete clock reading keeps working as before.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { intlZones } from "../src/time/zones.js";
import { instantOf } from "../src/time/arith.js";

const MEETING_MS = Date.UTC(2026, 11, 28, 4, 30);

function calendarWith(offsetFrom: string, offsetTo: string, onset: string) {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VTIMEZONE",
    "TZID:Office",
    "BEGIN:STANDARD",
    `DTSTART:${onset}`,
    `TZOFFSETFROM:${offsetFrom}`,
    `TZOFFSETTO:${offsetTo}`,
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:demo",
    "DTSTART;TZID=Office:20261228T100000",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const read = readCalendar(text, DEFAULT_LIMITS);
  if (!read.ok) throw new Error("the fixture text was not read");
  return read.calendar;
}

const meetingInstant = (calendar: ReturnType<typeof calendarWith>) =>
  instantOf(calendar.events[0]!.start!, zonesOf(calendar, intlZones()));

describe("a fixed-zone meeting whose block gives only a date", () => {
  it("one block with equal offsets recovers midnight and the meeting lands on its moment", () => {
    const calendar = calendarWith("+0530", "+0530", "20200101");
    expect(meetingInstant(calendar)).toEqual({ kind: "instant", epochMs: MEETING_MS });
  });

  it("offsets that differ are not guessed at: the date alone stays without observances", () => {
    const calendar = calendarWith("+0430", "+0530", "20200101");
    expect(calendar.timezones[0]!.observances.length).toBe(0);
    expect(meetingInstant(calendar)).toBeNull();
  });

  it("a complete clock reading with equal offsets keeps the same moment", () => {
    const calendar = calendarWith("+0530", "+0530", "20200101T000000");
    expect(calendar.timezones[0]!.observances.length).toBe(1);
    expect(meetingInstant(calendar)).toEqual({ kind: "instant", epochMs: MEETING_MS });
  });
});
