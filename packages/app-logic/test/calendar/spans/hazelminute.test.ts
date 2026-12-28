import { describe, expect, it } from "vitest";
import {
  floating,
  instantOf,
  instantOfFloating,
  intlZones,
  plainDate,
  wall,
  zoned,
  type EventTime,
  type ZoneSource,
} from "@ohmail/cal-core";
import { layItems } from "../../../src/calendar/spans/month.js";
import { dayNumberOf, daySpanOf } from "../../../src/calendar/spans/days.js";

const zones = intlZones();
const ZONE = "Europe/Zurich";
const UNKNOWN_ZONE = "Customized Time Zone";
type Thing = { id: string; start: EventTime; end: EventTime };

const at = (hour: number, minute: number, tz: string = ZONE): EventTime =>
  zoned(wall(2026, 11, 10, hour, minute), tz);

/** A source that counts every offset question and passes each one on unchanged. */
const countingSource = (inner: ZoneSource): { source: ZoneSource; calls: () => number } => {
  let calls = 0;
  return {
    source: {
      offsetAt(tzid, epochMs, left) {
        calls += 1;
        return inner.offsetAt(tzid, epochMs, left);
      },
    },
    calls: () => calls,
  };
};
const keyOf = (x: Thing) => x.id;

const meetings = ([8, 9, 10, 11] as const).map((hour) => ({
  id: `meeting-hour-${hour}`,
  start: at(hour, 0),
  end: at(hour, 45),
}));
describe("a busy day asks each start only once", () => {
  it("asks the zone seven times for each timed meeting", () => {
    const { source, calls } = countingSource(zones);
    const out = layItems(meetings, keyOf, ZONE, source);
    expect(out.unplaced).toBe(0);
    expect(out.laid).toHaveLength(meetings.length);
    expect(calls()).toBe(28);
  });

  it("asks the zone three times for a point asked as its own start and end", () => {
    const { source, calls } = countingSource(zones);
    const point = at(8, 0);
    const out = layItems([{ id: "point", start: point, end: point }], keyOf, ZONE, source);
    expect(out.laid).toHaveLength(1);
    expect(calls()).toBe(3);
  });

  it("lays floating, whole-day and unknown-zone rows as the old projection", () => {
    const items: Thing[] = [
      ...meetings,
      { id: "floating", start: floating(wall(2026, 11, 10, 8, 0)), end: floating(wall(2026, 11, 10, 8, 45)) },
      { id: "whole-day", start: plainDate(2026, 11, 10), end: plainDate(2026, 11, 11) },
      { id: "unknown", start: at(8, 0, UNKNOWN_ZONE), end: at(8, 45, UNKNOWN_ZONE) },
    ];
    const laid: unknown[] = [];
    let unplaced = 0;
    for (const item of items) {
      const s = daySpanOf(item, ZONE, zones);
      if (s === null) {
        unplaced++;
        continue;
      }
      const first = dayNumberOf(s.first)!;
      const last = dayNumberOf(s.last)!;
      const moment =
        item.start.kind === "floating"
          ? instantOfFloating(item.start, ZONE, zones)
          : item.start.kind === "date"
            ? null
            : instantOf(item.start, zones);
      laid.push({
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
    expect(layItems(items, keyOf, ZONE, zones)).toEqual({ laid, unplaced });
  });
});
