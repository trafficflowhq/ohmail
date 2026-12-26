/** When the clock jumps forward in the day, a free gap is counted in real minutes, not in wall-clock minutes. */
import { expect, it } from "vitest";
import { intlZones, plainDate, wall, zoned, type EventTime, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "Europe/Zurich";
const at = (d: number, h: number, mi: number): EventTime => zoned(wall(2026, 3, d, h, mi), zone);
const item = (id: string, start: EventTime, end: EventTime): GridItem => ({ id, start, end });

const model = (events: GridItem[], day: PlainDate) =>
  timeGridModel({
    events,
    days: [day],
    zone,
    zones,
    nowMs: 0,
    hourPx: 48,
    inView: null,
    picked: null,
    free: true,
  });

it("on the day the clock jumps forward, a free gap counts real minutes and one under an hour is not shown", () => {
  const morning = item("morning", at(29, 1, 0), at(29, 1, 45));
  const springDay = plainDate(2026, 3, 29);
  // 01:45 and 03:15 are only thirty real minutes apart: too short to show.
  expect(model([morning, item("afternoon", at(29, 3, 15), at(29, 5, 0))], springDay).days[0]!.free).toEqual(
    [],
  );
  // 01:45 to 04:00 is seventy-five real minutes: shown as such.
  expect(model([morning, item("afternoon", at(29, 4, 0), at(29, 5, 0))], springDay).days[0]!.free).toEqual([
    { at: 172.5, minutes: 75 },
  ]);
});

it("on an ordinary day the same gap keeps its wall-clock length", () => {
  const quiet = plainDate(2026, 3, 28);
  expect(
    model(
      [item("morning", at(28, 1, 0), at(28, 1, 45)), item("afternoon", at(28, 3, 15), at(28, 5, 0))],
      quiet,
    ).days[0]!.free,
  ).toEqual([{ at: 150, minutes: 90 }]);
});
