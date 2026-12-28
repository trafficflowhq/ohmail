import { describe, expect, it } from "vitest";
import { intlZones, parseRRule, recurrenceFor, wall, zoned } from "../src/index.js";

const zones = intlZones();
const start = zoned(wall(2026, 3, 22, 2, 30), "Europe/Zurich");

describe("a Sunday series whose skipped clock lands past the end of the week", () => {
  it("drops the day when the cutoff falls in the shifted minute", () => {
    const rule = parseRRule("FREQ=WEEKLY;BYDAY=SU;UNTIL=20260329T011500Z");
    expect(rule).not.toBeNull();
    expect(recurrenceFor(rule!, start, zones)).toMatchObject({
      range: { type: "endDate", endDate: "2026-03-28" },
    });
  });

  it("keeps the day at the exact resolved start", () => {
    const rule = parseRRule("FREQ=WEEKLY;BYDAY=SU;UNTIL=20260329T013000Z");
    expect(rule).not.toBeNull();
    expect(recurrenceFor(rule!, start, zones)).toMatchObject({
      range: { type: "endDate", endDate: "2026-03-29" },
    });
  });
});
