/**
 * A mailed calendar may repeat a caption line, blanks first. The event view shows the first line
 * that carries a word, not the first line.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

const read = (lines: readonly string[]) => {
  const result = readCalendar(lines.map((l) => `${l}\r\n`).join(""), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
};

const eventOf = (lines: readonly string[]) => read(lines).events[0]!;

describe("a caption given more than once", () => {
  it("shows the first line with a word where blanks came first", () => {
    const event = eventOf([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:clinic",
      "DTSTART:20270103T090000Z",
      "SUMMARY:",
      "SUMMARY:Clinic",
      "LOCATION:  ",
      "LOCATION:Room 3",
      "DESCRIPTION:",
      "DESCRIPTION:Bring notes",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect(event.summary).toBe("Clinic");
    expect(event.location).toBe("Room 3");
    expect(event.description).toBe("Bring notes");
    expect(event.component.properties.length).toBe(8);
  });

  it("keeps the first original line when every caption is blank, and null when absent", () => {
    const event = eventOf([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:clinic",
      "DTSTART:20270103T090000Z",
      "SUMMARY:First\\, West",
      "SUMMARY:Second",
      "LOCATION:  ",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect([event.summary, event.location, event.description]).toEqual(["First, West", "  ", null]);
  });
});
