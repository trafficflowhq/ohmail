/**
 * A Trip offer with both a hidden and a visible copy points at the copy the calendar shows: an explicit Hide belongs
 * to the attendee's own copy, so the hidden one never counts as the meeting already on the calendar.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { foundCountOf, foundOf } from "../../../src/calendar/found/index.js";
import { calendarOf, event, invitation, OWN, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();
const UTC = "UTC";

function rowsOf(
  suggestions: Parameters<typeof foundOf>[0]["suggestions"],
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

const offer = () => suggestion("a", "calendar", { proposed: { title: "Trip", ...span, place: null } });

const hiddenTrip = invitation("hidden", "20261227", {
  title: "Trip",
  ...span,
  hideAttendee: OWN,
  hiddenOccurrences: [""],
});

const savedTrip = event("one", "20261227", { title: "Trip", start: span.start, end: span.end });

describe("a Trip offer whose meeting stands hidden and shown", () => {
  it("with only the hidden copy, stays to be added", () => {
    const rows = rowsOf([offer()], [held(hiddenTrip)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("a");
    expect(rows[0]!.title).toBe("Trip");
    expect(rows[0]!.alreadyOn).toBeNull();
    expect(foundCountOf(rows)).toBe(1);
  });

  it("points at the shown copy when the hidden and the saved one stand together", () => {
    const rows = rowsOf([offer()], [held(hiddenTrip), held(savedTrip)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-12-27" });
    expect(foundCountOf(rows)).toBe(0);
  });

  it("keeps the same answer with only the saved copy", () => {
    const rows = rowsOf([offer()], [held(savedTrip)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-12-27" });
    expect(foundCountOf(rows)).toBe(0);
  });
});
