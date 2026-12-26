/** When the clock falls back, a free gap holds more real minutes than the wall clock says. */
import { expect, it } from "vitest";
import { intlZones, plainDate, wall, zoned, type EventTime, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "Europe/Zurich";
const at = (d: number, h: number, mi: number): EventTime => zoned(wall(2026, 10, d, h, mi), zone);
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

const autumnDay = plainDate(2026, 10, 25);

it("on the day the clock falls back, a free gap counts the longer real length", () => {
  // 01:45 to 03:15 is ninety wall-clock minutes but a hundred and fifty real ones.
  expect(
    model(
      [item("morning", at(25, 1, 0), at(25, 1, 45)), item("afternoon", at(25, 3, 15), at(25, 5, 0))],
      autumnDay,
    ).days[0]!.free,
  ).toEqual([{ at: 150, minutes: 150 }]);
});

it("an endpoint in the repeated hour keeps the wall length: the gap alone cannot say which reading it was", () => {
  expect(
    model(
      [item("morning", at(25, 1, 0), at(25, 2, 0)), item("afternoon", at(25, 3, 15), at(25, 5, 0))],
      autumnDay,
    ).days[0]!.free,
  ).toEqual([{ at: 157.5, minutes: 75 }]);
});
