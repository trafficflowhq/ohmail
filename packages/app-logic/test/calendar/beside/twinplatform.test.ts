/**
 * TWO POINT TRAINS IN THE REPEATED HOUR OF THE ZURICH SWITCH DAY: start equals end, so each is a
 * single moment. Each must stay "now" for exactly its own occupied minute and leave after it.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { ShownOccurrence } from "../../../src/calendar/index.js";
import { comingUpOf, todayRowsOf } from "../../../src/calendar/beside/index.js";

const GUEST = "twin.guest@beside.test";
const ZONES = intlZones();
const DAY = "2026-10-25";

/** One shown occurrence of a single, confirmed point event the guest is invited to. */
function meeting(id: string, title: string, at: string): ShownOccurrence {
  const ms = Date.parse(at);
  return {
    occurrence: {
      uid: `${id}@here.test`,
      key: DAY,
      start: { kind: "instant", epochMs: ms },
      end: { kind: "instant", epochMs: ms },
      source: "single",
      event: {},
    },
    key: null,
    day: DAY,
    record: {
      id,
      title,
      status: "confirmed",
      recurrenceId: "",
      thisAndFuture: false,
      organizer: null,
      myAnswer: null,
      invitees: [{ address: GUEST }],
    },
    series: null,
    writes: null,
    calendar: { id: "cal-1", access: "owner", color: null },
  } as unknown as ShownOccurrence;
}

const trains = [
  meeting("early", "Departure", "2026-10-25T00:30:00.000Z"),
  meeting("late", "Departure", "2026-10-25T01:30:00.000Z"),
];

const clockAt = (at: string, minute: number) => ({
  day: DAY,
  minute,
  zone: "Europe/Zurich",
  zones: ZONES,
  nowMs: Date.parse(at),
});

const listed = (rows: readonly { id: string; now: boolean }[]) => rows.map((r) => [r.id, r.now]);

describe("two point trains in the repeated hour", () => {
  it("keeps only the later train while either wall minute still lies ahead", () => {
    for (const [at, minute] of [
      ["2026-10-25T00:45:00.000Z", 165],
      ["2026-10-25T01:15:00.000Z", 135],
    ] as const) {
      const now = clockAt(at, minute);
      expect(listed(todayRowsOf(trains, now))).toEqual([["late", false]]);
      expect(listed(comingUpOf(trains, GUEST, 3, now))).toEqual([["late", false]]);
    }
  });

  it("shows the later train as now during its own minute", () => {
    const now = clockAt("2026-10-25T01:30:00.000Z", 150);
    expect(listed(todayRowsOf(trains, now))).toEqual([["late", true]]);
    expect(listed(comingUpOf(trains, GUEST, 3, now))).toEqual([["late", true]]);
  });

  it("drops both once the later minute has passed", () => {
    const now = clockAt("2026-10-25T01:31:00.000Z", 151);
    expect(todayRowsOf(trains, now)).toEqual([]);
    expect(comingUpOf(trains, GUEST, 3, now)).toEqual([]);
  });
});
