import { describe, expect, it } from "vitest";
import { readerZones, type ViewEvent } from "@ohmail/app-logic/calendar";
import { findCalendarEvents } from "../../src/calsearch/find.js";

/** A guest address stored in the readable domain, as a copied guest address arrives. */
const address = "a@例え.test";

/** Three all-day lunches on 25 December 2026, carrying the guest address in different ways. */
const events = [
  {
    id: "a",
    title: "Lunch",
    people: [address],
    start: { kind: "date", year: 2026, month: 12, day: 25 },
    end: { kind: "date", year: 2026, month: 12, day: 26 },
  },
  {
    id: "b",
    title: "Lunch",
    people: ["Ada"],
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

describe("a guest domain is found by the encoded spelling copied from the address", () => {
  it("the encoded domain finds the meetings carrying the readable address", () => {
    expect(keys("xn--r8jz45g")).toEqual(["a", "b"]);
  });

  it("the readable domain keeps finding the same meetings", () => {
    expect(keys("例え")).toEqual(["a", "b"]);
  });
});
