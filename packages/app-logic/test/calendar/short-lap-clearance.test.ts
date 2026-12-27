import { describe, expect, it } from "vitest";
import { instant } from "@ohmail/cal-core";
import { laneLimits, lanesOf } from "../../src/calendar/grid/lanes.js";
import type { GridItem, Segment } from "../../src/calendar/grid/place.js";

const seg = (id: string, from: number, to: number): Segment<GridItem> => ({
  item: { id, start: instant(from), end: instant(to) },
  from,
  to,
  before: false,
  after: false,
});

describe("a short block and the appointment after it", () => {
  it("the drawn foot of a short block ends beside a following start: the following one stands beside it, not alone", () => {
    const out = lanesOf(
      [seg("early", 540, 600), seg("short", 595, 600), seg("next", 600, 660)],
      laneLimits(60),
    );
    expect(out.map((l) => [l.column, l.columns, l.lap, l.room])).toEqual([
      [0, 2, false, null],
      [1, 2, false, null],
      [0, 2, false, null],
    ]);
    // The drawn foot is private; the times handed back stay the event's own.
    expect(out.map((l) => l.to)).toEqual([600, 600, 660]);
  });

  it("a following start past the drawn foot keeps the lap and the room above it", () => {
    const out = lanesOf(
      [seg("early", 540, 600), seg("short", 595, 600), seg("next", 619, 660)],
      laneLimits(60),
    );
    expect(out[0]!.room).toBe(55);
    expect(out[1]!.lap).toBe(true);
    expect(out[2]!.columns).toBe(1);
  });
});
