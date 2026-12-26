/**
 * MEETINGS LISTED IN THE ORDER THEY START ON THE READER'S CLOCK: a floating clock time is weighed as the
 * reader's own zone, so a 19:00 floating one stands before an 18:30Z meeting shown at 19:30 there.
 */
import { describe, expect, it } from "vitest";
import { eventTimeOf, intlZones, wallIn, type EventTime, type Wall } from "@ohmail/cal-core";
import type { CalendarSuggestionRecord } from "@ohmail/wire";
import { foundOf, type FoundRow } from "../../../src/calendar/found/index.js";
import { ZURICH, calendarOf, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();

function rowsOf(suggestions: readonly CalendarSuggestionRecord[]): FoundRow[] {
  return foundOf({
    suggestions,
    events: [],
    calendars: [calendarOf()],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones,
  });
}

/** The minute of the start on the reader's clock: an instant read in the reader's zone, a clock time as written. */
function minutesOf(row: FoundRow): number {
  const start: EventTime | null = eventTimeOf(row.fields.start);
  const wall: Wall | null =
    start === null
      ? null
      : start.kind === "instant"
        ? wallIn(start.epochMs, ZURICH, zones)
        : start.kind === "floating" || start.kind === "zoned"
          ? start.wall
          : null;
  if (wall === null) throw new Error("the start cannot be read");
  return wall.hour * 60 + wall.minute;
}

describe("meetings found in mail keep the order they start on the reader's clock", () => {
  it("puts a floating evening before an instant one that shows later on the reader's clock", () => {
    const floating = suggestion("a", "calendar", {
      proposed: { title: "A", start: { kind: "floating", value: "20261120T190000" }, end: null, place: null },
    });
    const instant = suggestion("b", "calendar", {
      proposed: { title: "B", start: { kind: "instant", value: "20261120T183000Z" }, end: null, place: null },
    });
    const rows = rowsOf([floating, instant]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(rows.map(minutesOf)).toEqual([1140, 1170]);
    expect(rows[0]!.fields.start).toEqual({ kind: "floating", value: "20261120T190000" });
  });

  it("keeps exact instants in moment order whatever the titles", () => {
    const later = suggestion("a", "calendar", {
      proposed: { title: "A", start: { kind: "instant", value: "20261120T200000Z" }, end: null, place: null },
    });
    const earlier = suggestion("b", "calendar", {
      proposed: { title: "B", start: { kind: "instant", value: "20261120T183000Z" }, end: null, place: null },
    });
    expect(rowsOf([later, earlier]).map((r) => r.id)).toEqual(["b", "a"]);
  });
});
