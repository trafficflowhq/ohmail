import { describe, expect, it } from "vitest";
import { plainDate } from "@ohmail/cal-core";
import { allDayLane } from "../../src/calendar/grid/all-day.js";

describe("a trip into next week walks each week it covers", () => {
  it.each(Array.from({ length: 24 }, (_, i) => ({ seed: i + 1 })))("seeds $seed", ({ seed }) => {
    let x = seed;
    const draw = (n: number) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return (x >>> 8) % n;
    };
    const day = (d: number) => plainDate(2026, 11, d);
    const daysOf = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => day(from + i));

    // The reference: integer days, the end left out as a calendar writes it.
    const refs: { id: string; start: number; end: number }[] = [
      [8, 10],
      [14, 16],
      [15, 19],
      [16, 17],
    ].map(([start, end], index) => ({ id: String(index), start: start!, end: end! }));
    for (let index = 4; index < 16; index++) {
      const start = 6 + draw(16);
      refs.push({ id: String(index), start, end: start + 1 + draw(6) });
    }
    const items = refs.map((r) => ({ id: r.id, start: day(r.start), end: day(r.end) }));
    const byId = new Map(refs.map((r) => [r.id, r]));

    const weekOne = allDayLane(items, daysOf(9, 15));
    const weekTwo = allDayLane(items, daysOf(16, 22));
    const weekReversed = allDayLane([...items].reverse(), daysOf(9, 15));

    for (const [week, first] of [
      [weekOne, 9],
      [weekTwo, 16],
    ] as const) {
      for (let i = 0; i < 7; i++) {
        const d = first + i;
        const standing = week.pills.filter((p) => p.first <= i && i <= p.last);
        const shown = standing.map((p) => p.item.id).sort();
        const expected = refs
          .filter((r) => r.start <= d && d < r.end)
          .map((r) => r.id)
          .sort();
        expect(shown, "day " + d).toEqual(expected);
        // Pills standing on one day take different rows.
        const rows = standing.map((p) => p.row);
        expect(new Set(rows).size).toBe(rows.length);
      }
      let busiest = 0;
      for (let d = first; d <= first + 6; d++) {
        const count = refs.filter((r) => r.start <= d && d < r.end).length;
        busiest = Math.max(busiest, count);
      }
      expect(week.rows).toBe(busiest);
      for (const p of week.pills) {
        const r = byId.get(p.item.id)!;
        expect(p.before).toBe(r.start < first);
        expect(p.after).toBe(r.end > first + 7);
      }
    }

    // Handing the same items in the other order changes nothing, row included.
    const outline = (pills: typeof weekOne.pills) =>
      [...pills]
        .sort((p, q) => (p.item.id < q.item.id ? -1 : 1))
        .map((p) => ({
          id: p.item.id,
          first: p.first,
          last: p.last,
          row: p.row,
          before: p.before,
          after: p.after,
        }));
    expect(outline(weekReversed.pills)).toEqual(outline(weekOne.pills));
  });
});
