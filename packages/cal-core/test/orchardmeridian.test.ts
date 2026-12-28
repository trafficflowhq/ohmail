/**
 * A weekly 17:00 meeting in a +0530 zone whose file definition quotes the zone name: the event
 * names the zone unquoted, so the definition must also answer to its interior name.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { instant } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();

function definition(tzid: string, offset: string): string[] {
  return [
    "BEGIN:VTIMEZONE",
    `TZID:${tzid}`,
    "BEGIN:STANDARD",
    "DTSTART:20250101T000000",
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
}

function calendarOf(definitions: readonly (readonly [string, string])[]) {
  const result = readCalendar(
    oneEvent(
      [`DTSTART;TZID="Office/Local":20261222T170000`, "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=3"],
      definitions.flatMap(([tzid, offset]) => definition(tzid, offset)),
    ),
    DEFAULT_LIMITS,
  );
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

describe("a weekly series where the file definition quotes its zone name", () => {
  it("resolves the unquoted event name to the moment the quoted definition names", () => {
    const calendar = calendarOf([['"Office/Local"', "+0530"]]);
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 11, 22, 11, 30)));
  });

  it("stays on the literal definition when the file also carries it unquoted", () => {
    const calendar = calendarOf([
      ['"Office/Local"', "+0530"],
      ["Office/Local", "+0100"],
    ]);
    const [event] = inKnownZones(calendar.events, calendar.timezones, platform);
    expect(instantOf(event!.start!, platform)).toEqual(instant(Date.UTC(2026, 11, 22, 16)));
  });
});
