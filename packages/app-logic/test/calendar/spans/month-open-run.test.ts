import { describe, expect, it } from "vitest";
import { intlZones, plainDate, type EventTime } from "@ohmail/cal-core";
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
const keys = ["oak", "elm", "ash", "pine", "fir"];
const wholeDay = (end: number): ReturnType<typeof item>[] =>
  keys.map((id) => item(id, plainDate(2026, 12, 25), plainDate(2026, 12, end)));

describe("an opened whole day keeps its line", () => {
  it("the open run stands on the last shown line and the rest go to +N", () => {
    const m = base(wholeDay(26), { open: "fir" });
    const week = m.weeks[0]!;
    expect(week.days[4]!.day).toBe(25);
    expect(week.pieces.map((p) => [p.key, p.from, p.to, p.row])).toEqual([
      ["oak", 4, 4, 0],
      ["elm", 4, 4, 1],
      ["fir", 4, 4, 2],
    ]);
    expect(week.days[4]!.more).toBe(2);
  });
  it("shut, or already in sight, it stands where it stood", () => {
    for (const open of [null, "elm"]) {
      const m = base(wholeDay(26), { open });
      expect(m.weeks[0]!.pieces.map((p) => p.key)).toEqual(["oak", "elm", "ash"]);
      expect(m.weeks[0]!.days[4]!.more).toBe(2);
    }
  });
  it("a run over the weekend is shown once, with each day's own count", () => {
    const m = base(wholeDay(27), { open: "fir" });
    const week = m.weeks[0]!;
    expect(week.pieces.map((p) => [p.key, p.from, p.to, p.row])).toEqual([
      ["oak", 4, 5, 0],
      ["elm", 4, 5, 1],
      ["fir", 4, 5, 2],
    ]);
    expect(new Set(week.pieces.map((p) => p.row)).size).toBe(3);
    expect(week.days[4]!.day).toBe(25);
    expect(week.days[4]!.more).toBe(2);
    expect(week.days[5]!.day).toBe(26);
    expect(week.days[5]!.more).toBe(2);
  });
  it("on a narrow week the fourth whole day keeps the open line with one more", () => {
    const four = keys.slice(0, 4).map((id) => item(id, plainDate(2026, 12, 25), plainDate(2026, 12, 27)));
    const m = base(four, { open: "pine", compact: true });
    expect(m.weeks[0]!.pieces.map((p) => p.key)).toEqual(["oak", "elm", "pine"]);
    expect(m.weeks[0]!.days[4]!.more).toBe(1);
    expect(m.weeks[0]!.days[5]!.more).toBe(1);
  });
});
