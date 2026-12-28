/**
 * A calendar file can pad a zone name with spaces at its start or end. The stored name must stay as
 * written, while the platform lookup trims the padding before the vendor-prefix removal.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS, MAX_ZONE_NAME_CHARS } from "../src/limits.js";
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

describe("a padded zone name in a calendar file", () => {
  it("keeps the stored id with its space and gives the platform offset", () => {
    const tzid = zoneOfOneEvent("Europe/Zurich ");
    expect(tzid).toBe("Europe/Zurich ");
    expect(intlZones().offsetAt(tzid, Date.UTC(2026, 6, 1))).toBe(7_200_000);
  });

  it("keeps a padded Windows name and maps it to the table's zone", () => {
    const tzid = zoneOfOneEvent(" Pacific Standard Time ");
    expect(tzid).toBe(" Pacific Standard Time ");
    expect(intlZones().offsetAt(tzid, Date.UTC(2026, 6, 1))).toBe(-25_200_000);
  });

  it("keeps a name longer than the limit null even with padding", () => {
    const padded = "Europe/Zurich".padEnd(MAX_ZONE_NAME_CHARS + 1, " ");
    expect(platformZoneName(padded)).toBeNull();
  });
});
