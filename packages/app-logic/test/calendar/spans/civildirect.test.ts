import { describe, expect, it, vi } from "vitest";
import { instant, intlZones, plainDate, wall, zoned, type EventTime } from "@ohmail/cal-core";
import * as days from "../../../src/calendar/spans/days.js";
import { layItems } from "../../../src/calendar/spans/month.js";

const zones = intlZones();
const ZONE = "UTC";
const UNKNOWN_ZONE = "Customized Time Zone";
type Thing = { id: string; start: EventTime; end: EventTime };
const keyOf = (x: Thing) => x.id;

const atUtc = (day: number, hour: number): EventTime => instant(Date.UTC(2026, 10, day, hour));

const items: Thing[] = [
  { id: "morning", start: atUtc(10, 9), end: atUtc(10, 11) },
  { id: "evening", start: atUtc(10, 19), end: atUtc(10, 21) },
  { id: "late", start: atUtc(10, 23), end: atUtc(11, 1) },
  { id: "whole-day", start: plainDate(2026, 11, 10), end: plainDate(2026, 11, 12) },
];

/** The former projection: day names printed, then counted back to numbers. Built before any spy. */
const former: unknown[] = (() => {
  const out: unknown[] = [];
  for (const item of items) {
    const s = days.daySpanOf(item, ZONE, zones);
    if (s === null) continue;
    const first = days.dayNumberOf(s.first)!;
    const last = days.dayNumberOf(s.last)!;
    const moment = item.start.kind === "date" ? null : item.start;
    out.push({
      orderMinute: moment === null ? first * 1440 + (s.startMinute ?? 0) : moment.epochMs / 60_000,
      key: item.id,
      item,
      a: first,
      z: last,
      first,
      last,
      run: s.allDay || last > first,
      minute: s.startMinute,
      endMinute: s.endMinute,
    });
  }
  return out;
})();

describe("laying items never prints and re-reads day names", () => {
  it("matches the former projection and asks no day name", () => {
    const spy = vi.spyOn(days, "dayNumberOf");
    try {
      expect(layItems(items, keyOf, ZONE, zones)).toEqual({ laid: former, unplaced: 0 });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("counts one unknown zone once and keeps the same rows", () => {
    const withUnknown: Thing[] = [
      ...items,
      {
        id: "unknown",
        start: zoned(wall(2026, 11, 10, 8, 0), UNKNOWN_ZONE),
        end: zoned(wall(2026, 11, 10, 9, 0), UNKNOWN_ZONE),
      },
    ];
    expect(layItems(withUnknown, keyOf, ZONE, zones)).toEqual({ laid: former, unplaced: 1 });
  });
});
