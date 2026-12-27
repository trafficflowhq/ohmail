/** A meeting that runs past the half minute leaves a gap too short for the free hour: it is not offered. */
import { expect, it } from "vitest";
import { instant, intlZones, plainDate, type EventTime, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "UTC";
const day: PlainDate = plainDate(2026, 12, 21);

const item = (id: string, start: EventTime, end: EventTime): GridItem => ({ id, start, end });
const at = (h: number, m: number, s = 0): EventTime => instant(Date.UTC(2026, 11, 21, h, m, s));

const build = (events: GridItem[], hiddenBusy?: GridItem[]) =>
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

it("a morning meeting running thirty seconds into the hour leaves no free stretch", () => {
  const morning = item("morning", at(8, 0), at(9, 0, 30));
  const later = item("later", at(10, 0), at(11, 0));
  const model = build([morning, later]);
  expect(model.days[0]!.free).toEqual([]);
  expect(model.days[0]!.blocks[0]!.item.id).toBe("morning");
  expect(model.days[0]!.blocks[0]!.to).toBe(540);
});

it("the same hidden meeting still closes the gap, and is not drawn", () => {
  const morning = item("morning", at(8, 0), at(9, 0, 30));
  const later = item("later", at(10, 0), at(11, 0));
  const model = build([later], [morning]);
  expect(model.days[0]!.free).toEqual([]);
  expect(model.days[0]!.blocks.map((b) => b.item.id)).toEqual(["later"]);
});

it("a meeting ending exactly on the hour still leaves its full free stretch", () => {
  const morning = item("morning", at(8, 0), at(9, 0));
  const later = item("later", at(10, 0), at(11, 0));
  expect(build([morning, later]).days[0]!.free).toEqual([{ at: 570, minutes: 60 }]);
});
