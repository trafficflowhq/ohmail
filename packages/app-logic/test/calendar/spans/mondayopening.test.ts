import { describe, expect, it } from "vitest";
import { instant, intlZones, plainDate, type EventTime } from "@ohmail/cal-core";
import { monthWeeks, type MonthQuery } from "../../../src/calendar/spans/month.js";

const zones = intlZones();
const item = (id: string, start: EventTime, end: EventTime) => ({ id, start, end });
const base = (
  items: readonly ReturnType<typeof item>[],
  more: Partial<MonthQuery<ReturnType<typeof item>>> = {},
) =>
  monthWeeks({
    month: "2026-11",
    weekStart: 0,
    today: "2026-11-18",
    picked: null,
    zone: "UTC",
    zones,
    weekNumbers: false,
    items,
    keyOf: (x) => x.id,
    open: null,
    top: "2026-11-16",
    count: 1,
    ...more,
  });
const spread = (id: string) => item(id, plainDate(2026, 11, 16), plainDate(2026, 11, 18));
const single = (id: string) => item(id, plainDate(2026, 11, 16), plainDate(2026, 11, 17));
const x = item("x", instant(Date.UTC(2026, 10, 17, 9)), instant(Date.UTC(2026, 10, 17, 10)));
const y = item("y", instant(Date.UTC(2026, 10, 17, 11)), instant(Date.UTC(2026, 10, 17, 12)));
const placed = (m: ReturnType<typeof base>) => m.weeks[0]!.pieces.map((p) => [p.key, p.row]);

describe("a crowded Monday opens up when a call frees a line", () => {
  it("the open call pulls the crowded Monday's one-day run up into the freed line", () => {
    const m = base([spread("a"), spread("b"), spread("c"), single("d"), single("e"), x, y], {
      open: "y",
    });
    expect(placed(m)).toEqual([
      ["a", 0],
      ["b", 1],
      ["d", 2],
      ["y", 2],
    ]);
    const pieces = m.weeks[0]!.pieces;
    expect(pieces.find((p) => p.key === "d")!.from).toBe(0);
    expect(pieces.find((p) => p.key === "y")!.from).toBe(1);
    expect(m.weeks[0]!.days[0]!.day).toBe(16);
    expect(m.weeks[0]!.days[0]!.more).toBe(2);
    expect(m.weeks[0]!.days[1]!.day).toBe(17);
    expect(m.weeks[0]!.days[1]!.more).toBe(2);
  });
  it("shut, the crowded Monday shows three and the rest go to the count", () => {
    const m = base([spread("a"), spread("b"), spread("c"), single("d"), single("e"), x, y]);
    expect(placed(m)).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
    expect(m.weeks[0]!.days[0]!.day).toBe(16);
    expect(m.weeks[0]!.days[0]!.more).toBe(2);
    expect(m.weeks[0]!.days[1]!.day).toBe(17);
    expect(m.weeks[0]!.days[1]!.more).toBe(2);
  });
});
