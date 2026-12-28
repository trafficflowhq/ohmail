/**
 * A single event in a file-defined zone at an offset no platform clock keeps, beside an unrelated
 * weekly event: the single event's times still become the moments they are, and an event that
 * repeats itself keeps its written zone.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { inKnownZones } from "../src/ical/known-zones.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { intlZones } from "../src/time/zones.js";

const platform = intlZones();

function calendar(repeatFirst: readonly string[] = []): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ohmail//test//EN",
    "BEGIN:VTIMEZONE",
    "TZID:Office/Local",
    "BEGIN:STANDARD",
    "DTSTART:20260101T000000",
    "TZOFFSETFROM:+0130",
    "TZOFFSETTO:+0130",
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:one",
    "DTSTAMP:20261222T000000Z",
    "DTSTART;TZID=Office/Local:20261222T090000",
    "DTEND;TZID=Office/Local:20261222T100000",
    ...repeatFirst,
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:two",
    "DTSTAMP:20261222T000000Z",
    "DTSTART:20261222T100000Z",
    "RRULE:FREQ=WEEKLY",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map((l) => `${l}\r\n`).join("");
}

function read(weekLines: readonly string[] = []) {
  const result = readCalendar(calendar(weekLines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`unreadable: ${result.reason}`);
  return result.calendar;
}

describe("a single event beside an unrelated weekly meeting", () => {
  it("gives its times as the moments they are", () => {
    const { events, timezones } = read();
    const first = inKnownZones(events, timezones, platform)[0]!;
    expect((first.start as { kind: string }).kind).toBe("instant");
    expect((first.start as { epochMs: number }).epochMs).toBe(Date.UTC(2026, 11, 22, 7, 30));
    expect((first.end as { epochMs: number }).epochMs).toBe(Date.UTC(2026, 11, 22, 8, 30));
  });

  it("keeps the written zone when the first event repeats itself", () => {
    const { events, timezones } = read(["RRULE:FREQ=WEEKLY"]);
    const first = inKnownZones(events, timezones, platform)[0]!;
    expect(first.start).toBe(events[0]!.start);
    expect((first.start as { kind: string; tzid: string }).kind).toBe("zoned");
    expect((first.start as { tzid: string }).tzid).toBe("Office/Local");
  });
});
