/**
 * A Zurich series across the spring clock jump: the skipped wall reading resolves past the rule's
 * inclusive moment, so the walk must not stop before the last valid local start.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { expandSeries, seriesOf } from "../src/recur/series.js";
import { instantOf } from "../src/time/arith.js";
import { intlZones } from "../src/time/zones.js";

const platform = intlZones();

const calendarWith = (until: string) => {
  const source = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ohmail//corpus//EN",
    "BEGIN:VEVENT",
    "UID:k",
    "DTSTAMP:20261113T120000Z",
    "DTSTART;TZID=Europe/Zurich:20260329T013000",
    `RRULE:FREQ=MINUTELY;INTERVAL=45;UNTIL=${until}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].map((l) => `${l}\r\n`);
  const result = readCalendar(source.join(""), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
};

/** Every start as its instant in milliseconds, over the whole of the spring day. */
function expandOver(until: string): { starts: number[]; capped: boolean } {
  const calendar = calendarWith(until);
  const zones = zonesOf(calendar, platform);
  const expansion = expandSeries(
    seriesOf(calendar.events, zones)[0]!,
    { startMs: Date.UTC(2026, 2, 29), endMs: Date.UTC(2026, 2, 30), viewerZone: "Europe/Zurich" },
    zones,
    DEFAULT_LIMITS,
  );
  return {
    starts: expansion.occurrences.map((o) => instantOf(o.start, zones)!.epochMs),
    capped: expansion.capped,
  };
}

describe("the series that walks past a skipped clock reading", () => {
  it("keeps the last local start at the inclusive moment", () => {
    expect(expandOver("20260329T010000Z")).toEqual({
      starts: [Date.UTC(2026, 2, 29, 0, 30), Date.UTC(2026, 2, 29, 1, 0)],
      capped: false,
    });
  });
  it("keeps just the earlier start when the moment falls a second short", () => {
    expect(expandOver("20260329T005959Z")).toEqual({ starts: [Date.UTC(2026, 2, 29, 0, 30)], capped: false });
  });
});
