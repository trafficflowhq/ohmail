/**
 * A week-long added booking excluded by an EXDATE stays out of every day it touches: even when the
 * excluded time itself lies outside the reach the window's own bounds would give.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { expandSeries, seriesOf, type Expansion } from "../src/recur/series.js";
import { instantOf } from "../src/time/arith.js";
import type { ZoneSource } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();

const booking = (exdate: string | null): string =>
  oneEvent([
    "DTSTART:20260101T100000Z",
    "DURATION:PT30M",
    "RDATE;VALUE=PERIOD:20260110T100000Z/P7D",
    ...(exdate === null ? [] : [exdate]),
  ]);

/** The one event of a calendar, expanded over one day seen from UTC. */
function expand(day: number, exdate: string | null): Expansion & { zones: ZoneSource } {
  const result = readCalendar(booking(exdate), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  const zones = zonesOf(result.calendar, platform);
  return expandSeries(
    seriesOf(result.calendar.events, zones)[0]!,
    { startMs: Date.UTC(2026, 0, day), endMs: Date.UTC(2026, 0, day + 1), viewerZone: "UTC" },
    zones,
  );
}

describe("an excluded long stay", () => {
  it("stays out of the day it was excluded on", () => {
    const expansion = expand(10, "EXDATE:20260110T100000Z");
    expect(expansion.occurrences).toHaveLength(0);
    expect(expansion.capped).toBe(false);
  });

  it("stays out of a later day the stay reaches into", () => {
    const expansion = expand(15, "EXDATE:20260110T100000Z");
    expect(expansion.occurrences).toHaveLength(0);
    expect(expansion.capped).toBe(false);
  });

  it("is there on the later day when it was never excluded", () => {
    const expansion = expand(15, null);
    expect(expansion.capped).toBe(false);
    expect(expansion.occurrences).toHaveLength(1);
    const only = expansion.occurrences[0];
    expect(only && instantOf(only.start, expansion.zones)?.epochMs).toBe(Date.UTC(2026, 0, 10, 10));
    expect(only && instantOf(only.end, expansion.zones)?.epochMs).toBe(Date.UTC(2026, 0, 17, 10));
  });
});
