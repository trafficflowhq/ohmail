import { describe, expect, it } from "vitest";
import { DEFAULT_CHANNELS, decideNotices } from "../src/notifications.js";
import { noticeChoicesOf } from "../src/notices/choices.js";
import type { CalendarLook, CalendarSample, CalendarStanding, NoticeSample } from "../src/notices/gate.js";

/**
 * A move between a whole day and a time: the pair has no former hour to name, so the notice says
 * only the new time. Two times keep the former clock.
 */

const sample = (calendar: CalendarSample): NoticeSample =>
  ({ ohboxUnread: 0, screenerWaiting: 0, sends: new Map(), devices: { made: 1, revoked: 0, live: 1 }, calendar });

const cal = (standing: CalendarStanding): CalendarSample =>
  ({ invitations: new Set(), standing: new Map([["event", standing]]), answers: new Map(), found: new Set() });

/** A timed start on the twenty-seventh of the twelfth year of the sample's story. */
const timed = (hour: number): CalendarStanding => ({ startMs: Date.UTC(2026, 11, 27, hour), status: "confirmed" });

/** A whole day as the sample holds it: a wall date, no hour of its own. */
const wholeDay: CalendarStanding = {
  startMs: Date.UTC(2026, 11, 27, 0),
  readerTime: { kind: "date", value: "2026-12-27" },
  status: "confirmed",
};

/** The look a notice is made with: the event as the new sample shows it, tomorrow's clock at the hour a start names. */
const lookOf = (nextAllDay: boolean): CalendarLook => ({
  event: () => ({ noticed: { id: "event", title: "Class", private: false, heldBack: false }, allDay: nextAllDay }),
  found: () => null,
  clock: (ms: number) => ({ hour: new Date(ms).getUTCHours(), minute: 0, day: "tomorrow" }),
});

const CHOICES = { ...noticeChoicesOf(DEFAULT_CHANNELS, null, { ohcalPhone: false }), cal_change: true };

const turn = (was: CalendarStanding, now: CalendarStanding, nextAllDay: boolean) =>
  decideNotices(
    sample(cal(was)),
    sample(cal(now)),
    CHOICES,
    "granted",
    ["cal_change"],
    lookOf(nextAllDay),
  );

const moved = (atHour: number, allDay: boolean, was: { hour: number; minute: number; day: string } | null) => ({
  kind: "cal_change", change: "moved", eventId: "event", label: { as: "title", text: "Class" },
  at: { hour: atHour, minute: 0, day: "tomorrow" },
  ...(was === null ? { was: null } : { was }),
  allDay,
});

describe("a move between a whole day and a time", () => {
  it("a whole-day event given a time says the new time and invents no former midnight", () => {
    expect(turn(wholeDay, timed(9), false)).toEqual([moved(9, false, null)]);
  });

  it("a time given to a whole day says the new time and drops a clock the pair cannot share", () => {
    expect(turn(timed(9), wholeDay, true)).toEqual([moved(0, true, null)]);
  });

  it("a time moved to another time keeps its former clock", () => {
    expect(turn(timed(9), timed(11), false)).toEqual([moved(11, false, { hour: 9, minute: 0, day: "tomorrow" })]);
  });
});