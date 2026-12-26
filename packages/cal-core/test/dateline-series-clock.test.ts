/**
 * A weekly series in a file-defined fixed −12:00 zone: the platform has a zone at that offset
 * (Etc/GMT+12, the Dateline zone), so the series is told in it rather than left on the file's name.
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

function read(offset: string): ReturnType<typeof readCalendar> {
  return readCalendar(
    oneEvent(
      [`DTSTART;TZID=Office/Local:20261222T170000`, "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=3"],
      [
        "BEGIN:VTIMEZONE",
        "TZID:Office/Local",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        `TZOFFSETFROM:${offset}`,
        `TZOFFSETTO:${offset}`,
        "END:STANDARD",
        "END:VTIMEZONE",
      ],
    ),
    DEFAULT_LIMITS,
  );
}

function calendarOf(offset: string) {
  const result = read(offset);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

describe("a weekly series in a file-defined fixed zone", () => {
  it("is told by Etc/GMT+12 at minus twelve hours and reads as the moment it is", () => {
    const calendar = calendarOf("-1200");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(event!.start).toEqual(zoned(wall(2026, 12, 22, 17), "Etc/GMT+12"));
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 11, 23, 5)));
    expect(event!.component).toBe(calendar.events[0]!.component);
  });

  it("stays on Asia/Kathmandu when the file defines plus five forty-five", () => {
    const calendar = calendarOf("+0545");
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect((event!.start as { tzid: string }).tzid).toBe("Asia/Kathmandu");
  });
});
