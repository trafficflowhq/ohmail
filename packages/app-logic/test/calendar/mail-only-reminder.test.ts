/**
 * A series whose reminders are only letters never wakes the device, so the reminder list skips its expansion
 * entirely. A mail-only changed day under a device-ringing series still stays in the expansion, and its silence
 * stands: a device never rings by a letter.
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
const ACTS: readonly NoticeAct[] = ["join", "again"];

const alarm = (method: CalendarAlarm["method"], minutesBefore: number): CalendarAlarm => ({
  method,
  minutesBefore,
});
const held = (record: CalendarEventRecord, over: Partial<EventWithWrites> = {}): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
  ...over,
});
const ahead = (events: readonly EventWithWrites[]) =>
  alertsAhead({
    events,
    calendars: [calendarOf()],
    zone: ZURICH,
    zones,
    nowMs: NOW,
    showTitles: true,
    acts: ACTS,
  } as AheadInput);

const weeklyRepeat = { rules: ["FREQ=WEEKLY"], excluded: [], added: [] };
const mailHalfHour = alarm("mail", 30);
const noticeTenMin = alarm("notice", 10);
/** The next Monday of the first one, at eight in the morning UTC. */
const NEXT_MONDAY_MS = Date.UTC(2026, 10, 23, 8);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mail-only reminders", () => {
  it("a series whose only alarm is a letter skips the expansion", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    const mailed = event("weekly", "20261116", { repeat: weeklyRepeat, alarms: [mailHalfHour] });
    expect(ahead([held(mailed)])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("only the device-ringing series expands, and a mail-only changed day stays silent", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    const mailed = event("weekly", "20261116", { repeat: weeklyRepeat, alarms: [mailHalfHour] });
    const local = event("local", "20261116", { alarms: [noticeTenMin] });
    const mixed = ahead([held(mailed), held(local)]);
    expect(mixed).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].events.map((given) => given.record.id)).toEqual(["local"]);

    // The same series now repeats weekly, and the mailed day is its changed day.
    const repeating = event("local", "20261116", { alarms: [noticeTenMin], repeat: weeklyRepeat });
    const changed = event("weekly", "20261116", {
      uid: local.uid,
      recurrenceId: String(Date.UTC(2026, 10, 16, 8)),
      alarms: [mailHalfHour],
    });
    const second = ahead([held(changed), held(repeating)]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][0].events.map((given) => given.record.id).sort()).toEqual(["local", "weekly"]);
    expect(second.map((alert) => alert.atMs)).toEqual([NEXT_MONDAY_MS - 10 * 60_000]);
  });
});
