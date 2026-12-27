/**
 * A VTIMEZONE that spells a clock change in UTC: the reading is a wall clock in the UTC zone, and
 * the file's own offset turns it into the wall clock of the zone the file defines, so the engine
 * subtracts the offset exactly once.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { fileZones, intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();
/** 00:30 UTC on the 29th of March 2026 — the 01:30 local meeting under the winter offset. */
const meeting = Date.UTC(2026, 2, 29, 0, 30);

function read(timezone: readonly string[]) {
  const result = readCalendar(
    oneEvent(["DTSTART;TZID=Office/Local:20260329T013000"], timezone),
    DEFAULT_LIMITS,
  );
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

function meetingInstant(calendar: ReturnType<typeof read>): number {
  const start = inKnownZones(calendar.events, calendar.timezones, platform)[0]?.start;
  if (start === null) throw new Error("the event has no start");
  return instantOf(start, platform)?.epochMs ?? NaN;
}

const utcRdate = [
  "BEGIN:VTIMEZONE",
  "TZID:Office/Local",
  "BEGIN:STANDARD",
  "DTSTART:20251026T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:20250330T020000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "RDATE:20260329T010000Z",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];

const utcStart = [
  "BEGIN:VTIMEZONE",
  "TZID:Office/Local",
  "BEGIN:STANDARD",
  "DTSTART:20251026T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:20260329T010000Z",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];

const localRdate = utcRdate.map((l) => (l === "RDATE:20260329T010000Z" ? "RDATE:20260329T020000" : l));

describe("a clock change written in UTC", () => {
  it("keeps the hour of an RDATE spelled with Z", () => {
    const calendar = read(utcRdate);
    expect(fileZones(calendar.timezones).offsetAt("Office/Local", meeting)).toBe(3600000);
    expect(meetingInstant(calendar)).toBe(meeting);
  });

  it("keeps the hour of a DAYLIGHT start spelled with Z", () => {
    const calendar = read(utcStart);
    expect(fileZones(calendar.timezones).offsetAt("Office/Local", meeting)).toBe(3600000);
    expect(meetingInstant(calendar)).toBe(meeting);
  });

  it("agrees with the same change written in local time", () => {
    const control = read(localRdate);
    expect(fileZones(control.timezones).offsetAt("Office/Local", meeting)).toBe(3600000);
    expect(meetingInstant(control)).toBe(meeting);
  });
});
