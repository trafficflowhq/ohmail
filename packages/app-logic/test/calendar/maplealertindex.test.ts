/**
 * The notices' change read builds the series-master index only when some row could need it
 * (a changed day carrying Hide), so an ordinary refresh never walks every series twice.
 */
import { describe, expect, it, vi } from "vitest";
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

describe("the change read builds the series index only when a hide check can use it", () => {
  it("never reads a master's uid when no changed day carries Hide", () => {
    const plain = invitation("plain", "20261116");
    const master = invitation("master", "20261116", { uid: "weekly" });
    const changed = invitation("changed", "20261123", { uid: "weekly", recurrenceId: "20261123" });
    const uid = vi.fn(() => "weekly");
    const reads = readerOver([
      plain,
      {
        ...master,
        get uid() {
          return uid();
        },
      },
      changed,
    ]);

    const sample = reads.changes(null, NOW);

    expect(uid).not.toHaveBeenCalled();
    expect([...sample!.sample.invitations]).toEqual(expect.arrayContaining([plain.id, changed.id]));
  });

  it("still omits a changed day whose series hides that day", () => {
    const by = { uid: "weekly", hideAttendee: OWN };
    const master = invitation("series", "20261116", { ...by, hiddenOccurrences: ["20261123"] });
    const changed = invitation("changed", "20261123", { ...by, recurrenceId: "20261123" });

    const sample = readerOver([changed, master]).changes(null, NOW);

    expect([...sample!.sample.invitations]).toEqual([master.id]);
    expect(sample!.look.event(changed.id)).toBeNull();
  });
});
