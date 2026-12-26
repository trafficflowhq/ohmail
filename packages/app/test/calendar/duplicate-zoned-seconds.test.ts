import { describe, expect, it } from "vitest";
import { readerZones, wallSpanOf, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { copyFields, slotShift } from "../../src/calendar/event-copy.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";

const ZURICH = "Europe/Zurich";
const zones = readerZones();

function zoned(hour: number, minute: number, second: number) {
  const wall = { year: 2026, month: 12, day: 26, hour, minute, second };
  return { kind: "zoned" as const, tzid: ZURICH, wall };
}

function faceOf(startSecond: number, endSecond: number): CalendarEventFace {
  const face = {
    id: "kiln-1",
    start: zoned(10, 0, startSecond),
    end: zoned(10, 30, endSecond),
  };
  return face as unknown as CalendarEventFace;
}

function recordOf(): CalendarEventRecord {
  return {
    id: "kiln-1",
    calendarId: "cal-1",
    uid: "kiln-1",
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title: "Kiln check",
    notes: null,
    place: "Workshop",
    callLink: null,
    start: { kind: "instant", value: "20261226T090000Z" },
    end: { kind: "instant", value: "20261226T093000Z" },
    duration: null,
    startsAt: "2026-12-01T08:00:00Z",
    endsAt: "2026-12-01T08:00:00Z",
    occurrenceAt: null,
    repeat: null,
    busy: true,
    private: false,
    organizer: null,
    myAnswer: null,
    heldBack: false,
    invitees: [],
    alarms: [],
    cut: false,
    writes: [],
    updatedAt: "2026-12-01T08:00:00Z",
  };
}

function duplicateOf(face: CalendarEventFace) {
  const shift = slotShift(face, "next", ZURICH, zones);
  expect(shift).not.toBeNull();
  return copyFields(recordOf(), face, false, shift!, ZURICH, zones);
}

describe("duplicating a zoned event with seconds", () => {
  it("starts the copy at the second the original ends, late seconds", () => {
    const face = faceOf(50, 5);
    const fields = duplicateOf(face);
    expect(fields?.start).toEqual({ kind: "zoned", zone: ZURICH, value: "20261226T103005" });
    expect(fields?.end).toEqual({ kind: "zoned", zone: ZURICH, value: "20261226T105920" });
  });

  it("starts the copy at the second the original ends, early seconds", () => {
    const face = faceOf(5, 50);
    const fields = duplicateOf(face);
    expect(fields?.start).toEqual({ kind: "zoned", zone: ZURICH, value: "20261226T103050" });
    expect(fields?.end).toEqual({ kind: "zoned", zone: ZURICH, value: "20261226T110135" });
  });

  it("keeps the default grid span at whole minutes", () => {
    const span = wallSpanOf(faceOf(50, 5), ZURICH, zones);
    expect(span !== null && span.to - span.from).toBe(30);
  });
});
