import { expect, it } from "vitest";
import { instant, intlZones, plainDate } from "@ohmail/cal-core";
import { placeDays, type GridItem } from "../../src/calendar/grid/place.js";

const zones = intlZones();

/** One shift on one day, placed in Europe/Zurich, as a single segment. */
function shiftOfDay(day: [number, number, number], fromIso: string, toIso: string) {
  const item: GridItem = {
    id: "Shift",
    start: instant(Date.parse(fromIso)),
    end: instant(Date.parse(toIso)),
  };
  const [y, mo, d] = day;
  const segments = placeDays([item], [plainDate(y, mo, d)], "Europe/Zurich", zones).timed[0]!;
  expect(segments).toHaveLength(1);
  return segments[0]!;
}

it("a night shift over the autumn change carries its true length of ninety minutes", () => {
  // 00:15Z is 02:15 summer time; 01:45Z is 02:45 winter time: the clock went back inside the shift.
  const shift = shiftOfDay([2026, 10, 25], "2026-10-25T00:15:00Z", "2026-10-25T01:45:00Z");
  expect(shift.from).toBe(135);
  expect(shift.to).toBe(165);
  expect(shift.fold).toEqual({ to: 165, minutes: 90 });
});

it("a shift over the spring change carries its true length of sixty minutes", () => {
  // 00:30Z is 01:30 winter time; 01:30Z is 03:30 summer time: the wall span holds an hour that passed once.
  const shift = shiftOfDay([2026, 3, 29], "2026-03-29T00:30:00Z", "2026-03-29T01:30:00Z");
  expect(shift.from).toBe(90);
  expect(shift.to).toBe(210);
  expect(shift.fold).toEqual({ to: 210, minutes: 60 });
});

it("a shift a day after the change stands at its wall hours without a fold", () => {
  const shift = shiftOfDay([2026, 10, 26], "2026-10-26T01:15:00Z", "2026-10-26T01:45:00Z");
  expect([shift.from, shift.to]).toEqual([135, 165]);
  expect(shift.fold).toBeUndefined();
});
