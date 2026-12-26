/**
 * A floating offer and a saved meeting naming a moment are the same event when the floating wall time, read on the
 * viewer's own clock, lands on that moment — in both directions. A floating time an hour from the saved moment
 * stays unmatched.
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

const savedFloating = event("one", "20261120", {
  title: "Opening",
  start: { kind: "floating", value: "20261120T190000" },
  end: { kind: "floating", value: "20261120T200000" },
});

const savedMoment = event("one", "20261120", {
  title: "Opening",
  start: { kind: "instant", value: "20261120T180000Z" },
  end: { kind: "instant", value: "20261120T190000Z" },
});

describe("a floating offer beside a saved meeting on the viewer's moment", () => {
  it("leads a floating offer to a saved moment when the wall time lands on it", () => {
    const rows = rowsOf([floatingOffer], [held(savedMoment)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("float");
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-11-20" });
  });

  it("leads a saved floating meeting to a moment offer when the wall time lands on it", () => {
    const rows = rowsOf([momentOffer], [held(savedFloating)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("moment");
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-11-20" });
  });

  it("keeps a floating offer unmatched beside a saved moment an hour away", () => {
    const away = event("one", "20261120", {
      title: "Opening",
      start: { kind: "instant", value: "20261120T190000Z" },
      end: { kind: "instant", value: "20261120T200000Z" },
    });
    const rows = rowsOf([floatingOffer], [held(away)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.alreadyOn).toBeNull();
  });
});
