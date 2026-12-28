import { describe, expect, it } from "vitest";
import { readerZones, type ViewEvent } from "@ohmail/app-logic/calendar";
import { findCalendarEvents } from "../../src/calsearch/find.js";

/** A guest address stored with one readable label and one punycode label. */
const address = "info@почта.xn--p1ai";

/** Two all-day lunches on 25 December 2026: one carries the address, the other is unrelated. */
const events = [
  {
    id: "a",
    title: "Lunch",
    people: ["Anna"],
    searchAddresses: [address],
    start: { kind: "date", year: 2026, month: 12, day: 25 },
    end: { kind: "date", year: 2026, month: 12, day: 26 },
  },
  {
    id: "c",
    title: "Lunch",
    people: [],
    start: { kind: "date", year: 2026, month: 12, day: 25 },
    end: { kind: "date", year: 2026, month: 12, day: 26 },
  },
] as unknown as ViewEvent[];

const today = "2026-12-24";
const zones = readerZones();

function keys(query: string) {
  return findCalendarEvents(query, events, today, "UTC", zones)
    .hits.map((h) => h.key)
    .sort();
}

describe("a copied fully encoded guest address", () => {
  it("the fully encoded address finds the meeting carrying the mixed spelling", () => {
    expect(keys("info@xn--80a1acny.xn--p1ai")).toEqual(["a"]);
  });

  it("the readable spelling keeps finding the same meeting", () => {
    expect(keys("info@почта.рф")).toEqual(["a"]);
  });
});
