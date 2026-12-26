/**
 * The reminder horizon across the spring clock change: a reminder four weeks out for an event on the last day the
 * cutoff may still reach, on the night the clocks go forward. The event carries a zone nobody knows, so it stands by
 * the reader's summer clock; its alarm must land in the saved set, and one minute past the cutoff must not.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarAlarm } from "@ohmail/wire";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { alertsAhead } from "../../src/calendar/alerts/index.js";
import { ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const MARS = "Mars/Olympus";
/** Saturday late evening in Zurich, the night before the spring clock change. */
const NOW = Date.UTC(2026, 2, 28, 22, 40);
const WEEKS: readonly CalendarAlarm[] = [{ minutesBefore: 40_320, method: "notice" }];

const trip = (start: string): EventWithWrites => ({
  record: event("trip", start.slice(0, 8), {
    start: { kind: "zoned", value: start, zone: MARS },
    end: { kind: "zoned", value: `${start.slice(0, 8)}T010000`, zone: MARS },
    alarms: WEEKS,
  }),
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const alertsOf = (start: string) =>
  alertsAhead({
    events: [trip(start)],
    calendars: [calendarOf({ zonesRead: true })],
    zone: ZURICH,
    zones,
    nowMs: NOW,
    showTitles: true,
    acts: [],
  });

describe("the last reminder before the cutoff, across the spring clock change", () => {
  it("a reminder four weeks out for the last reachable day is in the saved set", () => {
    const alerts = alertsOf("20260504T001500");
    expect(alerts).toHaveLength(1);
    // The unknown zone stands by the reader's summer clock: May 4, 00:15 in Zurich is May 3, 22:15 in UTC.
    expect(alerts[0].startMs).toBe(Date.UTC(2026, 4, 3, 22, 15));
    // Four weeks before that is April 5, 22:15 in UTC: the cutoff is April 5, 22:40, so 25 minutes inside.
    expect(alerts[0].atMs).toBe(Date.UTC(2026, 3, 5, 22, 15));
  });

  it("one minute past the cutoff stays out", () => {
    expect(alertsOf("20260504T004100")).toEqual([]);
  });
});
