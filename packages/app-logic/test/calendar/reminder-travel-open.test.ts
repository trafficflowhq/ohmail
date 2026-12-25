/**
 * An alert prepared in Zurich for nine in the morning opens on the reader's own day where they stand: one day
 * earlier in Honolulu across midnight. The occurrence key stays the same whatever zone the reminder is resolved in.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { NoticeAct } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { alertsAhead, reminderOccurrence } from "../../src/calendar/alerts/index.js";
import { ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
/** Sunday the 15th, midday in Zurich. */
const NOW_MS = Date.UTC(2026, 10, 15, 12);
const LEAD_MS = 900_000;
const ACTS: readonly NoticeAct[] = [];
const READERS = ["Europe/Zurich", "Asia/Tokyo", "Pacific/Honolulu"];
/** The first three steps stand here, in this order. */
const FORCED = ["Pacific/Honolulu", "Asia/Tokyo", "Europe/Zurich"];

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const events = [
  held(
    event("R", "20261116", {
      endsAt: null,
      repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
      alarms: [{ minutesBefore: 15, method: "notice" }],
    }),
  ),
];

const alerts = alertsAhead({
  events,
  calendars: [calendarOf()],
  zone: ZURICH,
  zones,
  nowMs: NOW_MS,
  showTitles: true,
  acts: ACTS,
}).sort((a, b) => a.startMs - b.startMs);

/** The named draw: one step of the multiply-shift generator, then a whole number scaled by the state. */
function draw(state: number, n: number): [number, number] {
  const next = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return [next, Math.floor((next / 4294967296) * n)];
}

describe("a recurring reminder opened after travelling across midnight", () => {
  it("the calendar wants four alerts, each at nine in Zurich with a notice a quarter hour before", () => {
    expect(alerts).toHaveLength(4);
    expect(alerts.map((a) => a.startMs)).toEqual([0, 1, 2, 3].map((i) => Date.UTC(2026, 10, 16 + i, 8)));
    expect(alerts.map((a) => a.atMs)).toEqual(
      [0, 1, 2, 3].map((i) => Date.UTC(2026, 10, 16 + i, 8) - LEAD_MS),
    );
  });

  it("the occurrence key stays the same in every zone the reader stands in", () => {
    for (const seed of [48, 49]) {
      let state = seed;
      for (let stepNo = 0; stepNo < 32; stepNo += 1) {
        let alertIdx: number;
        let zoneIdx: number;
        [state, alertIdx] = draw(state, alerts.length);
        [state, zoneIdx] = draw(state, READERS.length);
        // The first three steps walk the first alert through Honolulu, Tokyo and Zurich.
        const i = stepNo < 3 ? 0 : alertIdx;
        const zone = stepNo < 3 ? FORCED[stepNo] : READERS[zoneIdx];
        const alert = alerts[i];
        const where = `seed ${seed} step ${stepNo}`;
        // A day earlier in Honolulu, the same day on the other two shores.
        const homeDay = zone === "Pacific/Honolulu" ? 15 : 16;
        const open = reminderOccurrence(events, alert!.eventId, alert!.startMs, zone, zones);
        expect(open, where).toEqual({ day: `2026-11-${homeDay + i}`, open: `R@${alert!.startMs}` });
        // The firing instant and a stranger's id open nothing.
        expect(reminderOccurrence(events, alert!.eventId, alert!.atMs, zone, zones), where).toBeNull();
        expect(reminderOccurrence(events, "other", alert!.startMs, zone, zones), where).toBeNull();
        expect(reminderOccurrence(events, alert!.eventId, alert!.startMs, zone, zones), where).toEqual(open);
      }
    }
  });
});
