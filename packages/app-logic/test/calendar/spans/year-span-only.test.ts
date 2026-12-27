import { describe, expect, it, vi } from "vitest";
import { plainDate, wall, zoned } from "@ohmail/cal-core";
import { daySpanOf, yearMonths } from "../../../src/calendar/spans/index.js";

const ZONE = "Europe/Zurich";
const keyOf = (x: { id: string }) => x.id;
const meeting = {
  id: "meeting",
  start: zoned(wall(2026, 11, 16, 9), ZONE),
  end: zoned(wall(2026, 11, 16, 10), ZONE),
};
const trip = { id: "trip", start: plainDate(2026, 11, 13), end: plainDate(2026, 11, 18) };

describe("the year, built from the day rules alone", () => {
  it("places a meeting with the same work one day-rule call does", () => {
    const offsetAt = vi.fn(() => 3600000);
    const zones = { offsetAt };
    expect(daySpanOf(meeting, ZONE, zones)).not.toBeNull();
    const once = offsetAt.mock.calls.length;
    offsetAt.mockClear();
    const y = yearMonths({
      year: 2026,
      weekStart: 0,
      today: "2026-11-16",
      picked: null,
      zone: ZONE,
      zones,
      items: [meeting],
      keyOf,
    });
    expect(offsetAt.mock.calls.length).toBe(once);
    const day = y.months[10]!.days.find((d) => d.id === "2026-11-16")!;
    expect(day.count).toBe(1);
    expect(day.run).toBeNull();
  });

  it("counts a trip and its run beside a meeting on the day it covers", () => {
    const y = yearMonths({
      year: 2026,
      weekStart: 0,
      today: "2026-11-16",
      picked: null,
      zone: ZONE,
      zones: { offsetAt: () => 3600000 },
      items: [meeting, trip],
      keyOf,
    });
    const day = y.months[10]!.days.find((d) => d.id === "2026-11-16")!;
    expect(day.count).toBe(2);
    expect(day.run).toEqual({ key: "trip", first: true, last: false });
  });
});
