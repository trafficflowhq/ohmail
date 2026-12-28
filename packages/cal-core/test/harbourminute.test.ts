/**
 * Some servers spell a zone offset with a single hour digit and colons (`+5:30`, `-3:30`). Such a
 * block still gives its one observance and the 10:00 meeting lands on its moment.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { intlZones } from "../src/time/zones.js";
import { instantOf } from "../src/time/arith.js";

function calendarWith(offset: string) {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VTIMEZONE",
    "TZID:Harbour",
    "BEGIN:STANDARD",
    "DTSTART:20200101T000000",
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:demo",
    "DTSTART;TZID=Harbour:20261228T100000",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const read = readCalendar(text, DEFAULT_LIMITS);
  if (!read.ok) throw new Error("the fixture text was not read");
  return read.calendar;
}

const meetingInstant = (calendar: ReturnType<typeof calendarWith>) =>
  instantOf(calendar.events[0]!.start!, zonesOf(calendar, intlZones()));

describe("a zone offset whose hour has no leading zero", () => {
  it("a plus half-hour offset gives one observance and the meeting lands on its moment", () => {
    const calendar = calendarWith("+5:30");
    expect(calendar.timezones[0]!.observances.length).toBe(1);
    expect(meetingInstant(calendar)).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 4, 30) });
  });

  it("a minus half-hour offset gives one observance and the meeting lands on its moment", () => {
    const calendar = calendarWith("-3:30");
    expect(calendar.timezones[0]!.observances.length).toBe(1);
    expect(meetingInstant(calendar)).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 13, 30) });
  });

  it("the padded spelling keeps working", () => {
    const calendar = calendarWith("+05:30");
    expect(calendar.timezones[0]!.observances.length).toBe(1);
    expect(meetingInstant(calendar)).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 11, 28, 4, 30) });
  });
});
