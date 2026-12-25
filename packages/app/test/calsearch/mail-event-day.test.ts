import { describe, expect, it } from "vitest";
import { readerZones, type ViewEvent } from "@ohmail/app-logic/calendar";
import { findCalendarEvents } from "../../src/calsearch/find.js";

/** Two all-day events: the lunch one on the day after today, the gathering one two days later. */
const events = [
  {
    id: "a",
    title: "Lunch on the roof",
    people: [],
    start: { kind: "date", year: 2026, month: 12, day: 25 },
    end: { kind: "date", year: 2026, month: 12, day: 26 },
  },
  {
    id: "b",
    title: "Friday gathering",
    people: [],
    start: { kind: "date", year: 2026, month: 12, day: 27 },
    end: { kind: "date", year: 2026, month: 12, day: 28 },
  },
] as unknown as ViewEvent[];

const today = "2026-12-24";
const zones = readerZones();

function keys(query: string) {
  return findCalendarEvents(query, events, today, "UTC", zones).hits.map((h) => h.key);
}

describe("the count from mail search matches what the calendar opens", () => {
  it("tomorrow, morgen and the typed day all name the lunch one", () => {
    expect(keys("tomorrow")).toEqual(["a"]);
    expect(keys("morgen")).toEqual(["a"]);
    expect(keys("25.12.2026")).toEqual(["a"]);
  });

  it("a weekday name counts the day's events and the ones the words name", () => {
    expect(keys("Friday")).toEqual(["a", "b"]);
  });

  it("a plain word still finds by text alone", () => {
    expect(keys("Lunch")).toEqual(["a"]);
  });
});
