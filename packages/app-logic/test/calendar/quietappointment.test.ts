/**
 * A calendar view can hide an invitation on purpose: it must not come back in the notices' invitation and change
 * collections. An empty hidden occurrence hides the whole record; a list without one hides one occurrence only, and
 * the record stays.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarReadsOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, invitation } from "./invitations/fixtures.js";

const NOW = Date.UTC(2026, 10, 15, 12, 0);

function readerOver(events: readonly CalendarEventRecord[]) {
  return calendarReadsOf({
    liveScope: () => "calendar-account",
    ownAddresses: () => [OWN],
    suggestions: () => [],
    events: () =>
      events.map((record) => ({
        record,
        waiting: null,
        refusal: null,
        refusedWriteId: null,
      })),
    calendars: () => [calendarOf()],
    zone: () => ZURICH,
    zones: intlZones(),
    showTitles: () => true,
    acts: ["join"],
  });
}

describe("a hidden invitation stays out of the notice reads", () => {
  it("omits the whole hidden record from invitations and standing", () => {
    const hidden = invitation("hidden", "20261116", {
      hideAttendee: OWN,
      hiddenOccurrences: [""],
    });
    const visible = invitation("visible", "20261117");
    const reads = readerOver([hidden, visible]);

    const sample = reads.changes(null, NOW);

    expect([...sample!.sample.invitations]).toEqual([visible.id]);
    expect([...sample!.sample.standing.keys()]).toEqual([visible.id]);
    expect(sample!.look.event(hidden.id)).toBeNull();
    expect(sample!.look.event(visible.id)?.noticed.id).toBe(visible.id);
  });

  it("omits a changed day of a hidden series, and one whose own day is hidden", () => {
    const uid = "weekly";
    const by = { uid, hideAttendee: OWN };
    const series = invitation("series", "20261116", { ...by, hiddenOccurrences: [""] });
    const changed = invitation("changed", "20261123", { ...by, recurrenceId: "20261123" });
    expect([...readerOver([series, changed]).changes(null, NOW)!.sample.invitations]).toEqual([]);
    const shown = invitation("series", "20261116", { ...by, hiddenOccurrences: ["20261123"] });
    expect([...readerOver([shown, changed]).changes(null, NOW)!.sample.invitations]).toEqual([shown.id]);
  });

  it("keeps the record when only one occurrence of a series is hidden", () => {
    const hidden = invitation("hidden", "20261116", {
      hideAttendee: OWN,
      hiddenOccurrences: [],
    });
    const visible = invitation("visible", "20261117");
    const reads = readerOver([hidden, visible]);

    const sample = reads.changes(null, NOW);

    expect([...sample!.sample.invitations].sort()).toEqual([hidden.id, visible.id].sort());
    expect([...sample!.sample.standing.keys()].sort()).toEqual([hidden.id, visible.id].sort());
  });
});
