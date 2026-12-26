/**
 * A weekly series in Zurich changed from the second occurrence on: the change is written either as an
 * instant (UTC) or as a Zurich clock time. Whichever way it is written, the later occurrences keep
 * the hour the change asked for, whatever clock change the zone makes after it.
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

describe("a series change written in another clock", () => {
  it("keeps the new hour when the changed start is written in UTC", () => {
    // 10:00 UTC on 11 January is 11:00 in Zurich: the change asks for 11:00 on the Zurich clock, so the 11th and the 18th keep that hour (10:00 UTC).
    expect(startsOf(["DTSTART:20270111T100000Z"])).toEqual([
      at("2027-01-04T08:00:00Z"),
      at("2027-01-11T10:00:00Z"),
      at("2027-01-18T10:00:00Z"),
    ]);
    // 08:00 UTC is 09:00 in Zurich: no change at all, so all three stay at 08:00 UTC.
    expect(startsOf(["DTSTART:20270111T080000Z"])).toEqual([
      at("2027-01-04T08:00:00Z"),
      at("2027-01-11T08:00:00Z"),
      at("2027-01-18T08:00:00Z"),
    ]);
  });

  it("keeps the new hour when the changed start keeps the zone", () => {
    // 11:00 in Zurich on the 11th: the 4th stays at 08:00 UTC, the 11th and the 18th at 10:00 UTC.
    expect(startsOf(["DTSTART;TZID=Europe/Zurich:20270111T110000"])).toEqual([
      at("2027-01-04T08:00:00Z"),
      at("2027-01-11T10:00:00Z"),
      at("2027-01-18T10:00:00Z"),
    ]);
  });
});
