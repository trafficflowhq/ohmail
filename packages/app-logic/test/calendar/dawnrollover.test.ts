/**
 * Yesterday's invitation stays out of tomorrow morning's summary: the snapshot's count answers from today, the
 * summary's count answers from the morning it actually summarizes.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSnapshot } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarSnapshotOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, invitation } from "./invitations/fixtures.js";

const zones = intlZones();

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

function snapshotOf(nowMs: number, records: readonly CalendarEventRecord[]): CalendarSnapshot {
  const made = calendarSnapshotOf({
    events: records.map(held),
    calendars: [calendarOf({ access: "owner" })],
    zone: ZURICH,
    zones,
    nowMs,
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

describe("the morning summary answers the morning it summarizes", () => {
  it("leaves yesterday's invitation out of tomorrow's summary but still counts it for today", () => {
    // Monday evening UTC: today's summary has come, tomorrow's 9am (Zurich) is next.
    const made = snapshotOf(Date.UTC(2026, 10, 16, 17), [invitation("clay", "20261116")]);
    expect(made.toAnswer).toBe(1);
    expect(made.summary?.atMs).toBe(Date.UTC(2026, 10, 17, 8));
    expect(made.summary?.events).toBe(0);
    expect(made.summary?.toAnswer).toBe(0);
  });

  it("counts today's invitations in a morning that is still to come", () => {
    // Monday early UTC: 9am Zurich has not come yet, the summary answers today.
    const made = snapshotOf(Date.UTC(2026, 10, 16, 6), [invitation("clay", "20261116")]);
    expect(made.toAnswer).toBe(1);
    expect(made.summary?.toAnswer).toBe(1);
  });

  it("counts an invitation the summary morning carries", () => {
    const made = snapshotOf(Date.UTC(2026, 10, 16, 17), [
      invitation("clay", "20261116"),
      invitation("sand", "20261118"),
    ]);
    expect(made.toAnswer).toBe(2);
    expect(made.summary?.atMs).toBe(Date.UTC(2026, 10, 17, 8));
    expect(made.summary?.toAnswer).toBe(1);
  });
});
