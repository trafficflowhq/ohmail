/**
 * THE CALENDAR BESIDE MAIL TO THE LAST SECOND: a floating meeting stands beside mail until the moment its
 * end says, seconds and all — not only to the whole minute — and not before its start moment.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { ShownOccurrence } from "../../../src/calendar/index.js";
import { todayRowsOf } from "../../../src/calendar/beside/index.js";

const DAY = "2026-12-28";
const ZONES = intlZones();

/** One single, confirmed event written without a zone: from half past the hour to half past the next hour. */
function chime(hour: number): ShownOccurrence {
  return {
    occurrence: {
      uid: "chime@here.test",
      key: DAY,
      start: { kind: "floating", wall: { year: 2026, month: 12, day: 28, hour, minute: 0, second: 30 } },
      end: {
        kind: "floating",
        wall: { year: 2026, month: 12, day: 28, hour: hour + 1, minute: 0, second: 30 },
      },
      source: "single",
      event: {},
    },
    key: null,
    day: DAY,
    record: {
      id: "chime",
      title: "chime",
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

const all = [chime(9)];

const at = (minute: number) => ({
  day: DAY,
  minute,
  zone: "UTC",
  zones: ZONES,
  nowMs: Date.UTC(2026, 11, 28, 0, minute),
});

describe("the list beside mail keeps a floating meeting until its last second", () => {
  it("does not mark the meeting before its start moment", () => {
    expect(todayRowsOf(all, at(540)).map((r) => r.now)).toEqual([false]);
  });

  it("marks it running through the half minute after its end minute began", () => {
    expect(todayRowsOf(all, at(600)).map((r) => r.now)).toEqual([true]);
  });

  it("lists nothing once the end moment has passed", () => {
    expect(todayRowsOf(all, at(601)).map((r) => r.now)).toEqual([]);
  });
});
