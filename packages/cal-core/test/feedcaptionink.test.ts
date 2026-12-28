/**
 * A subscription's name and description are read past a translation made of invisible marks: a
 * value holding only a zero-width space or a left-to-right mark is no caption, and a name with a
 * mark inside a word keeps the word, marks included.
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

describe("a subscription name is read past a translation made of invisible marks", () => {
  it("passes a translation of only a mark on to the next name and description", () => {
    for (const mark of ["​", "‎"]) {
      const got = info(
        `NAME;LANGUAGE=de:${mark}\r\nX-WR-CALNAME:Team\r\nDESCRIPTION:${mark}\r\nDESCRIPTION:Clinic`,
      );
      expect(got.name).toBe("Team");
      expect(got.description).toBe("Clinic");
    }
  });

  it("keeps the first name even when it holds a mark inside the word", () => {
    const got = info("NAME:R​D\r\nNAME:Team");
    expect(got.name).toBe("R​D");
  });
});
