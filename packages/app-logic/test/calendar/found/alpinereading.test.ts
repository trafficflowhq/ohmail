/**
 * Opening an offer from mail reads its proposed times once: the fields are built from the same times the day is
 * worked out from, not from a second reading.
 */
import { describe, expect, it, vi } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { fieldsOf } from "../../../src/calendar/found/index.js";
import { foundOf } from "../../../src/calendar/found/model.js";
import { ZURICH, calendarOf, event, suggestion } from "../invitations/fixtures.js";

const TODAY = "2026-12-28";

function rowsOf(
  suggestions: Parameters<typeof foundOf>[0]["suggestions"],
  events: readonly EventWithWrites[],
  calendars: Parameters<typeof foundOf>[0]["calendars"],
) {
  const zones = intlZones();
  const spy = vi.spyOn(zones, "offsetAt");
  try {
    return foundOf({ suggestions, events, calendars, todayKey: TODAY, zone: ZURICH, zones });
  } finally {
    spy.mockRestore();
  }
}

const nightTrain = suggestion("a", "calendar", {
  proposed: {
    title: "Night train",
    start: { kind: "zoned", value: "20270328T013000", zone: ZURICH },
    end: null,
    place: null,
  },
});

describe("opening one offer from mail", () => {
  it("reads the proposed time once and gives the same fields as fieldsOf", () => {
    const zones = intlZones();
    const spy = vi.spyOn(zones, "offsetAt");
    let rows;
    try {
      rows = foundOf({
        suggestions: [nightTrain],
        events: [],
        calendars: [],
        todayKey: TODAY,
        zone: ZURICH,
        zones,
      });
      expect(spy.mock.calls.length).toBeLessThanOrEqual(24);
    } finally {
      spy.mockRestore();
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("a");
    expect(rows[0]!.alreadyOn).toBeNull();
    expect(rows[0]!.fields).toEqual(fieldsOf(nightTrain, intlZones()));
    expect(rows[0]!.fields?.end).toEqual({ kind: "zoned", value: "20270328T033000", zone: ZURICH });
  });

  it("still shows the same event already standing on a shown calendar", () => {
    const held: EventWithWrites = {
      record: event("e", "20270102", { title: "Talk" }),
      waiting: null,
      refusal: null,
      refusedWriteId: null,
    };
    const talk = suggestion("a", "calendar", {
      proposed: {
        title: "Talk",
        start: { kind: "zoned", value: "20270102T090000", zone: ZURICH },
        end: null,
        place: null,
      },
    });
    const rows = rowsOf([talk], [held], [calendarOf()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.fields).toEqual(fieldsOf(talk, intlZones()));
    expect(rows[0]!.alreadyOn).toEqual({ event: "e", occurrence: null, day: "2027-01-02" });
    // Refused and never saved, it stands in no calendar: the letter still offers to add it.
    const never: EventWithWrites = { ...held, refusal: "calendar_read_only", neverSent: true };
    expect(rowsOf([talk], [never], [calendarOf()])[0]!.alreadyOn).toBeNull();
  });
});
