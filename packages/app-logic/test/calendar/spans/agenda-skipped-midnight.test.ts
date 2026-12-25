import { describe, expect, it } from "vitest";
import { instant, intlZones } from "@ohmail/cal-core";
import { daySpanOf, rowTime } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const ZONE = "America/Santiago";

describe("a meeting running past a skipped midnight", () => {
  it("keeps it running on the day before the gap until the day ends", () => {
    const start = instant(Date.parse("2026-09-06T02:00:00Z"));
    const end = instant(Date.parse("2026-09-06T04:00:00Z"));
    const span = daySpanOf({ start, end }, ZONE, zones);
    expect(span).toEqual({
      first: "2026-09-05",
      last: "2026-09-05",
      allDay: false,
      startMinute: 1320,
      endMinute: 1440,
    });
    const got = rowTime(
      {
        day: span!.first,
        allDay: span!.allDay,
        startMinute: span!.startMinute,
        endMinute: span!.endMinute,
        first: true,
        lastDay: span!.last,
      },
      span!.first,
      1380,
    );
    expect(got.now).toBe(true);
  });

  it("keeps a real next-day end as its own minute", () => {
    const start = instant(Date.parse("2026-09-06T02:00:00Z"));
    const end = instant(Date.parse("2026-09-06T04:01:00Z"));
    expect(daySpanOf({ start, end }, ZONE, zones)).toEqual({
      first: "2026-09-05",
      last: "2026-09-06",
      allDay: false,
      startMinute: 1320,
      endMinute: 61,
    });
  });
});
