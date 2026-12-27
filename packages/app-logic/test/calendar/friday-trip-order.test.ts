import { describe, expect, it } from "vitest";
import { plainDate } from "@ohmail/cal-core";
import { allDayLane } from "../../src/calendar/grid/all-day.js";

const day = (d: number) => plainDate(2026, 12, d);
const week = Array.from({ length: 7 }, (_, i) => day(21 + i));
const friday = [day(25)];
const holiday = { id: "a", start: day(25), end: day(26) };

describe("the earlier all-day trip keeps its first row", () => {
  it("a trip that began before the week shows first over a shorter holiday", () => {
    const trip = { id: "z", start: day(23), end: day(26) };
    for (const [days, expected] of [
      [
        week,
        [
          ["z", 0],
          ["a", 1],
        ],
      ],
      [
        friday,
        [
          ["z", 0],
          ["a", 1],
        ],
      ],
    ] as const) {
      expect(allDayLane([trip, holiday], days).pills.map((p) => [p.item.id, p.row])).toEqual(expected);
    }
    const z = allDayLane([trip, holiday], friday).pills.find((p) => p.item.id === "z")!;
    expect([z.first, z.last, z.before, z.after]).toEqual([0, 0, true, false]);
  });

  it("a trip that runs on past the week shows first over a holiday that starts the same day", () => {
    const trip = { id: "z", start: day(25), end: day(28) };
    for (const days of [week, friday]) {
      expect(allDayLane([trip, holiday], days).pills.map((p) => [p.item.id, p.row])).toEqual([
        ["z", 0],
        ["a", 1],
      ]);
    }
    const z = allDayLane([trip, holiday], friday).pills.find((p) => p.item.id === "z")!;
    expect([z.first, z.last, z.before, z.after]).toEqual([0, 0, false, true]);
  });

  it("a trip of the very same span as the holiday yields to the id", () => {
    const trip = { id: "z", start: day(25), end: day(26) };
    for (const days of [week, friday]) {
      const lane = allDayLane([trip, holiday], days);
      expect(lane.pills.map((p) => [p.item.id, p.row])).toEqual([
        ["a", 0],
        ["z", 1],
      ]);
      expect(lane.rows).toBe(2);
    }
  });
});
