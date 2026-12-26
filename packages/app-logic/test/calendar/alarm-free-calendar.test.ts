/**
 * A calendar in which no event holds an alarm can never ring: the reminder list skips the expansion for it entirely.
 * The moment anything holds an alarm, or a day of a series waits for a change, the whole original path stays as it
 * was. Expansion is watched with a spy on the window module that still runs the real thing.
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

/** A day of this year, counted from the first of January. */
const dayOfYear = (n: number): string => {
  const at = new Date(Date.UTC(2026, 0, 1 + n));
  const month = String(at.getUTCMonth() + 1).padStart(2, "0");
  const dom = String(at.getUTCDate()).padStart(2, "0");
  return `${at.getUTCFullYear()}${month}${dom}`;
};

/** Alarm-free rows spread across the year, some of them repeating weekly. */
function alarmFree(size: number): EventWithWrites[] {
  const out: EventWithWrites[] = [];
  for (let row = 0; row < size; row += 1) {
    out.push(
      held(
        event(`row-${row}`, dayOfYear(row % 365), {
          repeat: row % 50 === 0 ? { rules: ["FREQ=WEEKLY"], excluded: [], added: [] } : null,
        }),
      ),
    );
  }
  return out;
}

/** A Lehmer walk from the given seed: the same draws in every run. */
function draws(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a calendar without alarms", () => {
  it("the whole list skips the expansion and answers nothing", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    expect(ahead(alarmFree(5000))).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("small alarm-free sets of every shape answer nothing and never expand", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    const pick = draws(179);
    for (let set = 0; set < 24; set += 1) {
      const size = 3 + Math.floor(pick() * 12);
      const calendars = [calendarOf()];
      if (pick() < 0.4) calendars.push(calendarOf({ id: "cal-hidden", shown: false }));
      if (pick() < 0.3) calendars.push(calendarOf({ id: "cal-busy", access: "busy" }));
      const events: EventWithWrites[] = [];
      for (let row = 0; row < size; row += 1) {
        const roll = pick();
        const day = dayOfYear(Math.floor(pick() * 365));
        const calendarId = calendars[Math.floor(pick() * calendars.length)].id;
        const id = `set-${set}-row-${row}`;
        if (roll < 0.7) {
          events.push(
            held(
              event(id, day, {
                calendarId,
                repeat: { rules: ["FREQ=WEEKLY"], excluded: [], added: [] },
              }),
            ),
          );
        } else if (roll < 0.85) {
          events.push(
            held(
              event(id, day, {
                calendarId,
                recurrenceId: day,
                status: "cancelled",
                repeat: null,
              }),
            ),
          );
        } else {
          events.push(held(event(id, day, { calendarId })));
        }
      }
      expect(ahead(events, calendars)).toEqual([]);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("one event with alarms expands once and rings both of its leads", () => {
    const loud = event("standup", "20261116", { alarms: notice(10, 0) });
    const solo = ahead([held(loud)]);
    expect(solo).toHaveLength(2);
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    expect(ahead([...alarmFree(600), held(loud)])).toEqual(solo);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a day of a series waiting for a change expands as well", () => {
    const spy = vi.spyOn(windowModule, "occurrencesIn");
    const quiet = held(event("quiet", "20261116"), {
      occurrenceEdits: [
        { at: String(Date.UTC(2026, 10, 16, 8, 0)), change: { title: "Renamed" }, waiting: "device" },
      ],
    });
    expect(ahead([quiet])).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
