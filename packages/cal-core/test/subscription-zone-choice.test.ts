/**
 * The zone a subscription is read in: a first value that is too long or made only of invisible
 * marks must not cost the zone; a later usable line stands in, and an early good one stays.
 */
import { describe, expect, it } from "vitest";
import { calendarInfo, readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

const info = (body: string) => {
  const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n`;
  const result = readCalendar(text, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return calendarInfo(result.calendar);
};

describe("a subscription keeps its usable zone", () => {
  it("takes the second zone when the first is longer than a zone's name may be", () => {
    const got = info(`X-WR-TIMEZONE:${"X".repeat(256)}\r\nX-WR-TIMEZONE:Europe/Zurich`);
    expect(got.timezone).toBe("Europe/Zurich");
  });

  it("takes the second zone when the first holds only an invisible mark", () => {
    const got = info(`X-WR-TIMEZONE:\u200e\r\nX-WR-TIMEZONE:Europe/Zurich`);
    expect(got.timezone).toBe("Europe/Zurich");
  });

  it("keeps the first zone when it is usable", () => {
    const got = info("X-WR-TIMEZONE:Europe/Paris\r\nX-WR-TIMEZONE:Europe/Zurich");
    expect(got.timezone).toBe("Europe/Paris");
  });
});
