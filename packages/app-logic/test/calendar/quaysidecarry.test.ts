import { describe, expect, it } from "vitest";
import { intlZones, instant, plainDate, type EventTime } from "@ohmail/cal-core";
import { placeDays } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const start = instant(Date.UTC(2026, 11, 27, 23));
const days = [plainDate(2026, 12, 27), plainDate(2026, 12, 28)];

/** The overnight meeting in UTC across the two days, each segment as from, to, before, after. */
function placedFor(end: EventTime, precision: "minute" | "second") {
  return placeDays([{ id: "late", start, end }], days, "UTC", zones, precision).timed.map((day) =>
    day.map((s) => [s.from, s.to, s.before, s.after]),
  );
}

describe("a late overnight meeting kept on the second day", () => {
  it("keeps the last half minute on the second day at second precision", () => {
    const end = instant(Date.UTC(2026, 11, 28, 0, 0, 30));
    expect(placedFor(end, "second")).toEqual([[[1380, 1440, false, true]], [[0, 0.5, true, false]]]);
  });

  it("keeps the second day with a continuation at the default precision", () => {
    const end = instant(Date.UTC(2026, 11, 28, 0, 0, 30));
    expect(placedFor(end, "minute")).toEqual([[[1380, 1440, false, true]], [[0, 0, true, false]]]);
  });

  it("ends the first day whole when the end is exactly midnight", () => {
    const end = instant(Date.UTC(2026, 11, 28, 0, 0, 0));
    for (const precision of ["minute", "second"] as const) {
      expect(placedFor(end, precision)).toEqual([[[1380, 1440, false, false]], []]);
    }
  });
});
