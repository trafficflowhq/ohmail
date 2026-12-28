/** A hidden reminder with no length must not cut the free stretch between meetings. */
import { expect, it } from "vitest";
import { instant, intlZones, plainDate, type EventTime, type PlainDate } from "@ohmail/cal-core";
import { timeGridModel, type GridItem } from "../../src/calendar/grid/index.js";

const zones = intlZones();
const zone = "UTC";
const day: PlainDate = plainDate(2026, 12, 21);

const item = (id: string, start: EventTime, end: EventTime): GridItem => ({ id, start, end });
const at = (h: number, m: number): EventTime => instant(Date.UTC(2026, 11, 21, h, m));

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

it("a zero-length hidden reminder leaves the full free stretch and is not drawn", () => {
  const morning = item("morning", at(8, 0), at(9, 0));
  const later = item("later", at(10, 20), at(11, 0));
  const reminder = item("reminder", at(9, 20), at(9, 20));
  const model = build([morning, later], [reminder]);
  expect(model.days[0]!.free).toEqual([{ at: 580, minutes: 80 }]);
  expect(model.days[0]!.blocks.map((b) => b.item.id)).toEqual(["morning", "later"]);
});

it("a hidden reminder with real length still closes the gap", () => {
  const morning = item("morning", at(8, 0), at(9, 0));
  const later = item("later", at(10, 20), at(11, 0));
  const reminder = item("reminder", at(9, 20), at(9, 30));
  const model = build([morning, later], [reminder]);
  expect(model.days[0]!.free).toEqual([]);
  expect(model.days[0]!.blocks.map((b) => b.item.id)).toEqual(["morning", "later"]);
});
