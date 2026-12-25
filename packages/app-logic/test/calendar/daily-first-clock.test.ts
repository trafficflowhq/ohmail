/**
 * THE DAY'S SUMMARY ON A FULL DAY: twelve all-day events fill the day's list, yet the summary still names the
 * meeting time — the first timed start is recorded before the list is cut, not read from the cut list.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSnapshot } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarSnapshotOf, type SnapshotInput } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
/** Monday 16 November 2026, 09:00 in Zurich. */
const NOW = Date.UTC(2026, 10, 16, 8, 0);

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});
const zurich = (day: string, clock: string) => ({
  kind: "zoned" as const,
  value: `${day}T${clock}`,
  zone: ZURICH,
});
const wholeDay = (day: string, next: string) => ({
  start: { kind: "date" as const, value: day },
  end: { kind: "date" as const, value: next },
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
    alertsOn: true,
    widgetTitles: true,
    summaryOn: false,
    summaryAt: 420,
    ownAddresses: [OWN],
    ...over,
  });
  if (made === null) throw new Error("no snapshot was made");
  return made;
}

/** Twelve whole-day events on the seventeenth, ending on the eighteenth. */
const fullDay = Array.from({ length: 12 }, (_, i) =>
  event(`all-day-${i}`, "20261117", wholeDay("20261117", "20261118")),
);
const standup = event("standup", "20261117", {
  start: zurich("20261117", "093000"),
  end: zurich("20261117", "100000"),
});
const afternoon = event("afternoon", "20261117", {
  start: zurich("20261117", "140000"),
  end: zurich("20261117", "150000"),
});

describe("the summary's meeting time on a full day", () => {
  it("names the meeting past a list of twelve whole-day events, and counts all thirteen", () => {
    const made = snapshotOf([...fullDay, standup], { summaryOn: true });
    expect(made.summary).toEqual({
      atMs: Date.UTC(2026, 10, 17, 6, 0),
      events: 13,
      first: { hour: 9, minute: 30, day: "today" },
      toAnswer: 0,
    });
    expect(made.days[1]!.events).toHaveLength(12);
    expect(made.days[1]!.more).toBe(1);
  });

  it("keeps the earliest meeting when a later one is also past the cut", () => {
    const made = snapshotOf([...fullDay, standup, afternoon], { summaryOn: true });
    expect(made.summary?.first).toEqual({ hour: 9, minute: 30, day: "today" });
    expect(made.summary?.events).toBe(14);
  });

  it("is none where the day holds no meeting at all", () => {
    const made = snapshotOf([...fullDay], { summaryOn: true });
    expect(made.summary?.first).toBeNull();
    expect(made.summary?.events).toBe(12);
  });

  it("is none at an evening hour on the empty sixteenth, though the seventeenth has a meeting", () => {
    const made = snapshotOf([...fullDay, standup], { summaryOn: true, summaryAt: 18 * 60 });
    expect(made.summary).toMatchObject({ atMs: Date.UTC(2026, 10, 16, 17, 0), first: null });
  });
});
