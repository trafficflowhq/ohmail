/**
 * A file's zone keeps its summer hours even when the file carries an empty line of the same name
 * before the real TZID or RRULE line.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { zoned } from "../src/time/types.js";
import { fileZones } from "../src/time/zones.js";

/** One calendar with a file-defined clock and a morning meeting in July; flags put in empty lines. */
const source = (blankTzid: boolean, blankRule: boolean): string => {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VTIMEZONE",
    ...(blankTzid ? ["TZID:"] : []),
    "TZID:OfficeClock",
    "BEGIN:STANDARD",
    "DTSTART:20241027T030000",
    "TZOFFSETFROM:+0200",
    "TZOFFSETTO:+0100",
    "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
    "END:STANDARD",
    "BEGIN:DAYLIGHT",
    "DTSTART:20240331T020000",
    "TZOFFSETFROM:+0100",
    "TZOFFSETTO:+0200",
    ...(blankRule ? ["RRULE:"] : []),
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
    "END:DAYLIGHT",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:m",
    "DTSTART;TZID=OfficeClock:20260701T100000",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.join("\r\n") + "\r\n";
};

/** The meeting's instant by the file's own zone definition, or null when none can be told. */
const meetingInstant = (src: string): number | null => {
  const result = readCalendar(src, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  const [event] = result.calendar.events;
  const start = event!.start as ReturnType<typeof zoned>;
  return instantOf(start, fileZones(result.calendar.timezones))?.epochMs ?? null;
};

const cases: [string, boolean, boolean][] = [
  ["an empty TZID line before the zone id", true, false],
  ["an empty RRULE line before the daylight rule", false, true],
  ["a clean file", false, false],
];

describe("a blank line before a zone's name or rule", () => {
  it.each(cases)("%s", (_name, blankTzid, blankRule) => {
    // Ten in the morning on a July day under the file's clock: summer time is on, eight in the morning UTC.
    expect(meetingInstant(source(blankTzid, blankRule))).toBe(Date.UTC(2026, 6, 1, 8));
  });
});
