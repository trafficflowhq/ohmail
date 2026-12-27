/**
 * A weekly Zurich meeting whose change names another city's clock (New York) from the second
 * occurrence on: the hour the change asks for is kept on the later occurrences too, and writing the
 * same change as an instant gives the same three moments.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  expandSeries,
  intlZones,
  readCalendar,
  seriesOf,
  type ZoneSource,
} from "../src/index.js";
import { instantOf } from "../src/index.js";
import { at } from "./support.js";

const zones: ZoneSource = intlZones();

/** Mondays 09:00 in Zurich from 4 January 2027, three times; the second one changed by the given DTSTART. */
function calendarWith(newStart: readonly string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:run",
    "DTSTART;TZID=Europe/Zurich:20270104T090000",
    "DURATION:PT1H",
    "RRULE:FREQ=WEEKLY;COUNT=3",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:run",
    "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Zurich:20270111T090000",
    ...newStart,
    "DURATION:PT1H",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/** The three Mondays of January as instants, expanded over the month. */
function startsOf(newStart: readonly string[]): number[] {
  const read = readCalendar(calendarWith(newStart), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const series = seriesOf(read.calendar.events, zones);
  const e = expandSeries(
    series[0]!,
    { startMs: at("2027-01-01T00:00:00Z"), endMs: at("2027-02-01T00:00:00Z"), viewerZone: "Europe/Zurich" },
    zones,
  );
  expect(e.stoppedBy).toEqual([]);
  return e.occurrences.map((o) => instantOf(o.start, zones)?.epochMs ?? Number.NaN);
}

describe("a series change that names another city", () => {
  it("keeps the new New York hour on the later occurrences", () => {
    // 04:00 in New York on the 11th is 09:00 UTC; the 4th stays at 08:00 UTC, the 11th and the 18th at 09:00 UTC.
    expect(startsOf(["DTSTART;TZID=America/New_York:20270111T040000"])).toEqual([
      at("2027-01-04T08:00:00Z"),
      at("2027-01-11T09:00:00Z"),
      at("2027-01-18T09:00:00Z"),
    ]);
  });

  it("gives the same moments when the same change is written as an instant", () => {
    expect(startsOf(["DTSTART:20270111T090000Z"])).toEqual([
      at("2027-01-04T08:00:00Z"),
      at("2027-01-11T09:00:00Z"),
      at("2027-01-18T09:00:00Z"),
    ]);
  });
});
