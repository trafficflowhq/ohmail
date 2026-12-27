/** A late sync must not announce yesterday's suggestions: only a start on the reader's own today is news. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { NOTICE_KINDS, decideNotices, noticeChoicesOf, type NoticeSample } from "@ohmail/client-engine";
import type { CalendarSuggestionRecord } from "@ohmail/wire";
import { calendarReadsOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, suggestion } from "./invitations/fixtures.js";

const zones = intlZones();
const ON = {
  ...noticeChoicesOf(null, null, { ohcalPhone: false }),
  cal_invitation: true,
  cal_change: true,
  cal_answer: true,
  cal_found: true,
};
/** Friday 20 November, 23:05 UTC: already the 21st, 00:05, in Zurich. */
const LATE_NIGHT = Date.UTC(2026, 10, 20, 23, 5);
/** Saturday 21 November, 11:00 UTC: noon local in Zurich. */
const NOON = Date.UTC(2026, 10, 21, 11);

const zurichDay = (clock: string) => ({ kind: "zoned" as const, value: `20261121T${clock}`, zone: ZURICH });

/** A proposal starting nine on the 21st in Zurich, so it is today at both instants above. */
const todayFound = (): CalendarSuggestionRecord =>
  suggestion("today", "calendar", {
    proposed: {
      title: "Found today",
      start: zurichDay("090000"),
      end: zurichDay("100000"),
      place: "Kunsthalle",
    },
  });

/** One shell over mutable suggestions, taking sync turns as the caller does: each turn the gate over the last. */
function session() {
  const suggestions: CalendarSuggestionRecord[] = [];
  const reads = calendarReadsOf({
    liveScope: () => "calendar-account",
    ownAddresses: () => [OWN],
    suggestions: () => suggestions,
    events: () => [],
    calendars: () => [calendarOf()],
    zone: () => ZURICH,
    zones,
    showTitles: () => true,
    acts: [],
  });
  let before: NoticeSample | null = null;
  return {
    suggestions,
    reads,
    get last() {
      return before;
    },
    turn(nowMs: number) {
      const change = reads.changes(before, nowMs);
      if (change === null) throw new Error("no calendar sample");
      const after: NoticeSample = {
        ohboxUnread: 0,
        screenerWaiting: 0,
        sends: new Map(),
        devices: null,
        calendar: change.sample,
      };
      const said = decideNotices(before, after, ON, "granted", NOTICE_KINDS, change.look);
      before = after;
      return said;
    },
  };
}

describe("found notices after a late sync", () => {
  it("says nothing about a suggestion whose day is already gone", () => {
    const s = session();
    s.turn(LATE_NIGHT);
    s.suggestions.push(suggestion("old", "data"));
    expect(s.turn(LATE_NIGHT)).toEqual([]);
    // Kept in the sample: a travel back to the 20th must still find it new.
    expect(s.reads.changes(s.last, LATE_NIGHT)?.sample.found).toEqual(new Set(["old"]));
  });

  it("announces the today proposal and skips the gone one", () => {
    const s = session();
    s.turn(LATE_NIGHT);
    s.suggestions.push(suggestion("old", "data"), todayFound());
    expect(s.turn(LATE_NIGHT)).toEqual([
      { kind: "cal_found", count: 1, at: { hour: 9, minute: 0, day: "today" } },
    ]);
  });

  it("keeps today alone eligible at noon local", () => {
    const s = session();
    s.turn(NOON);
    s.suggestions.push(todayFound());
    expect(s.turn(NOON)).toEqual([{ kind: "cal_found", count: 1, at: { hour: 9, minute: 0, day: "today" } }]);
  });
});
