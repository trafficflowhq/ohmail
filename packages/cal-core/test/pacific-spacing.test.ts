/**
 * A folded line can leave extra whitespace inside a Windows zone name: two spaces or a tab between
 * the words. Such a name must still find the zone the table holds, while a name that is not a row
 * keeps its own spelling and has no platform offset.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { intlZones, platformZoneName } from "../src/time/zones.js";

/** Reads a calendar with one event whose DTSTART names `zone`, and returns the zone id as it survives the folding. */
function zoneOfOneEvent(zone: string): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:trip",
    `DTSTART;TZID="${zone}":20260701T090000`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const read = readCalendar(lines, DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`the calendar was not read: ${read.reason}`);
  const start = read.calendar.events[0]?.start;
  if (start === undefined || start.kind !== "zoned") throw new Error("the first event's start is not zoned");
  return start.tzid;
}

describe("a Windows zone name with extra whitespace inside it", () => {
  it("keeps a name the folding left two spaces in and maps it to the table's zone", () => {
    // Three spaces after the CRLF: unfolding takes one away, two remain between the words.
    const tzid = zoneOfOneEvent("Pacific\r\n   Standard Time");
    expect(tzid).toBe("Pacific  Standard Time");
    expect(platformZoneName(tzid)).toBe("America/Los_Angeles");
    expect(intlZones().offsetAt(tzid, Date.UTC(2026, 6, 1))).toBe(-25_200_000);
  });

  it("keeps a name with a tab between the words and maps it to the table's zone", () => {
    const tzid = zoneOfOneEvent("Pacific\tStandard Time");
    expect(tzid).toBe("Pacific\tStandard Time");
    expect(platformZoneName(tzid)).toBe("America/Los_Angeles");
    expect(intlZones().offsetAt(tzid, Date.UTC(2026, 6, 1))).toBe(-25_200_000);
  });

  it("keeps the spelling of a name that is not a row and has no platform offset", () => {
    const tzid = zoneOfOneEvent("Custom  Office");
    expect(tzid).toBe("Custom  Office");
    expect(platformZoneName(tzid)).toBe("Custom  Office");
    expect(intlZones().offsetAt(tzid, Date.UTC(2026, 6, 1))).toBeNull();
  });
});
