import { expect, it } from "vitest";
import { parseIcsEvents } from "../src/ics";

const CRLF = "\r\n";

/** Two events, UIDs a/b, in one calendar; only the second opening marker is passed in. */
function twoEventCalendar(secondOpening: string): string {
  return [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:Meet",
    "DESCRIPTION:Explain END:VEVENT syntax",
    "DTSTART:20261225T120000Z",
    "END:VEVENT",
    secondOpening,
    "UID:b",
    "SUMMARY:Plan",
    "DTSTART:20261226T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
}

it("offers both appointments when the second opening has a space after the colon", () => {
  const events = parseIcsEvents(twoEventCalendar("BEGIN: VEVENT"));
  expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
});

it("offers both appointments when the second opening has a space before the colon", () => {
  const events = parseIcsEvents(twoEventCalendar("BEGIN :VEVENT"));
  expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
});

it("offers both appointments when the second opening is folded", () => {
  const events = parseIcsEvents(twoEventCalendar("BEGIN:VE\r\n VENT"));
  expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
});

it("keeps a quoted delimiter literal and both events with ordinary markers", () => {
  const events = parseIcsEvents(twoEventCalendar("BEGIN:VEVENT"));
  expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
  expect(events[0]?.description).toBe("Explain END:VEVENT syntax");
});