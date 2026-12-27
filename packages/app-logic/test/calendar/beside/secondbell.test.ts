/**
 * THE CALENDAR BESIDE MAIL ON A DAY THE CLOCK REPEATS AN HOUR: Zurich's autumn change puts one wall hour in the day
 * twice, so the wall minute alone cannot say whether a meeting is running or over. Its moments settle it.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { ShownOccurrence } from "../../../src/calendar/index.js";
import { todayRowsOf } from "../../../src/calendar/beside/index.js";

const ZURICH = "Europe/Zurich";
const ZONES = intlZones();
const DAY = "2026-10-25";
const moment = (iso: string) => Date.parse(iso);

/** One shown occurrence of a single, confirmed event on one's own calendar, timed by moments. */
function meeting(id: string, from: string, to: string): ShownOccurrence {
  return {
    occurrence: {
      uid: `${id}@here.test`,
      key: DAY,
      start: { kind: "instant", epochMs: moment(from) },
      end: { kind: "instant", epochMs: moment(to) },
      source: "single",
      event: {},
    },
    key: null,
    day: DAY,
    record: {
      id,
      title: id,
      status: "confirmed",
      recurrenceId: "",
      thisAndFuture: false,
      organizer: null,
      myAnswer: null,
      invitees: [],
    },
    series: null,
    writes: null,
    calendar: { id: "cal-1", access: "owner", color: null },
  } as unknown as ShownOccurrence;
}

const at = (iso: string, minute: number) => ({
  day: DAY,
  minute,
  zone: ZURICH,
  zones: ZONES,
  nowMs: moment(iso),
});

const running = meeting("running", "2026-10-25T00:15:00.000Z", "2026-10-25T01:30:00.000Z");
const later = meeting("later", "2026-10-25T01:10:00.000Z", "2026-10-25T01:30:00.000Z");
const early = meeting("early", "2026-10-25T00:10:00.000Z", "2026-10-25T00:30:00.000Z");
const all = [running, later, early];
const named = (rows: readonly { id: string; now: boolean }[]) =>
  Object.fromEntries(rows.map((r) => [r.id, r.now]));

describe("the list beside mail on a day the clock repeats an hour", () => {
  it("marks the running meeting on the first pass of the repeated hour and leaves the later one unmarked", () => {
    expect(named(todayRowsOf(all, at("2026-10-25T00:45:00.000Z", 165)))).toEqual({
      running: true,
      later: false,
    });
  });

  it("keeps both running on the second pass, and the finished one off the list", () => {
    expect(named(todayRowsOf(all, at("2026-10-25T01:15:00.000Z", 135)))).toEqual({
      running: true,
      later: true,
    });
  });

  it("lists nothing once the last meeting's end moment has passed", () => {
    expect(todayRowsOf(all, at("2026-10-25T01:30:00.000Z", 150))).toEqual([]);
  });

  it("keeps the early meeting as running on the first pass", () => {
    expect(named(todayRowsOf([early], at("2026-10-25T00:15:00.000Z", 135)))).toEqual({ early: true });
  });
});
