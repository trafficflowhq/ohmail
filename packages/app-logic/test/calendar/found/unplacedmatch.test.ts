/**
 * A saved meeting whose zone no source knows names no moment: its wall time read as UTC is a guess. Such a
 * record is skipped, and a record of the same title with a known zone still matches.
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

// 19:00 without a zone, which in Zurich in November is 18:00 UTC.
const floatingOffer = suggestion("float", "calendar", {
  proposed: {
    title: "Opening",
    start: { kind: "floating", value: "20261120T190000" },
    end: null,
    place: null,
  },
});

const momentOffer = suggestion("moment", "calendar", {
  proposed: {
    title: "Opening",
    start: { kind: "instant", value: "20261120T180000Z" },
    end: null,
    place: null,
  },
});

// A zoned start in a zone no source knows: no moment is known, and the wall read as UTC would land
// exactly on both offers.
const wrong = event("wrong", "20261120", {
  title: "Opening",
  start: { kind: "zoned", zone: "Lost/Clock", value: "20261120T180000" },
  end: { kind: "zoned", zone: "Lost/Clock", value: "20261120T190000" },
});

const right = event("right", "20261120", {
  title: "Opening",
  start: { kind: "zoned", zone: "UTC", value: "20261120T180000" },
  end: { kind: "zoned", zone: "UTC", value: "20261120T190000" },
});

describe("a saved meeting whose zone no source knows", () => {
  it("skips it for both offers instead of trusting the wall time read as UTC", () => {
    const rows = rowsOf([floatingOffer, momentOffer], [held(wrong)]);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === "float")!.alreadyOn).toBeNull();
    expect(rows.find((r) => r.id === "moment")!.alreadyOn).toBeNull();
  });

  it("still leads both offers to a record of the same title with a known zone", () => {
    const rows = rowsOf([floatingOffer, momentOffer], [held(wrong), held(right)]);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.alreadyOn).toEqual({ event: "right", occurrence: null, day: "2026-11-20" });
    }
  });
});
