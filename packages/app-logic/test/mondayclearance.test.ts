import { describe, expect, it } from "vitest";
import { instant, intlZones, plainDate, type EventTime } from "@ohmail/cal-core";
import { monthWeeks, type MonthQuery } from "../src/calendar/spans/month.js";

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
const twoDays = (id: string) => item(id, plainDate(2026, 11, 16), plainDate(2026, 11, 18));
const oneDay = (id: string) => item(id, plainDate(2026, 11, 16), plainDate(2026, 11, 17));
const x = item("x", instant(Date.UTC(2026, 10, 17, 9)), instant(Date.UTC(2026, 10, 17, 10)));
const y = item("y", instant(Date.UTC(2026, 10, 17, 11)), instant(Date.UTC(2026, 10, 17, 12)));
const placed = (m: ReturnType<typeof base>) => m.weeks[0]!.pieces.map((p) => [p.key, p.row]);

describe("a reservation keeps the single-column runs clickable", () => {
  it("the open call on the short day pulls the one-day run up into the freed line", () => {
    const m = base([twoDays("a"), twoDays("b"), twoDays("c"), oneDay("d"), x, y], {
      open: "y",
    });
    expect(placed(m)).toEqual([
      ["a", 0],
      ["b", 1],
      ["d", 2],
      ["y", 2],
    ]);
    expect(m.weeks[0]!.pieces.find((p) => p.key === "y")!.from).toBe(1);
    expect(m.weeks[0]!.days[0]!.day).toBe(16);
    expect(m.weeks[0]!.days[0]!.more).toBe(1);
    expect(m.weeks[0]!.days[1]!.day).toBe(17);
    expect(m.weeks[0]!.days[1]!.more).toBe(2);
  });
  it("shut, the same week keeps every run on its own line", () => {
    const m = base([twoDays("a"), twoDays("b"), twoDays("c"), oneDay("d"), x, y]);
    expect(placed(m)).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 3],
    ]);
    expect(m.weeks[0]!.days[0]!.more).toBe(0);
    expect(m.weeks[0]!.days[1]!.more).toBe(2);
  });
});
