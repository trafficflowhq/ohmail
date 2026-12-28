/**
 * A fixed-offset meeting whose block also carries an RDATE line with no value at all: the empty
 * line must not be counted as a real date, so the midnight onset still works. An RDATE line with a
 * value stays a real date and keeps the block from guessing.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { intlZones } from "../src/time/zones.js";
import { instantOf } from "../src/time/arith.js";

const MEETING_MS = Date.UTC(2026, 11, 28, 4, 30);

function calendarWith(extraLine: string | null) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VTIMEZONE",
    "TZID:Office",
    "BEGIN:STANDARD",
    "DTSTART:20200101",
    "TZOFFSETFROM:+0530",
    "TZOFFSETTO:+0530",
  ];
  if (extraLine !== null) lines.push(extraLine);
  lines.push(
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:demo",
    "DTSTART;TZID=Office:20261228T100000",
    "END:VEVENT",
    "END:VCALENDAR",
  );
  const read = readCalendar(lines.join("\r\n"), DEFAULT_LIMITS);
  if (!read.ok) throw new Error("the fixture text was not read");
  return read.calendar;
}

const meetingInstant = (calendar: ReturnType<typeof calendarWith>) =>
  instantOf(calendar.events[0]!.start!, zonesOf(calendar, intlZones()));

describe("an empty extra RDATE line in a fixed block", () => {
  it.each(["RDATE:", "RDATE:   "])(
    "the empty line %j does not lose the zone and the meeting lands on its moment",
    (line) => {
      const calendar = calendarWith(line);
      expect(calendar.timezones[0]!.observances.length).toBe(1);
      expect(meetingInstant(calendar)).toEqual({ kind: "instant", epochMs: MEETING_MS });
    },
  );

  it("a real RDATE value keeps the block without a guessed onset", () => {
    const calendar = calendarWith("RDATE:20210101T000000");
    expect(calendar.timezones[0]!.observances.length).toBe(0);
    expect(meetingInstant(calendar)).toBeNull();
  });
});
