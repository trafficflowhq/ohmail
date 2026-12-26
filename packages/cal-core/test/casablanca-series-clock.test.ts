/**
 * A weekly 09:00 series in a file zone that changes clocks as Africa/Casablanca's does: the
 * platform's Africa/Casablanca keeps that clock over the series' days, so the series is told there.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { instant, wall, zoned } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();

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
