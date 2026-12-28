/**
 * A weekly Zurich meeting expanded over a whole year: the occurrence's key already resolves its
 * moment, so the pass asks the zone no more times than it must, and a moved occurrence is found
 * only where it now stands.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, expandSeries, readCalendar, seriesOf, type ZoneSource } from "../src/index.js";
import { instantOf } from "../src/index.js";
import { at } from "./support.js";

let asks = 0;
const zones: ZoneSource = {
  offsetAt(): number | null {
    asks++;
    return 3_600_000;
  },
};

const year = {
  startMs: at("2027-01-01T00:00:00Z"),
  endMs: at("2028-01-01T00:00:00Z"),
  viewerZone: "Europe/Zurich",
};

/** Read, split into series, then expand, counting the zone asks made by the expansion alone. */
function expand(
  lines: readonly string[],
  window = year,
): { found: ReturnType<typeof expandSeries>; asks: number } {
  const read = readCalendar([...lines, ""].join("\r\n"), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const series = seriesOf(read.calendar.events, zones);
  asks = 0;
  const found = expandSeries(series[0]!, window, zones);
  return { found, asks };
}

const monday = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:run",
  "DTSTART;TZID=Europe/Zurich:20270104T080000",
  "DURATION:PT30M",
];
const tail = ["END:VEVENT", "END:VCALENDAR"];

/** Two Mondays from the first, the second changed to 11:00 Zurich under its own key. */
const moved = [
  ...monday,
  "RRULE:FREQ=WEEKLY;COUNT=2",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:run",
  "RECURRENCE-ID;TZID=Europe/Zurich:20270111T080000",
  "DTSTART;TZID=Europe/Zurich:20270111T110000",
  "DURATION:PT30M",
  ...tail,
];

describe("a year of a weekly Zurich meeting", () => {
  it("expands one occurrence asking the zone at most nine times", () => {
    const { found, asks: n } = expand([...monday, "RRULE:FREQ=WEEKLY;COUNT=1", ...tail]);
    expect(found.stoppedBy).toEqual([]);
    expect(found.occurrences).toHaveLength(1);
    expect(n).toBeLessThanOrEqual(9);
  });

  it("finds only the moved occurrence at its new hour", () => {
    const { found } = expand(moved, {
      startMs: at("2027-01-11T10:00:00Z"),
      endMs: at("2027-01-11T10:30:00Z"),
      viewerZone: "Europe/Zurich",
    });
    expect(found.stoppedBy).toEqual([]);
    expect(found.occurrences).toHaveLength(1);
    expect(instantOf(found.occurrences[0]!.start, zones)?.epochMs).toBe(at("2027-01-11T10:00:00Z"));
  });

  it("finds nothing where the moved occurrence used to stand", () => {
    const { found } = expand(moved, {
      startMs: at("2027-01-11T07:00:00Z"),
      endMs: at("2027-01-11T07:30:00Z"),
      viewerZone: "Europe/Zurich",
    });
    expect(found.stoppedBy).toEqual([]);
    expect(found.occurrences).toEqual([]);
  });
});
