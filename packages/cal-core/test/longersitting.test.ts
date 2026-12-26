/**
 * A booked period on an added date keeps its own length when the series' rule also names that day:
 * the period claims its recurrence key before the rule's plain instance is made.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  expandSeries,
  instant,
  intlZones,
  occurrenceOf,
  readCalendar,
  seriesOf,
  zonesOf,
} from "../src/index.js";
import { oneEvent } from "./support.js";

const platform = intlZones();
const base = ["DTSTART:20260101T100000Z", "DURATION:PT30M", "RRULE:FREQ=DAILY;COUNT=3"];
const dayMs = Date.UTC(2026, 0, 2, 10);
const window = { startMs: Date.UTC(2026, 0, 2, 11), endMs: Date.UTC(2026, 0, 2, 11, 10), viewerZone: "UTC" };

function walk(lines: readonly string[]) {
  const result = readCalendar(oneEvent(lines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  const zones = zonesOf(result.calendar, platform);
  const series = seriesOf(result.calendar.events, zones)[0]!;
  return { series, zones };
}

describe("the booked length of an added period beside the rule", () => {
  it("keeps an added period written as a duration", () => {
    const { series, zones } = walk([...base, "RDATE;VALUE=PERIOD:20260102T100000Z/PT2H"]);
    const found = occurrenceOf(series, instant(dayMs), zones);
    expect(found?.end).toEqual(instant(Date.UTC(2026, 0, 2, 12)));
    const expansion = expandSeries(series, window, zones);
    expect(expansion.occurrences.length).toBe(1);
  });

  it("keeps an added period written with an end", () => {
    const { series, zones } = walk([...base, "RDATE;VALUE=PERIOD:20260102T100000Z/20260102T113000Z"]);
    const found = occurrenceOf(series, instant(dayMs), zones);
    expect(found?.end).toEqual(instant(Date.UTC(2026, 0, 2, 11, 30)));
    const expansion = expandSeries(series, window, zones);
    expect(expansion.occurrences.length).toBe(1);
  });

  it("drops the day when an excluded time names it", () => {
    const { series, zones } = walk([
      ...base,
      "RDATE;VALUE=PERIOD:20260102T100000Z/PT2H",
      "EXDATE:20260102T100000Z",
    ]);
    expect(occurrenceOf(series, instant(dayMs), zones)).toBeNull();
  });
});
