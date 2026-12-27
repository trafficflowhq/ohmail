/**
 * An added RDATE period with its own duration stays visible through a repeated hour: its end is an
 * instant when the wall reading alone would name the start's moment back, and a zoned time when it
 * names the end's moment back, on a day the clock change is past.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  expandSeries,
  intlZones,
  readCalendar,
  seriesOf,
  zonesOf,
  type CalObject,
} from "../src/index.js";
import { oneEvent } from "./support.js";

const platform = intlZones();

const lines = [
  "DTSTART;TZID=Europe/Zurich:20261020T023000",
  "RDATE;VALUE=PERIOD;TZID=Europe/Zurich:20261025T023000/PT1H,20261026T023000/PT1H",
];

function read(lines: readonly string[]): CalObject {
  const result = readCalendar(oneEvent(lines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

/** The series' occurrences over one window in a UTC viewer. */
function overWindow(windowStart: string, windowEnd: string) {
  const calendar = read(lines);
  const zones = zonesOf(calendar, platform);
  return expandSeries(
    seriesOf(calendar.events, zones)[0]!,
    { startMs: Date.parse(windowStart), endMs: Date.parse(windowEnd), viewerZone: "UTC" },
    zones,
  );
}

describe("an extra appointment through the repeated hour", () => {
  it("keeps the first period's end as the instant the hour really reaches", () => {
    const found = overWindow("2026-10-25T01:00Z", "2026-10-25T01:15Z");
    expect(found.occurrences).toHaveLength(1);
    expect(found.occurrences[0]!.end).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 9, 25, 1, 30) });
  });

  it("keeps the second period's end as a zoned local time after the clock change", () => {
    const found = overWindow("2026-10-26T01:45Z", "2026-10-26T02:00Z");
    expect(found.occurrences).toHaveLength(1);
    expect(found.occurrences[0]!.end).toEqual({
      kind: "zoned",
      tzid: "Europe/Zurich",
      wall: { year: 2026, month: 10, day: 26, hour: 3, minute: 30, second: 0 },
    });
  });
});
