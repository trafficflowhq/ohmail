import { describe, expect, it } from "vitest";
import { instant, intlZones, type ZoneSource } from "@ohmail/cal-core";
import { daySpanOf } from "../../../src/calendar/spans/index.js";

const base = intlZones();
const READER = "Europe/Zurich";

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

describe("a point places each start on its day once", () => {
  it("places one moment asked as both start and end with a single offset question", () => {
    const { source, calls } = countingSource(base);
    const point = instant(Date.UTC(2026, 0, 1, 23));
    const span = daySpanOf({ start: point, end: point }, READER, source);
    expect(calls()).toBe(1);
    expect(span).toEqual({
      first: "2026-01-02",
      last: "2026-01-02",
      allDay: false,
      startMinute: 0,
      endMinute: 0,
    });
  });

  it("keeps the day and the whole end for a separate start before the same moment", () => {
    const { source } = countingSource(base);
    const point = instant(Date.UTC(2026, 0, 1, 23));
    const span = daySpanOf({ start: instant(Date.UTC(2026, 0, 1, 22)), end: point }, READER, source);
    expect(span).toEqual({
      first: "2026-01-01",
      last: "2026-01-01",
      allDay: false,
      startMinute: 1380,
      endMinute: 1440,
    });
  });
});
