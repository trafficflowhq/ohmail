/**
 * A calendar subscription's name: a blank first translation must not cost the name, and a name of
 * only an escaped newline is no name; the legacy X-WR-CALNAME stands in when the name holds no words.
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

describe("a subscription keeps its name", () => {
  it("takes the first translation that holds words over a blank one", () => {
    const got = info("NAME;LANGUAGE=de:\r\nNAME;LANGUAGE=en:Work\r\nX-WR-CALNAME:Old");
    expect(got.name).toBe("Work");
  });

  it("lets the legacy name stand when the name holds only an escaped newline", () => {
    const got = info("NAME:\\n\r\nX-WR-CALNAME:Old");
    expect(got.name).toBe("Old");
  });

  it("keeps the first of several names when words are there", () => {
    const got = info("NAME:First\r\nNAME:Second\r\nX-WR-CALNAME:Old");
    expect(got.name).toBe("First");
  });

  it("stays null when no name holds words and no legacy name is there", () => {
    const got = info("NAME;LANGUAGE=de:");
    expect(got.name).toBeNull();
  });
});
