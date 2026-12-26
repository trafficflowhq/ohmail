/** A short wall-clock gap that a half-hour clock change stretches past an hour keeps its real length. */
import { expect, it } from "vitest";
import { intlZones, plainDate, wall, zoned, type EventTime, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "Australia/Lord_Howe";
const at = (d: number, h: number, mi: number): EventTime => zoned(wall(2026, 4, d, h, mi), zone);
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

const springDay = plainDate(2026, 4, 5);
const ordinaryDay = plainDate(2026, 4, 6);

it("on the day the clock springs forward, a wall 45-minute gap holds 75 real minutes", () => {
  expect(
    model([item("night", at(5, 0, 30), at(5, 1, 15)), item("morning", at(5, 2, 0), at(5, 3, 0))], springDay)
      .days[0]!.free,
  ).toEqual([{ at: 97.5, minutes: 75 }]);
});

it("the same times on an ordinary day stay a wall 45-minute gap and are dropped", () => {
  expect(
    model([item("night", at(6, 0, 30), at(6, 1, 15)), item("morning", at(6, 2, 0), at(6, 3, 0))], ordinaryDay)
      .days[0]!.free,
  ).toEqual([]);
});
