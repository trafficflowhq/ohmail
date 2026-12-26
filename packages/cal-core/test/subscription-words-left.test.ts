/**
 * A subscription that keeps its name: an escaped-newline line before the legacy X-WR-CALNAME or
 * X-WR-CALDESC must not win — the first line that holds words does, of the requested names.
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

describe("a subscribed calendar keeps its name and description", () => {
  it("takes the later legacy lines after an escaped-newline line ahead of them", () => {
    const got = info("X-WR-CALNAME:\\n\r\nx-wr-calname:Studio\r\nDESCRIPTION:\\n\r\nX-WR-CALDESC:News");
    expect(got.name).toBe("Studio");
    expect(got.description).toBe("News");
  });

  it("keeps the first line with words when the legacy lines come first and are blank", () => {
    const got = info("X-WR-CALNAME:\\n\r\nX-WR-CALDESC:\\n\r\nNAME:Work\r\nNAME:Later\r\nDESCRIPTION:Plan");
    expect(got.name).toBe("Work");
    expect(got.description).toBe("Plan");
  });
});
