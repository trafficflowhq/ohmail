/**
 * A floating start and a saved meeting that name a zone are the same only when the floating wall time, read on the
 * viewer's own clock, lands on the same moment. Two floating starts of the same wall time stay one meeting.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarSuggestionRecord } from "@ohmail/wire";
import { foundOf } from "../../../src/calendar/found/index.js";
import { ZURICH, calendarOf, event, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();

function rowsOf(
  suggestions: readonly CalendarSuggestionRecord[],
  events: readonly EventWithWrites[] = [],
  calendars = [calendarOf()],
) {
  return foundOf({
    suggestions,
    events,
    calendars,
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones,
  });
}

const held = (r: CalendarEventRecord): EventWithWrites => ({
  record: r,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const floatingOffer = suggestion("float", "calendar", {
  proposed: {
    title: "Opening",
    start: { kind: "floating", value: "20261120T190000" },
    end: null,
    place: null,
  },
});

const instantOffer = suggestion("instant", "calendar", {
  proposed: {
    title: "Opening",
    start: { kind: "instant", value: "20261120T190000Z" },
    end: null,
    place: null,
  },
});

const savedFloating = event("one", "20261120", {
  title: "Opening",
  start: { kind: "floating", value: "20261120T190000" },
  end: { kind: "floating", value: "20261120T200000" },
});

const savedInstant = event("one", "20261120", {
  title: "Opening",
  start: { kind: "instant", value: "20261120T190000Z" },
  end: { kind: "instant", value: "20261120T200000Z" },
});

describe("a floating offer beside a saved meeting one hour away", () => {
  it("offers Add when a floating wall time is an hour from the saved moment, either way round", () => {
    const floatingOfferRow = rowsOf([floatingOffer], [held(savedInstant)]);
    expect(floatingOfferRow).toHaveLength(1);
    expect(floatingOfferRow[0]!.id).toBe("float");
    expect(floatingOfferRow[0]!.alreadyOn).toBeNull();

    const instantOfferRow = rowsOf([instantOffer], [held(savedFloating)]);
    expect(instantOfferRow).toHaveLength(1);
    expect(instantOfferRow[0]!.id).toBe("instant");
    expect(instantOfferRow[0]!.alreadyOn).toBeNull();
  });

  it("still leads two identical floating starts to the same meeting", () => {
    const rows = rowsOf([floatingOffer], [held(savedFloating)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-11-20" });
  });
});
