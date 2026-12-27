import { describe, expect, it, vi } from "vitest";
import { readerZones, searchEvents, type ViewEvent } from "@ohmail/app-logic/calendar";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { findCalendarEvents } from "../../src/calsearch/find.js";

vi.mock("@ohmail/app-logic/text/idn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/text/idn")>();
  return { ...actual, displayAddress: vi.fn(actual.displayAddress) };
});

const spy = vi.mocked(displayAddress);

/** A guest address whose domain the reader sees as 例え.test. */
const address = "a@xn--r8jz45g.test";

/** Four all-day lunches on 21–24 December 2026 carrying the guest address in different ways. */
const events = [
  {
    id: "first",
    title: "Lunch",
    people: ["Ada"],
    searchAddresses: [address],
    start: { kind: "date", year: 2026, month: 12, day: 21 },
    end: { kind: "date", year: 2026, month: 12, day: 22 },
  },
  {
    id: "second",
    title: "Lunch",
    people: [address],
    start: { kind: "date", year: 2026, month: 12, day: 22 },
    end: { kind: "date", year: 2026, month: 12, day: 23 },
  },
  {
    id: "third",
    title: "Lunch",
    people: ["Ada"],
    searchAddresses: [address],
    start: { kind: "date", year: 2026, month: 12, day: 23 },
    end: { kind: "date", year: 2026, month: 12, day: 24 },
  },
  {
    id: "fourth",
    title: "Lunch",
    people: [address],
    start: { kind: "date", year: 2026, month: 12, day: 24 },
    end: { kind: "date", year: 2026, month: 12, day: 25 },
  },
] as unknown as ViewEvent[];

const today = "2026-12-20";
const zones = readerZones();

/** The text of an event as findCalendarEvents built it before any caching. */
function plainTextOf(event: ViewEvent) {
  const words = (text: string) => {
    const shown = displayAddress(text);
    return shown === text ? [text] : [text, shown];
  };
  return [
    event.title,
    event.second,
    event.searchPlace,
    ...event.people.flatMap(words),
    event.notes,
    ...(event.searchAddresses ?? []).flatMap(words),
  ];
}

function search(query: string) {
  return findCalendarEvents(query, events, today, "UTC", zones, undefined, false);
}

describe("guest spellings are decoded once per search", () => {
  it("each query decodes the guest strings once and keeps the whole answer", () => {
    const expectations: [string, string[]][] = [
      ["例え", ["first", "second", "third", "fourth"]],
      ["xn--r8jz45g", ["first", "second", "third", "fourth"]],
      ["Ada", ["first", "third"]],
      ["missing", []],
    ];
    for (const [query, wanted] of expectations) {
      spy.mockClear();
      const result = search(query);
      expect(spy).toHaveBeenCalledTimes(2);
      const reference = searchEvents({
        query,
        items: events,
        keyOf: (event) => event.id,
        textOf: plainTextOf,
        today,
        zone: "UTC",
        zones,
      });
      expect(result).toEqual(reference);
      expect(result.hits.map((hit) => hit.key)).toEqual(wanted);
    }
  });
});
