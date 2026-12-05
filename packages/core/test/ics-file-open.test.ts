import { expect, it } from "vitest";
import { parseIcsEvents } from "../src/ics";

const event = (title: string, day: string) => [
  "BEGIN:VEVENT",
  `SUMMARY:${title}`,
  `DTSTART:${day}T120000Z`,
  `DTEND:${day}T130000Z`,
  "END:VEVENT",
].join("\r\n");

it("parses every event in one calendar file through the existing event parser", () => {
  const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${event("First", "20261208")}\r\n${event("Second", "20261209")}\r\nEND:VCALENDAR`;
  expect(parseIcsEvents(text).map(({ summary }) => summary)).toEqual(["First", "Second"]);
});

it("refuses a file above the shared parser ceiling", () => {
  expect(parseIcsEvents("x".repeat(512 * 1024 + 1))).toEqual([]);
});

it("refuses a calendar containing a malformed event", () => {
  const text = `BEGIN:VCALENDAR\r\n${event("Valid", "20261208")}\r\nBEGIN:VEVENT\r\nSUMMARY:Missing start\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  expect(parseIcsEvents(text)).toEqual([]);
});
