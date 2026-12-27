/**
 * A calendar file that leaves a gap in a repeat list: a blank member inside BYDAY or BYMONTHDAY
 * must not lose the members beside it, and a list that holds nothing but blanks stays unreadable.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, expandAll, intlZones, parseRRule, readCalendar, seriesOf } from "../src/index.js";

const zones = intlZones();

/** The instant starts of the event a file holds, over January and February of 2027. */
function startTimes(rrule: string): (number | null)[] {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:meet",
    "DTSTART:20270104T090000Z",
    "DURATION:PT1H",
    `RRULE:${rrule}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const read = readCalendar(text, DEFAULT_LIMITS);
  if (!read.ok) throw new Error("the calendar was refused");
  const expansion = expandAll(
    seriesOf(read.calendar.events, zones),
    { startMs: Date.UTC(2027, 0, 1), endMs: Date.UTC(2027, 2, 1), viewerZone: "UTC" },
    zones,
    DEFAULT_LIMITS,
  );
  return expansion.occurrences.map((o) => (o.start.kind === "instant" ? o.start.epochMs : null));
}

describe("a gap in a repeat list", () => {
  it("keeps the weekdays when a member is blank", () => {
    expect(startTimes("FREQ=WEEKLY;BYDAY=MO,WE,;COUNT=3")).toEqual([
      Date.UTC(2027, 0, 4, 9),
      Date.UTC(2027, 0, 6, 9),
      Date.UTC(2027, 0, 11, 9),
    ]);
  });

  it("keeps the days of the month when a member is blank", () => {
    expect(startTimes("FREQ=MONTHLY;BYMONTHDAY=4, ,11;COUNT=3")).toEqual([
      Date.UTC(2027, 0, 4, 9),
      Date.UTC(2027, 0, 11, 9),
      Date.UTC(2027, 1, 4, 9),
    ]);
  });

  it("refuses a list that names nothing a member can be", () => {
    expect(parseRRule("FREQ=WEEKLY;BYDAY=MO,XX")).toBeNull();
    expect(parseRRule("FREQ=MONTHLY;BYMONTHDAY=, ,")).toBeNull();
  });
});
