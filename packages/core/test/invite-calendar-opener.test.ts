import { expect, it } from "vitest";
import { distinctCalendarEvents, type CalendarPartText } from "../src/ics";

const CRLF = "\r\n";

const partOf = (text: string): CalendarPartText => ({ id: "p", contentType: "text/calendar", text });

const invite = (opener = "BEGIN:VCALENDAR") =>
  [
    opener,
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:u",
    "SUMMARY:Meet",
    "DTSTART:20261225T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);

it("reads an ordinary invitation as one card", () => {
  const cards = distinctCalendarEvents([partOf(invite())]);
  expect(cards).toHaveLength(1);
  expect(cards[0]!.partId).toBe("p");
  expect(cards[0]!.event.summary).toBe("Meet");
  expect(cards[0]!.event.method).toBe("REQUEST");
});

it("reads a folded calendar opener as the ordinary card", () => {
  const folded = distinctCalendarEvents([partOf(invite("BEGIN:VCAL\r\n ENDAR"))]);
  expect(folded).toEqual(distinctCalendarEvents([partOf(invite())]));
});

it("reads a space after the opener's colon as the ordinary card", () => {
  const padded = distinctCalendarEvents([partOf(invite("BEGIN: VCALENDAR"))]);
  expect(padded).toEqual(distinctCalendarEvents([partOf(invite())]));
});

it("still shows nothing without a calendar opener", () => {
  const headless = invite("BEGIN:VTODO");
  expect(distinctCalendarEvents([partOf(headless)])).toEqual([]);
});