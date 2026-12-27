/**
 * A file-defined fixed zone over a long list of period times: the platform is asked once for that
 * zone, not once per time, and events naming no such zone come back exactly as they came.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { instant, wall, type ZonedTime } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";
import type { ZoneSource } from "../src/time/types.js";

const platform = intlZones();

/** The platform with the file's zone looked up at the epoch counted; every other call passes through. */
function countingPlatform() {
  const calls = { count: 0 };
  const source: ZoneSource = {
    offsetAt: (tzid, at, left) => {
      if (tzid === "Office/Local" && at === 0) calls.count += 1;
      return platform.offsetAt(tzid, at, left);
    },
  };
  return { source, calls };
}

const timezone = [
  "BEGIN:VTIMEZONE",
  "TZID:Office/Local",
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "END:VTIMEZONE",
];

function read(eventLines: readonly string[]) {
  const result = readCalendar(oneEvent(eventLines, timezone), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

describe("a long file-defined shift schedule", () => {
  it("asks the platform once for the file's zone, no matter how many times carry it", () => {
    const calendar = read([
      "DTSTART;TZID=Office/Local:20220101T090000",
      "RDATE;VALUE=PERIOD;TZID=Office/Local:20220102T090000/20220102T170000,20220103T090000/20220103T170000",
    ]);
    const { source, calls } = countingPlatform();
    const [event] = inKnownZones(calendar.events, calendar.timezones, source);
    expect(calls.count).toBe(1);
    expect(event!.added.map((a) => (a.start as ZonedTime).wall)).toEqual([
      wall(2022, 1, 2, 9),
      wall(2022, 1, 3, 9),
    ]);
    expect(instantOf(event!.added[1].end!, source)).toEqual(instant(Date.UTC(2022, 0, 3, 16)));
  });

  it("hands back a calendar that names no file zone as the very same array", () => {
    const result = readCalendar(oneEvent(["DTSTART:20220101T090000Z"]), DEFAULT_LIMITS);
    if (!result.ok) throw new Error(`not read: ${result.reason}`);
    const { source, calls } = countingPlatform();
    expect(inKnownZones(result.calendar.events, result.calendar.timezones, source)).toBe(
      result.calendar.events,
    );
    expect(calls.count).toBe(0);
  });
});
