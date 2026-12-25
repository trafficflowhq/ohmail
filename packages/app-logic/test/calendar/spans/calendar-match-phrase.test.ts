import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { searchEvents } from "../../../src/calendar/spans/index.js";

const zones = intlZones();

const day = { kind: "date" as const, year: 2026, month: 11, day: 20 };
const ev = (id: string) => ({ id, start: day, end: day });

const find = (items: ReturnType<typeof ev>[]) =>
  searchEvents({
    query: "team room",
    items,
    keyOf: (x) => x.id,
    textOf: (x) => [x.id],
    today: "2026-11-20",
    zone: "UTC",
    zones,
  });

describe("a correction across several events", () => {
  it("keeps both hits and reports no reading when the events disagree", () => {
    const boom = ev("Team boom");
    const teal = ev("Teal room");
    const first = find([boom, teal]);
    expect(first.hits.map((h) => h.key)).toEqual(["Team boom", "Teal room"]);
    expect(first.readAs).toBe("");
    const second = find([teal, boom]);
    expect(second.hits.map((h) => h.key)).toEqual(["Teal room", "Team boom"]);
    expect(second.readAs).toBe("");
  });

  it("still reports the reading for one event alone", () => {
    const lone = find([ev("Teal room")]);
    expect(lone.hits.map((h) => h.key)).toEqual(["Teal room"]);
    expect(lone.readAs).toBe("teal room");
  });
});
