import { describe, expect, it } from "vitest";
import { intlZones, instant, plainDate, type EventTime } from "@ohmail/cal-core";
import { placeDays } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const SANTIAGO = "America/Santiago";
const start = instant(Date.UTC(2026, 8, 6, 2));

/** The Saturday-to-Sunday days in Santiago, each segment as from, to, before, after. */
function placedFor(end: EventTime, precision: "minute" | "second") {
  return placeDays(
    [{ id: "night", start, end }],
    [plainDate(2026, 9, 5), plainDate(2026, 9, 6)],
    SANTIAGO,
    zones,
    precision,
  ).timed.map((day) => day.map((s) => [s.from, s.to, s.before, s.after]));
}

describe("a night meeting where the clock skips midnight", () => {
  it("ends on the last occupied day when it ends at the first instant of the skipped day", () => {
    const end = instant(Date.UTC(2026, 8, 6, 4));
    for (const precision of ["minute", "second"] as const) {
      expect(placedFor(end, precision)).toEqual([[[1320, 1440, false, false]], []]);
    }
  });

  it("keeps the part past the skip on the morning after when the end is one minute into it", () => {
    const end = instant(Date.UTC(2026, 8, 6, 4, 1));
    for (const precision of ["minute", "second"] as const) {
      expect(placedFor(end, precision)).toEqual([[[1320, 1440, false, true]], [[0, 61, true, false]]]);
    }
  });
});
