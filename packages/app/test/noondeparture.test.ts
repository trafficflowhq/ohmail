import { expect, it } from "vitest";
import { parseIcsEvent } from "@ohmail/app-logic/calendar";
import { calendarFileEndDay } from "../src/frame/calendar-file.js";

function endDayFor(endLine: string): string | null {
  const event = parseIcsEvent(
    [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:camp",
      "DTSTART;VALUE=DATE:20261208",
      endLine,
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  expect(event).not.toBeNull();
  return calendarFileEndDay(event!);
}

it("includes the last day of a floating noon checkout", () => {
  expect(endDayFor("DTEND:20261210T120000")).toBe("2026-12-10");
});

it("keeps equal all-day dates on the same day", () => {
  expect(endDayFor("DTEND;VALUE=DATE:20261208")).toBe("2026-12-08");
});

it("keeps a midnight end excluding its day", () => {
  expect(endDayFor("DTEND:20261210T000000")).toBe("2026-12-09");
});
