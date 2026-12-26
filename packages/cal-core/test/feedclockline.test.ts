import { describe, expect, it } from "vitest";
import { calendarInfo, readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

/** One VCALENDAR text whose lines say what the feed carries. */
const feed = (zoneLines: string): string =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:test\r\n${zoneLines}\r\nEND:VCALENDAR\r\n`;

describe("a subscription timezone", () => {
  it("keeps the first named zone when the first line is blank", () => {
    const read = readCalendar(feed("X-WR-TIMEZONE:\r\nX-WR-TIMEZONE:Europe/Zurich"), DEFAULT_LIMITS);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(calendarInfo(read.calendar).timezone).toBe("Europe/Zurich");
  });

  it("keeps the zone the first line already names", () => {
    const read = readCalendar(feed("X-WR-TIMEZONE:UTC\r\nX-WR-TIMEZONE:Europe/Zurich"), DEFAULT_LIMITS);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(calendarInfo(read.calendar).timezone).toBe("UTC");
  });
});
