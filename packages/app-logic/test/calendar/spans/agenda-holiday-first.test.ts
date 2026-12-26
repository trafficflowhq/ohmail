import { describe, expect, it } from "vitest";
import { floating, intlZones, plainDate, wall } from "@ohmail/cal-core";
import { agendaDays } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const at = (d: number, h: number, mi = 0) => floating(wall(2026, 11, d, h, mi));
const item = (id: string, start: ReturnType<typeof floating>, end: ReturnType<typeof floating>) => ({
  id,
  start,
  end,
});
const keyOf = (x: { id: string }) => x.id;

describe("the agenda, whole days ahead of the night", () => {
  it("a whole day stands before a trip that ends in the morning of the same day", () => {
    const { days } = agendaDays({
      from: "2026-11-20",
      days: 1,
      today: "2026-11-20",
      zone: "UTC",
      zones,
      keyOf,
      items: [
        item("trip", at(19, 22), at(20, 7)),
        item("holiday", plainDate(2026, 11, 20), plainDate(2026, 11, 21)),
        item("call", at(20, 9), at(20, 10)),
      ],
    });
    const rows = days[0]!.rows;
    expect(rows.map((r) => r.key)).toEqual(["holiday", "trip", "call"]);
    const trip = rows.find((r) => r.key === "trip")!;
    expect(trip.startMinute).toBeNull();
    expect(trip.endMinute).toBe(420);
  });
  it("timed rows still sort by their hour whatever the input order", () => {
    const { days } = agendaDays({
      from: "2026-11-20",
      days: 1,
      today: "2026-11-20",
      zone: "UTC",
      zones,
      keyOf,
      items: [item("late", at(20, 10), at(20, 11)), item("early", at(20, 9), at(20, 10))],
    });
    expect(days[0]!.rows.map((r) => r.key)).toEqual(["early", "late"]);
  });
});
