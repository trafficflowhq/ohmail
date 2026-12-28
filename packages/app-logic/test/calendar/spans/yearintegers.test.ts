import { describe, expect, it, vi } from "vitest";
import { instant, plainDate } from "@ohmail/cal-core";
import { yearMonths } from "../../../src/calendar/spans/year.js";
import { dayNumberOf, daySpanOf } from "../../../src/calendar/spans/days.js";

vi.mock("../../../src/calendar/spans/days.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/calendar/spans/days.js")>();
  return { ...real, dayNumberOf: vi.fn(real.dayNumberOf) };
});

const ZONE = "Europe/Zurich";
const keyOf = (x: { id: string }) => x.id;
const trip = { id: "trip", start: plainDate(2026, 11, 13), end: plainDate(2026, 11, 18) };

describe("a busy year counts without parsing each meeting's days twice", () => {
  it("counts a year of one-hour meetings with twelve day parses", () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({
      id: String(i),
      start: instant(Date.UTC(2026, 0, 1 + (i % 365), 8 + (i % 12), (i % 4) * 15)),
      end: instant(Date.UTC(2026, 0, 1 + (i % 365), 8 + (i % 12), (i % 4) * 15) + 3_600_000),
    }));
    const counter = vi.mocked(dayNumberOf);
    counter.mockClear();
    const y = yearMonths({
      year: 2026,
      weekStart: 0,
      today: "2026-01-01",
      picked: null,
      zone: "UTC",
      zones: { offsetAt: () => 0 },
      items,
      keyOf,
    });
    expect(counter.mock.calls.length).toBe(12);
    expect(y.unplaced).toBe(0);
    const days = y.months.flatMap((m) => m.days.filter((d) => !d.outside));
    expect(days).toHaveLength(365);
    days.forEach((d, index) => {
      expect(d.count).toBe(13 + Number(index < 255));
      expect(d.busy).toBe(true);
      expect(d.run).toBeNull();
    });
  });

  it("still places a trip and its run as before", () => {
    const y = yearMonths({
      year: 2026,
      weekStart: 0,
      today: "2026-11-16",
      picked: null,
      zone: ZONE,
      zones: { offsetAt: () => 3600000 },
      items: [trip],
      keyOf,
    });
    const november = y.months[10]!.days.filter((d) => d.busy).map((d) => d.id);
    expect(november).toEqual(["2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17"]);
    expect(y.months[10]!.days.find((d) => d.id === "2026-11-16")!.run).toEqual({
      key: "trip",
      first: true,
      last: false,
    });
    const span = daySpanOf(trip, ZONE, { offsetAt: () => 3600000 });
    expect(span?.first).toBe("2026-11-13");
    expect(span?.last).toBe("2026-11-17");
  });
});
