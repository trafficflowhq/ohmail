import { describe, expect, it, vi } from "vitest";
import { calendarSpanVictims } from "../src/engine/calendar-span.js";

/**
 * When every row is held (or graced) and all fit under the ceiling, there is nothing to rank and
 * nothing to evict: the pass answers immediately, without sorting.
 */

const NOW = Date.parse("2026-12-27T00:00:00.000Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const day = (n: number): string => new Date(NOW + n * DAY).toISOString();
const hourAfter = (at: string): string => new Date(Date.parse(at) + HOUR).toISOString();

const START_DAYS = { far: 6, near: 1, mid: 3 } as const;

/** Plain rows (no series) laid out in the given order. */
function rowsIn(order: ReadonlyArray<keyof typeof START_DAYS>) {
  return order.map((id) => ({
    id,
    seq: 1,
    entity: { startsAt: day(START_DAYS[id]), endsAt: hourAfter(day(START_DAYS[id])) },
  }));
}

describe("when the whole calendar fits on device", () => {
  it("answers with no ranking pass at all when every row is held and fits", () => {
    const spy = vi.spyOn(Array.prototype, "sort");
    let calls: number;
    let result: Array<{ type: "calendar_event"; id: string }>;
    try {
      result = calendarSpanVictims(
        rowsIn(["far", "near", "mid"]), NOW, { daysBack: 10, daysAhead: 10, maxRows: 3 }, [],
      );
      calls = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(0);
    expect(result).toEqual([]);
  });

  it("still ranks and evicts the farthest row when the rows do not all fit", () => {
    expect(calendarSpanVictims(
      rowsIn(["far", "near", "mid"]), NOW, { daysBack: 10, daysAhead: 10, maxRows: 2 }, [],
    )).toEqual([{ type: "calendar_event", id: "far" }]);
  });

  it("still evicts a row outside the span even when the rows fit", () => {
    expect(calendarSpanVictims(
      rowsIn(["far", "near", "mid"]), NOW, { daysBack: 10, daysAhead: 4, maxRows: 3 }, [],
    )).toEqual([{ type: "calendar_event", id: "far" }]);
  });
});