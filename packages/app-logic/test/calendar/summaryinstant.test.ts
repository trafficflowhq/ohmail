/**
 * THE SUMMARY MINUTE ACROSS BOTH CLOCK CHANGES: the stored minute resolves against today's real instant, so a
 * repeated morning hour still points ahead and a skipped one does not vanish, while an early morning still holds.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSnapshot } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarSnapshotOf, type SnapshotInput } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();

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
    showTitles: true,
    acts: [],
    scope: "mb-1",
    alertsOn: true,
    widgetTitles: true,
    summaryOn: true,
    summaryAt: 150,
    summaryTitles: true,
    ownAddresses: [OWN],
    ...over,
  });
  if (made === null) throw new Error("no snapshot was made");
  return made;
}

describe("the summary minute across the clock changes", () => {
  it("after the autumn change points at the next morning with that day's event", () => {
    const s = snapshotOf([event("monday", "20261026")], { nowMs: Date.parse("2026-10-25T01:10Z") });
    expect(s.summary).toMatchObject({
      atMs: Date.parse("2026-10-26T01:30Z"),
      events: 1,
      first: { hour: 9 },
    });
    expect(s.summary?.agenda).toHaveLength(1);
  });

  it("after the spring change still names the morning, and an early minute still holds today", () => {
    const spring = snapshotOf([], { nowMs: Date.parse("2026-03-29T01:05Z") });
    expect(spring.summary).toMatchObject({ atMs: Date.parse("2026-03-29T01:30Z") });

    const early = snapshotOf([], { nowMs: Date.parse("2026-10-25T00:10Z") });
    expect(early.summary).toMatchObject({ atMs: Date.parse("2026-10-25T00:30Z") });
  });
});
