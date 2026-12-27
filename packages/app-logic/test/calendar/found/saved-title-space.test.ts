/**
 * A saved meeting whose title holds a nonbreaking space, or a doubled space, is still the same meeting: the shared
 * label key folds whitespace runs to one space, so the offer points at the saved event instead of adding a twin.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarSuggestionRecord } from "@ohmail/wire";
import { foundCountOf, foundOf } from "../../../src/calendar/found/index.js";
import { calendarOf, event, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();
const UTC = "UTC";

function rowsOf(
  suggestions: readonly CalendarSuggestionRecord[],
  events: readonly EventWithWrites[] = [],
  calendars = [calendarOf()],
) {
  return foundOf({
    suggestions,
    events,
    calendars,
    todayKey: "2026-12-27",
    zone: UTC,
    zones,
  });
}

const held = (r: CalendarEventRecord): EventWithWrites => ({
  record: r,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

/** The whole-day span both the offer and the saved records carry. */
const span = {
  start: { kind: "date" as const, value: "20261227" },
  end: { kind: "date" as const, value: "20261228" },
};

const offer = (title: string) =>
  suggestion("a", "calendar", {
    proposed: { title, ...span, place: null },
  });

const savedOf = (title: string) => event("one", "20261227", { title, start: span.start, end: span.end });

describe("a saved meeting whose title holds an odd space", () => {
  it("sees a nonbreaking space in the saved title as the same meeting", () => {
    const rows = rowsOf([offer("Café Team")], [held(savedOf("Café\u00a0Team"))]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("a");
    expect(rows[0]!.title).toBe("Café Team");
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-12-27" });
    expect(foundCountOf(rows)).toBe(0);
  });

  it("folds a doubled space and keeps the proposed title as written", () => {
    const rows = rowsOf([offer("Café  Team")], [held(savedOf("Café Team"))]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.title).toBe("Café  Team");
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-12-27" });
    expect(foundCountOf(rows)).toBe(0);
  });

  it("leaves the title without the accent a separate offer", () => {
    const rows = rowsOf([offer("Café Team")], [held(savedOf("Cafe Team"))]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("a");
    expect(rows[0]!.alreadyOn).toBeNull();
    expect(foundCountOf(rows)).toBe(1);
  });
});
