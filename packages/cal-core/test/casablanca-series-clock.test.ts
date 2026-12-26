/**
 * A weekly 09:00 series in a file zone that changes clocks as Africa/Casablanca's does: the
 * platform's Africa/Casablanca keeps that clock over the series' days, so the series is told there.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { instant, wall, zoned, type ZoneSource } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

/** Casablanca's changes about 2026, here by hand: releases of the platform's own table differ in Morocco's days. */
const CHANGES = [
  [Date.UTC(2025, 1, 23, 2), 0],
  [Date.UTC(2025, 3, 6, 2), 1],
  [Date.UTC(2026, 1, 15, 2), 0],
  [Date.UTC(2026, 2, 22, 2), 1],
  [Date.UTC(2027, 1, 7, 2), 0],
  [Date.UTC(2027, 2, 14, 2), 1],
  [Date.UTC(2028, 0, 23, 2), 0],
  [Date.UTC(2028, 2, 5, 2), 1],
] as const;
const others = intlZones();
const platform: ZoneSource = {
  offsetAt: (tzid, at, left) =>
    tzid === "Africa/Casablanca"
      ? (CHANGES.findLast(([from]) => from <= at)?.[1] ?? 1) * 3_600_000
      : others.offsetAt(tzid, at, left),
};

function read(start: string): ReturnType<typeof readCalendar> {
  return readCalendar(
    oneEvent(
      [`DTSTART;TZID=Office/Local:${start}`, "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=12"],
      [
        "BEGIN:VTIMEZONE",
        "TZID:Office/Local",
        "BEGIN:STANDARD",
        "DTSTART:20260215T030000",
        "RDATE:20270207T030000,20280123T030000",
        "TZOFFSETFROM:+0100",
        "TZOFFSETTO:+0000",
        "END:STANDARD",
        "BEGIN:DAYLIGHT",
        "DTSTART:20260322T020000",
        "RDATE:20270314T020000,20280305T020000",
        "TZOFFSETFROM:+0000",
        "TZOFFSETTO:+0100",
        "END:DAYLIGHT",
        "END:VTIMEZONE",
      ],
    ),
    DEFAULT_LIMITS,
  );
}

function calendarOf(start: string) {
  const result = read(start);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

describe("a weekly series in a file zone that changes clocks like Casablanca's", () => {
  it("is told by Africa/Casablanca from mid February and reads as the moment it is", () => {
    const calendar = calendarOf("20260216T090000");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(event!.start).toEqual(zoned(wall(2026, 2, 16, 9), "Africa/Casablanca"));
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 1, 16, 9)));
    expect(event!.component).toBe(calendar.events[0]!.component);
  });

  it("keeps the moment after the change and reads as eight o'clock UTC", () => {
    const calendar = calendarOf("20260323T090000");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(event!.start).toEqual(zoned(wall(2026, 3, 23, 9), "Africa/Casablanca"));
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 2, 23, 8)));
    expect(event!.component).toBe(calendar.events[0]!.component);
  });
});
