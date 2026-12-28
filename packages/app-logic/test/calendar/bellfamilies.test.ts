/**
 * In a mixed calendar the reminder list leaves the expansion to whole series: only the series that hold an alarm or
 * wait for a change reach the window, in their original order; unrelated silent series stay out. Expansion is watched
 * with a spy on the window module that still runs the real thing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { NoticeAct } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarAlarm, CalendarEventRecord } from "@ohmail/wire";
import { alertsAhead, type AheadInput } from "../../src/calendar/alerts/index.js";
import * as windowModule from "../../src/calendar/window.js";
import { ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
/** Sunday 15 November 2026, 13:00 in Zurich. */
const NOW = Date.UTC(2026, 10, 15, 12, 0);
const BOTH: readonly NoticeAct[] = ["join", "again"];

const notice = (...minutes: number[]): CalendarAlarm[] =>
  minutes.map((minutesBefore) => ({ minutesBefore, method: "notice" }));
const held = (record: CalendarEventRecord, over: Partial<EventWithWrites> = {}): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
  ...over,
});
const ahead = (events: readonly EventWithWrites[], calendars = [calendarOf()]) =>
  alertsAhead({
    events,
    calendars,
    zone: ZURICH,
    zones,
    nowMs: NOW,
    showTitles: true,
    acts: BOTH,
  } as AheadInput);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a mixed calendar's reminders", () => {
  it("keeps only the series that hold an alarm or wait for a change, in order", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    const work = event("work", "20261116", {
      repeat: { rules: ["FREQ=DAILY;COUNT=2"], added: [], excluded: [] },
      alarms: notice(10),
    });
    const quiet = event("quiet", "20261116");
    const change = event("change", "20261117", {
      uid: work.uid,
      recurrenceId: String(Date.UTC(2026, 10, 17, 8)),
    });
    const out = ahead([held(work), held(quiet), held(change)]);
    expect(out.map((alert) => alert.atMs)).toEqual([Date.UTC(2026, 10, 16, 7, 50)]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0].events.map(({ record }) => record.id)).toEqual(["work", "change"]);
  });

  it("rings the changed day that carries the alarm, its master still expanded", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    const work = event("work", "20261116", {
      repeat: { rules: ["FREQ=DAILY;COUNT=2"], added: [], excluded: [] },
    });
    const quiet = event("quiet", "20261116");
    const change = event("change", "20261117", {
      uid: work.uid,
      recurrenceId: String(Date.UTC(2026, 10, 17, 8)),
      alarms: notice(10),
    });
    const out = ahead([held(work), held(quiet), held(change)]);
    expect(out.map((alert) => alert.atMs)).toEqual([Date.UTC(2026, 10, 17, 7, 50)]);
    expect(spy.mock.calls[0]![0].events.map(({ record }) => record.id)).toEqual(["work", "change"]);
  });
});
