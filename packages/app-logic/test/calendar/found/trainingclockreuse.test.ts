/**
 * Weighing an offer against the saved meetings of one title asks the zone source about a floating start again and
 * again, once per offer. The reading of a floating time is the same for all of them, so it is worked out once.
 */
import { describe, expect, it, vi } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarSuggestionRecord } from "@ohmail/wire";
import { foundOf } from "../../../src/calendar/found/model.js";
import { ZURICH, calendarOf, event, suggestion } from "../invitations/fixtures.js";

const TODAY = "2026-12-01";
const savedDays = ["20261129", "20261130", "20261201"];
const offerDays = ["20261201", "20261202", "20261203"];

const held = (r: CalendarEventRecord): EventWithWrites => ({
  record: r,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

function rowsOf(
  zones: ReturnType<typeof intlZones>,
  suggestions: readonly CalendarSuggestionRecord[],
  events: readonly EventWithWrites[],
) {
  return foundOf({
    suggestions,
    events,
    calendars: [calendarOf()],
    todayKey: TODAY,
    zone: ZURICH,
    zones,
  });
}

const offers = (start: (day: string) => CalendarSuggestionRecord["proposed"]["start"]) =>
  ["s0", "s1", "s2"].map((id, i) =>
    suggestion(id, "calendar", {
      proposed: { title: "Training", start: start(offerDays[i]!), end: null, place: null },
    }),
  );

const savedOf = (start: (day: string) => CalendarEventRecord["start"]) =>
  ["e0", "e1", "e2"]
    .map((id, i) => event(id, savedDays[i]!, { title: "Training", start: start(savedDays[i]!) }))
    .map(held);

const wanted = [{ event: "e2", occurrence: null, day: "2026-12-01" }, null, null];

describe("the same floating start weighed by many offers", () => {
  it("reads a saved floating start against instant offers once per saved event", () => {
    const zones = intlZones();
    const spy = vi.spyOn(zones, "offsetAt");
    const rows = rowsOf(
      zones,
      offers((day) => ({ kind: "instant", value: `${day}T090000Z` })),
      savedOf((day) => ({ kind: "floating", value: `${day}T100000` })),
    );
    expect(rows.map((r) => r.id)).toEqual(["s0", "s1", "s2"]);
    expect(rows.map((r) => r.alreadyOn)).toEqual(wanted);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(15);
  });

  it("reads an offered floating start against instant saved events once per offer", () => {
    const zones = intlZones();
    const spy = vi.spyOn(zones, "offsetAt");
    const rows = rowsOf(
      zones,
      offers((day) => ({ kind: "floating", value: `${day}T100000` })),
      savedOf((day) => ({ kind: "instant", value: `${day}T090000Z` })),
    );
    expect(rows.map((r) => r.id)).toEqual(["s0", "s1", "s2"]);
    expect(rows.map((r) => r.alreadyOn)).toEqual(wanted);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(12);
  });
});
