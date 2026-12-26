import { describe, expect, it } from "vitest";
import { intlZones, wall, zoned, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/search.js";

const zones = intlZones();
const ZONE = "Europe/Zurich";
const at = (y: number, mo: number, d: number, h = 0): EventTime => zoned(wall(y, mo, d, h, 0), ZONE);
const ev = (id: string, title: string, start: EventTime) => ({
  id,
  start,
  end: start,
  text: [title],
});
// Two Tech check meetings a day, one at nine and one at five, on three days around today.
const items = [15, 16, 17].flatMap((day) =>
  [9, 17].map((hour) => ev(`${day}-${hour}`, "Tech check", at(2026, 11, day, hour))),
);
const find = (query: string, today: string, date?: string) =>
  searchEvents({
    query,
    date,
    items,
    keyOf: (x) => x.id,
    textOf: (x) => x.text,
    today,
    zone: ZONE,
    zones,
  });

describe("the latest meeting first among past text matches", () => {
  it("puts the afternoon meeting before the morning one on a day that has passed", () => {
    expect(find("tech", "2026-11-16").hits.map((h) => h.key)).toEqual([
      "16-9",
      "16-17",
      "17-9",
      "17-17",
      "15-17",
      "15-9",
    ]);
  });
  it("orders every past day, newest day first and latest meeting first within it", () => {
    expect(find("tech", "2026-11-18").hits.map((h) => h.key)).toEqual([
      "17-17",
      "17-9",
      "16-17",
      "16-9",
      "15-17",
      "15-9",
    ]);
  });
  it("keeps the morning order for what a date query selects on its day", () => {
    expect(find("2026-11-15", "2026-11-18", "2026-11-15").hits.map((h) => h.key)).toEqual(["15-9", "15-17"]);
  });
});
