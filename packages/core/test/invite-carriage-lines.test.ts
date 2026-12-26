import { expect, it } from "vitest";
import { parseIcsEvent, parseIcsEvents } from "../src/ics";

const CR = "\r";
const LF = "\n";
const CRLF = "\r\n";

const invite = (join: string) =>
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:u",
    "SUMMARY:Meet",
    "DTSTART:20261225T120000Z",
    "DTEND:20261225T130000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(join);

const twoEvents = (join: string) =>
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:one",
    "SUMMARY:Me",
    " et", // folded summary: the continuation begins with a space
    "DTSTART:20261226T120000Z",
    "DTEND:20261226T130000Z",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:two",
    "SUMMARY:Pl",
    "\tan", // this one folds with a tab
    "DTSTART:20261227T120000Z",
    "DTEND:20261227T130000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(join);

it("reads a calendar whose lines end in carriage returns as well as its CRLF twin", () => {
  const cr = parseIcsEvent(invite(CR));
  expect(cr).not.toBeNull();
  expect(cr?.summary).toBe("Meet");
  expect(cr).toEqual(parseIcsEvent(invite(CRLF)));
});

it("reads folded lines in a two-event calendar over all three line endings", () => {
  const cr = parseIcsEvents(twoEvents(CR));
  const lf = parseIcsEvents(twoEvents(LF));
  const crlf = parseIcsEvents(twoEvents(CRLF));
  for (const events of [cr, lf, crlf]) {
    expect(events.map(({ summary }) => summary)).toEqual(["Meet", "Plan"]);
  }
  expect(cr).toEqual(crlf);
});

it("still refuses a calendar file above the shared parser ceiling", () => {
  expect(parseIcsEvents("x".repeat(512 * 1024 + 1))).toEqual([]);
});