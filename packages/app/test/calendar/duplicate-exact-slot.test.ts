import { describe, expect, it } from "vitest";
import { readerZones, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { copyFields, slotShift } from "../../src/calendar/event-copy.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";

const ZURICH = "Europe/Zurich";
const zones = readerZones();
const instant = (stamp: string) => ({ kind: "instant" as const, epochMs: Date.parse(stamp) });

function faceOf(start: string, end: string): CalendarEventFace {
  return {
    id: "dup-1",
    recordId: "dup-1",
    start: instant(start),
    end: instant(end),
    title: "Kiln check",
    tone: "neutral",
    state: "plain",
    repeats: null,
    viewOnly: false,
    waits: false,
    status: null,
    second: null,
    people: [],
    notes: null,
  };
}

function recordOf(): CalendarEventRecord {
  return {
    id: "dup-1",
    calendarId: "cal-1",
    uid: "dup-1",
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title: "Kiln check",
    notes: null,
    place: "Workshop",
    callLink: null,
    start: { kind: "instant", value: "20261025T003000Z" },
    end: { kind: "instant", value: "20261025T011500Z" },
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

describe("duplicating an exact slot keeps its instant", () => {
  it("moves an October pair past the clock change by its exact length", () => {
    const face = faceOf("2026-10-25T00:30:00Z", "2026-10-25T01:15:00Z");
    const fields = duplicateOf(face);
    expect(fields?.start).toEqual({ kind: "instant", value: "20261025T011500Z" });
    expect(fields?.end).toEqual({ kind: "instant", value: "20261025T020000Z" });
  });

  it("keeps the seconds of a December pair", () => {
    const face = faceOf("2026-12-26T10:00:50Z", "2026-12-26T10:30:05Z");
    const fields = duplicateOf(face);
    expect(fields?.start).toEqual({ kind: "instant", value: "20261226T103005Z" });
    expect(fields?.end).toEqual({ kind: "instant", value: "20261226T105920Z" });
  });

  it("still shifts an explicit paste by wall minutes", () => {
    const face = faceOf("2026-12-26T10:00:50Z", "2026-12-26T10:30:05Z");
    const fields = copyFields(recordOf(), face, false, { days: 0, minutes: 30 }, ZURICH, zones);
    expect(fields?.start).toEqual({ kind: "instant", value: "20261226T103050Z" });
  });
});
