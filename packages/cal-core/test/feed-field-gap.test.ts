/**
 * A publisher that pads a field name with a space or a tab before the colon: the name, the zone and
 * the interval still come through, after the exact matches; an exact match still stands over a padded one.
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

describe("a padded field name still names the calendar", () => {
  it("reads a name, a zone and an interval written with a gap before the colon", () => {
    const got = info(
      "X-WR-CALNAME :Shifts\r\nX-WR-TIMEZONE\t:Europe/Zurich\r\nREFRESH-INTERVAL ;VALUE=DURATION:PT2H",
    );
    expect(got.name).toBe("Shifts");
    expect(got.timezone).toBe("Europe/Zurich");
    expect(got.refreshInterval?.hours).toBe(2);
  });

  it("lets an exact name stand over a padded one", () => {
    const got = info("NAME :Backup\r\nNAME:Team\r\nX-WR-CALNAME:Old");
    expect(got.name).toBe("Team");
  });
});
