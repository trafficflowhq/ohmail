import { expect, it } from "vitest";
import { parseIcsEvents } from "../src/ics";

const LF = "\n";
const CRLF = "\r\n";

it("reads a calendar whose description mentions the event delimiter", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:Meet",
    "DESCRIPTION:Explain END:VEVENT syntax",
    "DTSTART:20261225T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(LF);
  const events = parseIcsEvents(text);
  expect(events).toHaveLength(1);
  expect(events[0]?.summary).toBe("Meet");
  expect(events[0]?.description).toBe("Explain END:VEVENT syntax");
});

it("reads two events where the first description mentions the delimiter, in order", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:Meet",
    "DESCRIPTION:Explain END:VEVENT syntax",
    "DTSTART:20261225T120000Z",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:b",
    "SUMMARY:Plan",
    "DTSTART:20261226T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
  const events = parseIcsEvents(text);
  expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
});

it("keeps ordinary descriptions with both events", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:Meet",
    "DESCRIPTION:Notes",
    "DTSTART:20261225T120000Z",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:b",
    "SUMMARY:Plan",
    "DTSTART:20261226T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
  const events = parseIcsEvents(text);
  expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
  expect(events[0]?.description).toBe("Notes");
});

it("refuses the calendar when the second event carries an invalid DTSTART", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:Meet",
    "DESCRIPTION:Explain END:VEVENT syntax",
    "DTSTART:20261225T120000Z",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:b",
    "SUMMARY:Plan",
    "DTSTART:bad",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
  expect(parseIcsEvents(text)).toEqual([]);
});
it("keeps what follows a description that quotes the delimiter after the start", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:Meet",
    "DTSTART:20261225T120000Z",
    "DESCRIPTION:Explain END:VEVENT syntax",
    "LOCATION:Room",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
  const [event] = parseIcsEvents(text);
  expect(event?.description).toBe("Explain END:VEVENT syntax");
  expect(event?.location).toBe("Room");
});
