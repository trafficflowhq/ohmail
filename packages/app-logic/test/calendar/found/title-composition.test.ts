/**
 * A saved meeting whose title carries the same accent in a different spelling — composed or built from a base letter
 * and a combining mark — is the same meeting: both spellings key alike, so the offer points at it and not at Add.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarSuggestionRecord } from "@ohmail/wire";
import { foundCountOf, foundOf } from "../../../src/calendar/found/index.js";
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

const offer = suggestion("a", "calendar", {
  proposed: {
    title: "Café",
    start: { kind: "zoned", value: "20261120T190000", zone: ZURICH },
    end: { kind: "zoned", value: "20261120T210000", zone: ZURICH },
    place: null,
  },
});

/** The title spelled the long way: a plain e and a combining acute accent after it. */
const decomposedTitle = "Cafe\u0301";

describe("a saved meeting whose title uses a combining accent", () => {
  it("sees the decomposed spelling of the saved title as the same meeting", () => {
    const saved = event("one", "20261120", {
      title: decomposedTitle,
      start: { kind: "zoned", value: "20261120T190000", zone: ZURICH },
      end: { kind: "zoned", value: "20261120T210000", zone: ZURICH },
    });
    const rows = rowsOf([offer], [held(saved)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("a");
    expect(rows[0]!.title).toBe("Café");
    expect(rows[0]!.alreadyOn).toEqual({ event: "one", occurrence: null, day: "2026-11-20" });
    expect(foundCountOf(rows)).toBe(0);
  });

  it("leaves a differently titled saved meeting alone", () => {
    const saved = event("one", "20261120", {
      title: "Cafe",
      start: { kind: "zoned", value: "20261120T190000", zone: ZURICH },
      end: { kind: "zoned", value: "20261120T210000", zone: ZURICH },
    });
    const rows = rowsOf([offer], [held(saved)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("a");
    expect(rows[0]!.alreadyOn).toBeNull();
    expect(foundCountOf(rows)).toBe(1);
  });
});
