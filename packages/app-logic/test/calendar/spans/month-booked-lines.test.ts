import { describe, expect, it } from "vitest";
import { instant, intlZones, plainDate, type EventTime } from "@ohmail/cal-core";
import { monthWeeks, type MonthQuery } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const item = (id: string, start: EventTime, end: EventTime) => ({ id, start, end });
const base = (
  items: readonly ReturnType<typeof item>[],
  more: Partial<MonthQuery<ReturnType<typeof item>>> = {},
) =>
  monthWeeks({
    month: "2026-12",
    weekStart: 0,
    today: "2026-12-25",
    picked: null,
    zone: "UTC",
    zones,
    weekNumbers: false,
    items,
    keyOf: (x) => x.id,
    open: null,
    top: "2026-12-21",
    count: 1,
    ...more,
  });
const run = (id: string) => item(id, plainDate(2026, 12, 25), plainDate(2026, 12, 27));
const call = item("call", instant(Date.UTC(2026, 11, 25, 9)), instant(Date.UTC(2026, 11, 25, 10)));
const placed = (m: ReturnType<typeof base>) => m.weeks[0]!.pieces.map((p) => [p.key, p.from, p.to, p.row]);

describe("an opened timed event keeps a line among multi-day runs", () => {
  it("the open call takes the last line of its day and the runs left go to +N", () => {
    const m = base([run("oak"), run("elm"), run("ash"), run("pine"), call], { open: "call" });
    expect(placed(m)).toEqual([
      ["oak", 4, 5, 0],
      ["elm", 4, 5, 1],
      ["call", 4, 4, 2],
    ]);
    expect(m.weeks[0]!.days[4]!.day).toBe(25);
    expect(m.weeks[0]!.days[4]!.more).toBe(2);
    expect(m.weeks[0]!.days[5]!.day).toBe(26);
    expect(m.weeks[0]!.days[5]!.more).toBe(2);
  });
  it("on a narrow week too, the open call holds the last line", () => {
    const m = base([run("oak"), run("elm"), run("ash"), call], { open: "call", compact: true });
    expect(placed(m)).toEqual([
      ["oak", 4, 5, 0],
      ["elm", 4, 5, 1],
      ["call", 4, 4, 2],
    ]);
    expect(m.weeks[0]!.days[4]!.more).toBe(1);
    expect(m.weeks[0]!.days[5]!.more).toBe(1);
  });
  it("shut, the same week keeps its runs and counts the rest", () => {
    const m = base([run("oak"), run("elm"), run("ash"), run("pine"), call]);
    expect(placed(m)).toEqual([
      ["oak", 4, 5, 0],
      ["elm", 4, 5, 1],
      ["ash", 4, 5, 2],
    ]);
    expect(m.weeks[0]!.days[4]!.more).toBe(2);
    expect(m.weeks[0]!.days[5]!.more).toBe(1);
  });
});
