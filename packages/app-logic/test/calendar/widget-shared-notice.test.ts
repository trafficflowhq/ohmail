/**
 * AN INVITATION ON A SHARED CALENDAR, as the phone's snapshot reads it: the event stays listed, but a reader calendar
 * asks no answer — the row, the snapshot's count and the day's summary all say none. On the account's own calendar the
 * same invitation is asked for.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSnapshot } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarRecord } from "@ohmail/wire";
import { calendarSnapshotOf } from "../../src/calendar/alerts/index.js";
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

function snapshotOf(access: CalendarRecord["access"]): CalendarSnapshot {
  const made = calendarSnapshotOf({
    events: [invitation("clay", "20261116")].map(held),
    calendars: [calendarOf({ access })],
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
  });
  if (made === null) throw new Error("no snapshot was made");
  return made;
}

describe("an invitation on a shared calendar in the phone's snapshot", () => {
  it("lists the event but asks no answer on a read-only calendar", () => {
    const made = snapshotOf("reader");
    expect(made.days[0]?.events.map((e) => e.eventId)).toEqual(["clay"]);
    expect(made.days[0]?.events[0]?.toAnswer).toBe(false);
    expect(made.toAnswer).toBe(0);
    expect(made.summary?.toAnswer).toBe(0);
  });

  it("asks the answer of the same invitation on the account's own calendar", () => {
    const made = snapshotOf("owner");
    expect(made.days[0]?.events[0]?.toAnswer).toBe(true);
    expect(made.toAnswer).toBe(1);
    expect(made.summary?.toAnswer).toBe(1);
  });
});
