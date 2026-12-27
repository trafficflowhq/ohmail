import { describe, expect, it } from "vitest";
import { intlZones, wall, zoned, type EventTime } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const ZONE = "Europe/Zurich";
const at = (y: number, mo: number, d: number, h = 0): EventTime => zoned(wall(y, mo, d, h, 0), ZONE);
const ev = (id: string, title: string, start: EventTime) => ({
  id,
  start,
  end: start,
  text: [title],
});
const items = [ev("c", "Conference", at(2026, 11, 20, 10))];
const find = (q: string) =>
  searchEvents({
    query: q,
    items,
    keyOf: (x) => x.id,
    textOf: (x) => x.text,
    today: "2026-11-16",
    zone: ZONE,
    zones,
  });

describe("a typed prefix with a missing or extra letter", () => {
  it("a missing letter finds the meeting and says what it was read as", () => {
    const r = find("cofer");
    expect(r.hits.map((h) => h.key)).toEqual(["c"]);
    expect(r.readAs).toBe("confer");
  });
  it("an extra letter finds the meeting and says what it was read as", () => {
    const r = find("conffer");
    expect(r.hits.map((h) => h.key)).toEqual(["c"]);
    expect(r.readAs).toBe("confer");
  });
  it("a plain prefix still finds it and says nothing", () => {
    const r = find("conf");
    expect(r.hits.map((h) => h.key)).toEqual(["c"]);
    expect(r.readAs).toBe("");
  });
});
