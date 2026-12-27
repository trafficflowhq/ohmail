/** A free gap that ends on a half minute counts its real length across a clock change. */
import { expect, it } from "vitest";
import { floating, intlZones, plainDate, wall, type EventTime, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "Europe/Zurich";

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

/** From 01:45:30 to 03:15:30: ninety wall-clock minutes, but the clock change between them adds or takes an hour. */
const gapAroundTheChange = (day: PlainDate) =>
  model(
    [
      item(
        "morning",
        floating(wall(day.year, day.month, day.day, 1, 0, 0)),
        floating(wall(day.year, day.month, day.day, 1, 45, 30)),
      ),
      item(
        "afternoon",
        floating(wall(day.year, day.month, day.day, 3, 15, 30)),
        floating(wall(day.year, day.month, day.day, 4, 0, 0)),
      ),
    ],
    day,
  );

it("on the spring day the shorter real gap holds too little to be shown", () => {
  // 01:45:30 to 03:15:30 skips the missing hour: only thirty real minutes are free.
  expect(gapAroundTheChange(plainDate(2026, 3, 29)).days[0]!.free).toEqual([]);
});

it("on the autumn day the gap counts the longer real length", () => {
  // The repeated hour makes it a hundred and fifty real minutes.
  expect(gapAroundTheChange(plainDate(2026, 10, 25)).days[0]!.free).toEqual([{ at: 150.5, minutes: 150 }]);
});

it("on an ordinary day after the change the wall length stands", () => {
  expect(gapAroundTheChange(plainDate(2026, 10, 26)).days[0]!.free).toEqual([{ at: 150.5, minutes: 90 }]);
});
