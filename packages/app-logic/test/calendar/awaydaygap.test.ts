/** A hidden all-day absence covers the free hours of the days it stands on, in the day and the week alike. */
import { expect, it } from "vitest";
import { instant, intlZones, plainDate, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "UTC";
const day: PlainDate = plainDate(2026, 11, 19);

const timed = (id: string, h: number): GridItem => ({
  id,
  start: instant(Date.UTC(2026, 10, 19, h)),
  end: instant(Date.UTC(2026, 10, 19, h + 1)),
});
const events = [timed("A", 9), timed("B", 12)];

const build = (hiddenBusy?: GridItem[]) =>
  timeGridModel({
    events,
    hiddenBusy,
    days: [day],
    zone,
    zones,
    nowMs: 0,
    hourPx: 48,
    inView: null,
    picked: null,
    free: true,
  });

const away = (endDay: number): GridItem => ({
  id: "away",
  start: plainDate(2026, 11, 18),
  end: plainDate(2026, 11, endDay),
});

it("a hidden all-day absence covering the day leaves no free hours and is not drawn", () => {
  const model = build([away(20)]);
  expect(model.days[0]!.free).toEqual([]);
  expect(model.days[0]!.blocks.map((b) => b.item.id)).toEqual(["A", "B"]);
  expect(model.lane.pills).toEqual([]);
});

it("an absence ending before the day, written exclusive, still leaves the free hours", () => {
  const model = build([away(19)]);
  expect(model.days[0]!.free).toEqual([{ at: 660, minutes: 120 }]);
  expect(model.days[0]!.blocks.map((b) => b.item.id)).toEqual(["A", "B"]);
});
