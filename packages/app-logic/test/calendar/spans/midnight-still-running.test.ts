import { describe, expect, it } from "vitest";
import { floating, intlZones, plainDate, wall, zoned, type EventTime } from "@ohmail/cal-core";
import { agendaDays, clockTime, daySpanOf, rowTime } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const ZONE = "UTC";
const item = (id: string, start: EventTime, end: EventTime) => ({ id, start, end });
const keyOf = (x: { id: string }) => x.id;

describe("a meeting that ends at midnight", () => {
  it("keeps its row on the day it ends on, with an end minute the clock can still reach", () => {
    const start = zoned(wall(2026, 12, 25, 21, 0), ZONE);
    const end = zoned(wall(2026, 12, 26, 0, 0), ZONE);
    expect(daySpanOf({ start, end }, ZONE, zones)).toEqual({
      first: "2026-12-25",
      last: "2026-12-25",
      allDay: false,
      startMinute: 1260,
      endMinute: 1440,
    });
    const { days } = agendaDays({
      from: "2026-12-25",
      days: 2,
      today: "2026-12-25",
      zone: ZONE,
      zones,
      keyOf,
      items: [item("until-midnight", start, end)],
    });
    /* Only the 25th holds a row: the 26th has none and is not today. */
    expect(days.map((d) => [d.day, d.rows.map((r) => [r.key, r.endMinute])])).toEqual([
      ["2026-12-25", [["until-midnight", 1440]]],
    ]);
    const row = days[0]!.rows[0]!;
    const got = rowTime(
      {
        day: "2026-12-25",
        allDay: row.allDay,
        startMinute: row.startMinute,
        endMinute: row.endMinute,
        first: row.first,
        lastDay: row.lastDay,
      },
      "2026-12-25",
      1320,
    );
    expect(got.now).toBe(true);
    expect(got.time).toEqual({ kind: "until", minute: 1440 });
    expect(clockTime(1440, "en")).toBe("00:00");
  });
  it("leaves a real next-day end, a midnight-equal span and a one-day date pair as they are", () => {
    const floatAt = (day: number, hour: number, minute: number) =>
      floating(wall(2026, 12, day, hour, minute));
    expect(daySpanOf({ start: floatAt(25, 21, 0), end: floatAt(26, 0, 15) }, ZONE, zones)).toEqual({
      first: "2026-12-25",
      last: "2026-12-26",
      allDay: false,
      startMinute: 1260,
      endMinute: 15,
    });
    expect(daySpanOf({ start: floatAt(25, 0, 0), end: floatAt(25, 0, 0) }, ZONE, zones)).toEqual({
      first: "2026-12-25",
      last: "2026-12-25",
      allDay: false,
      startMinute: 0,
      endMinute: 0,
    });
    expect(daySpanOf({ start: plainDate(2026, 12, 25), end: plainDate(2026, 12, 26) }, ZONE, zones)).toEqual({
      first: "2026-12-25",
      last: "2026-12-25",
      allDay: true,
      startMinute: null,
      endMinute: null,
    });
  });
});
