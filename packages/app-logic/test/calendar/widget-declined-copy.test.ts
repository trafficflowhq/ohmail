/**
 * AN ANSWER SENT BY MAIL, as the phone's snapshot reads it: a mailed decline keeps the event out of the day's list,
 * the month's marks and the day's summary, and the reader's own answer wins over a mailed one.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSnapshot } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarSnapshotOf, type SnapshotInput } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, invitation } from "./invitations/fixtures.js";

const zones = intlZones();
/** Monday 16 November 2026, six in the morning, UTC. */
const NOW = Date.UTC(2026, 10, 16, 6);

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

function snapshotOf(
  records: readonly CalendarEventRecord[],
  over: Partial<SnapshotInput> = {},
): CalendarSnapshot {
  const made = calendarSnapshotOf({
    events: records.map(held),
    calendars: [calendarOf()],
    zone: ZURICH,
    zones,
    nowMs: NOW,
    showTitles: true,
    acts: [],
    scope: "mb-1",
    alertsOn: false,
    widgetTitles: true,
    summaryOn: true,
    summaryAt: 540,
    ownAddresses: [OWN],
    ...over,
  });
  if (made === null) throw new Error("no snapshot was made");
  return made;
}

describe("a mailed decline in the phone's snapshot", () => {
  it("keeps a mailed decline out of the day list, the month marks and the summary", () => {
    for (const myAnswer of [null, "none"] as const) {
      const made = snapshotOf([invitation("clay", "20261116", { myAnswer, mailAnswer: "declined" })]);
      expect(made.days[0]?.events).toEqual([]);
      expect(made.month.marked).not.toContain(16);
      expect(made.summary?.events).toBe(0);
    }
  });

  it("keeps an event the reader accepted themselves, against a mailed decline", () => {
    const made = snapshotOf([
      invitation("clay", "20261116", { myAnswer: "accepted", mailAnswer: "declined" }),
    ]);
    expect(made.days[0]?.events.map((e) => e.eventId)).toEqual(["clay"]);
    expect(made.month.marked).toContain(16);
    expect(made.summary?.events).toBe(1);
  });
});
