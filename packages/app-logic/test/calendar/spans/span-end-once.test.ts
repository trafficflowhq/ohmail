import { describe, expect, it } from "vitest";
import { intlZones, instant, wall, zoned, type ZoneSource } from "@ohmail/cal-core";
import { daySpanOf } from "../../../src/calendar/spans/index.js";

const base = intlZones();
const READER = "Europe/London";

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

describe("the end of a zoned span is resolved once", () => {
  it("asks the zone for the morning meeting exactly seven times", () => {
    const { source, calls } = countingSource(base);
    const span = daySpanOf(
      {
        start: zoned(wall(2026, 1, 1, 8, 0), "Europe/Zurich"),
        end: zoned(wall(2026, 1, 1, 9, 0), "Europe/Zurich"),
      },
      READER,
      source,
    );
    expect(calls()).toBe(7);
    expect(span).toEqual({
      first: "2026-01-01",
      last: "2026-01-01",
      allDay: false,
      startMinute: 420,
      endMinute: 480,
    });
  });

  it("places a morning and a late-evening appointment the same as the same pair as moments", () => {
    for (const [day, hour] of [
      [1, 8],
      [2, 23],
    ] as const) {
      const end =
        hour + 1 === 24
          ? zoned(wall(2026, 1, day + 1, 0, 0), "Europe/Zurich")
          : zoned(wall(2026, 1, day, hour + 1, 0), "Europe/Zurich");
      const placed = daySpanOf(
        { start: zoned(wall(2026, 1, day, hour, 0), "Europe/Zurich"), end },
        READER,
        base,
      );
      const asMoments = daySpanOf(
        { start: instant(Date.UTC(2026, 0, day, hour - 1)), end: instant(Date.UTC(2026, 0, day, hour)) },
        READER,
        base,
      );
      expect(placed).toEqual(asMoments);
      expect(placed).not.toBeNull();
    }
  });
});
