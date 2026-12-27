/**
 * A mailed calendar may write a zone name with a line break in it (TZID=Club^nWest decodes to
 * Club LF West). The key written from that time must read back with the same name and match the
 * occurrence kept as a moment.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  intlZones,
  keyTimeOf,
  namesOccurrence,
  readCalendar,
  recurrenceKeyOf,
  recurrenceKeyString,
} from "../src/index.js";

describe("a zone name that carries a line break", () => {
  it("reads a letter whose zone wraps a line, round-trips its key and matches the moment", () => {
    const zones = intlZones();
    const letter = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:test",
      "DTSTART;TZID=Club^nWest:20261120T093000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const read = readCalendar(letter, DEFAULT_LIMITS);
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error("expected a read calendar");
    const start = read.calendar.events[0].start;
    expect(start.kind).toBe("zoned");
    if (start.kind !== "zoned") throw new Error("expected a zoned start");
    expect(start.tzid).toBe("Club\nWest");
    const key = recurrenceKeyString(recurrenceKeyOf(start, zones));
    expect(keyTimeOf(key, null)).toEqual(start);
    const moment = String(Date.UTC(2026, 10, 20, 8, 30));
    expect(namesOccurrence(key, moment, "Europe/Zurich", zones)).toBe(true);
  });

  it("a wrapped-zone key still misses the wrong clock", () => {
    const zones = intlZones();
    const key = `${"Club\nWest"}|20261120T0930|false`;
    expect(namesOccurrence(key, String(Date.UTC(2026, 10, 20, 9, 30)), "Europe/Zurich", zones)).toBe(false);
  });
});
