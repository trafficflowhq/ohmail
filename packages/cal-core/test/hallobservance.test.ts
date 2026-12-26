/**
 * A file-only zone keeps its meaning when an empty line of the same name stands before the line that
 * fills it: the clock change is still found, and the text comes back as it went in.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, writeCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { instantOf } from "../src/time/arith.js";
import { fileZones } from "../src/time/zones.js";
import { textOf } from "./support.js";

const ONSET = "DTSTART:19700101T000000";
const FULL = [ONSET, "TZOFFSETFROM:+0545", "TZOFFSETTO:+0545"];
const NINE_IN_HALL = Date.UTC(2026, 11, 26, 3, 15);

/** A calendar with one event at nine in the morning of a zone at a fixed offset; `standard` are the lines of its STANDARD block. */
const calendarWith = (standard: readonly string[]): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ohmail//hall-observance//EN",
    "BEGIN:VTIMEZONE",
    "TZID:LocalHall",
    "BEGIN:STANDARD",
    ...standard,
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:hall",
    "DTSTAMP:20261226T120000Z",
    "DTSTART;TZID=LocalHall:20261226T090000",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .map((l) => `${l}\r\n`)
    .join("");

/** The three things this must hold: it reads, the event is nine in the morning there, and the text comes back as it went. */
const expectHeld = (source: string): void => {
  const read = readCalendar(source, DEFAULT_LIMITS);
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  const ms = instantOf(read.calendar.events[0]!.start!, fileZones(read.calendar.timezones))?.epochMs;
  expect(ms).toBe(NINE_IN_HALL);
  expect(textOf(writeCalendar(read.calendar))).toBe(source);
};

describe("an empty line hides no clock change", () => {
  it("reads the offset when the onset is preceded by an empty one", () => {
    expectHeld(calendarWith(["DTSTART:  ", ...FULL]));
  });

  it("reads the offset when the offset from is preceded by an empty one", () => {
    expectHeld(calendarWith([ONSET, "TZOFFSETFROM:  ", "TZOFFSETFROM:+0545", "TZOFFSETTO:+0545"]));
  });

  it("reads the offset when the offset to is preceded by an empty one", () => {
    expectHeld(calendarWith([ONSET, "TZOFFSETFROM:+0545", "TZOFFSETTO:  ", "TZOFFSETTO:+0545"]));
  });

  it("holds without any empty line", () => {
    expectHeld(calendarWith(FULL));
  });

  it("keeps the first filled offset when a second one follows", () => {
    expectHeld(calendarWith([...FULL.slice(0, 2), "TZOFFSETTO:  ", "TZOFFSETTO:+0545", "TZOFFSETTO:+0100"]));
  });
});
