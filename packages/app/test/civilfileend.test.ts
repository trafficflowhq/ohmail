import { expect, it } from "vitest";
import { parseIcsEvent } from "@ohmail/app-logic/calendar";
import { calendarFileSeed } from "../src/frame/calendar-file.js";

function seedOf(text: string) {
  const event = parseIcsEvent(text);
  expect(event).not.toBeNull();
  return calendarFileSeed(event!);
}

function fileFor(start: string, end: string): string {
  return [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:" + start,
    "DTEND;VALUE=DATE:" + end,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

it("keeps a one-day import in year one on its own day", () => {
  const seed = seedOf(fileFor("00010101", "00010102"));
  expect(seed.event.day).toBe("0001-01-01");
  expect(seed.event.endDay).toBe("0001-01-01");
});

it("keeps a one-day import across the two-digit year shift", () => {
  const seed = seedOf(fileFor("00991230", "00991231"));
  expect(seed.event.day).toBe("0099-12-30");
  expect(seed.event.endDay).toBe("0099-12-30");
});

it("leaves an ordinary one-day import alone", () => {
  const seed = seedOf(fileFor("20261230", "20261231"));
  expect(seed.event.day).toBe("2026-12-30");
  expect(seed.event.endDay).toBe("2026-12-30");
});
