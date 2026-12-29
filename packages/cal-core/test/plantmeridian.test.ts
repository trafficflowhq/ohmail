import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, fileZones, instantOf, readCalendar, writeCalendar } from "../src/index.js";

/** A second definition, written after the first, that carries the plain name. */
const plainZone = [
  "BEGIN:VTIMEZONE",
  "TZID:Plant East",
  "BEGIN:STANDARD",
  "DTSTART:20250101T000000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0200",
  "END:STANDARD",
  "END:VTIMEZONE",
];

const calendarText = (extra: string[]): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VTIMEZONE",
    'TZID:" Plant East "',
    "BEGIN:STANDARD",
    "DTSTART:20250101T000000",
    "TZOFFSETFROM:+0530",
    "TZOFFSETTO:+0530",
    "END:STANDARD",
    "END:VTIMEZONE",
    ...extra,
    "BEGIN:VEVENT",
    "UID:train",
    'DTSTART;TZID="Plant East":20270301T090000',
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const opened = (text: string) => {
  const read = readCalendar(text, DEFAULT_LIMITS);
  if (!read.ok) throw new Error("not read");
  return { calendar: read.calendar, zones: fileZones(read.calendar.timezones) };
};

describe("padding inside the quotes of a zone name", () => {
  it("finds the definition by the interior with its padding trimmed", () => {
    const text = calendarText([]);
    const { calendar, zones } = opened(text);
    const start = calendar.events[0]!.start!;
    expect(instantOf(start, zones)?.epochMs).toBe(1803871800000);
    const written = writeCalendar(calendar);
    if (!written.ok) throw new Error("write failed");
    expect(written.text).toBe(text);
  });

  it("keeps the later definition that carries the plain name", () => {
    const text = calendarText(plainZone);
    const { calendar, zones } = opened(text);
    const start = calendar.events[0]!.start!;
    expect(instantOf(start, zones)?.epochMs).toBe(Date.UTC(2027, 2, 1, 7));
    const written = writeCalendar(calendar);
    if (!written.ok) throw new Error("write failed");
    expect(written.text).toBe(text);
  });
});
