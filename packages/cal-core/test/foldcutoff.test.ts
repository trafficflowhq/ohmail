import { describe, expect, it } from "vitest";
import { recurrenceFor } from "../src/recur/reviewed-series.js";
import { parseRRule } from "../src/recur/rrule.js";
import { intlZones } from "../src/time/zones.js";
import { wall, zoned } from "../src/time/types.js";

const zones = intlZones();
const start = zoned(wall(2026, 10, 18, 2, 30), "Europe/Zurich");

describe("a cutoff that lands where the clock repeats an hour", () => {
  it("keeps the meeting day when the cutoff passes the morning reading", () => {
    const rule = parseRRule("FREQ=WEEKLY;UNTIL=20261025T011500Z");
    expect(rule).not.toBeNull();
    expect(recurrenceFor(rule!, start, zones)).toMatchObject({
      range: { type: "endDate", endDate: "2026-10-25" },
    });
  });

  it("still drops the day when the cutoff is before the morning reading", () => {
    const rule = parseRRule("FREQ=WEEKLY;UNTIL=20261025T001500Z");
    expect(rule).not.toBeNull();
    expect(recurrenceFor(rule!, start, zones)).toMatchObject({
      range: { type: "endDate", endDate: "2026-10-24" },
    });
  });
});
