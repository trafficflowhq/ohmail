import { expect, it } from "vitest";
import { parseIcsEvents } from "../src/ics";

const session = (uid: string, day: string) =>
  [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "SUMMARY:Training",
    `DTSTART:${day}T090000Z`,
    "END:VEVENT",
  ].join("\r\n");

it("hears the calendar's cancellation in every event of the file", () => {
  const text =
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:CANCEL\r\n` +
    `${session("first-session", "20270114")}\r\n${session("second-session", "20270115")}\r\nEND:VCALENDAR`;
  expect(parseIcsEvents(text).map(({ method, cancelled }) => [method, cancelled])).toEqual([
    ["CANCEL", true],
    ["CANCEL", true],
  ]);
});

it("keeps each event under its own calendar's method, however late the method line stands", () => {
  const text =
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:CANCEL\r\n` +
    `${session("first-session", "20270114")}\r\n${session("second-session", "20270115")}\r\nEND:VCALENDAR\r\n` +
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${session("third-session", "20270116")}\r\nMETHOD:PUBLISH\r\nEND:VCALENDAR`;
  expect(parseIcsEvents(text).map(({ method, cancelled }) => [method, cancelled])).toEqual([
    ["CANCEL", true],
    ["CANCEL", true],
    ["PUBLISH", false],
  ]);
});

it("still hears STATUS:CANCELLED in a calendar without a method", () => {
  const text =
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:status-session\r\nSUMMARY:Training\r\n` +
    `DTSTART:20270114T090000Z\r\nSTATUS:CANCELLED\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  expect(parseIcsEvents(text).map(({ method, cancelled }) => [method, cancelled])).toEqual([[null, true]]);
});