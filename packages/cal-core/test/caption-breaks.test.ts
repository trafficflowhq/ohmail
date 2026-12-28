/**
 * A mailed VEVENT may open a caption with a line holding nothing but escaped breaks; the words
 * stand on the line after. The view shows the first line that decodes to a word, not the first
 * line that holds raw characters.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

const eventOf = (lines: readonly string[]) => {
  const result = readCalendar(lines.map((l) => `${l}\r\n`).join(""), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar.events[0]!;
};

describe("a caption behind a line of escaped breaks", () => {
  it("shows the first line with a word where the line before holds only breaks", () => {
    const event = eventOf([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:clinic",
      "DTSTART:20270103T090000Z",
      "SUMMARY:\\n",
      "SUMMARY:Clinic",
      "LOCATION: \\N ",
      "LOCATION:Room 3",
      "DESCRIPTION:\\n\\n",
      "DESCRIPTION:Bring notes",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect([event.summary, event.location, event.description]).toEqual(["Clinic", "Room 3", "Bring notes"]);
    expect(event.component.properties.length).toBe(8);
  });

  it("keeps the padded break as written when no later line has a word, and null when absent", () => {
    const event = eventOf([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:clinic",
      "DTSTART:20270103T090000Z",
      "SUMMARY:First\\, West",
      "SUMMARY:Second",
      "LOCATION: \\n ",
      "LOCATION:",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect([event.summary, event.location, event.description]).toEqual(["First, West", " \n ", null]);
  });
});
