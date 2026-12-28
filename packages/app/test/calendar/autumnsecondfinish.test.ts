import { describe, expect, it } from "vitest";
import { readerZones, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { copyFields, slotShift } from "../../src/calendar/event-copy.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";

const ZURICH = "Europe/Zurich";
const zones = readerZones();

function zoned(day: number, hour: number, minute: number) {
  return {
    kind: "zoned" as const,
    tzid: ZURICH,
    wall: { year: 2026, month: 10, day, hour, minute, second: 0 },
  };
}

function faceOf(start: ReturnType<typeof zoned>, end: ReturnType<typeof zoned>): CalendarEventFace {
  return { id: "hearth-1", start, end } as unknown as CalendarEventFace;
}

function recordOf(): CalendarEventRecord {
  return {
    id: "hearth-1",
    calendarId: "cal-1",
    uid: "hearth-1",
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title: "Hearth check",
    notes: null,
    place: "Workshop",
    callLink: null,
    start: { kind: "instant", value: "20261025T003000Z" },
    end: { kind: "instant", value: "20261025T011500Z" },
    duration: null,
    startsAt: "2026-10-01T08:00:00Z",
    endsAt: "2026-10-01T08:00:00Z",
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
    updatedAt: "2026-10-01T08:00:00Z",
  };
}

function duplicateOf(face: CalendarEventFace) {
  const shift = slotShift(face, "next", ZURICH, zones);
  expect(shift).not.toBeNull();
  return copyFields(recordOf(), face, false, shift!, ZURICH, zones);
}

describe("duplicating across the autumn clock change", () => {
  it("copies into the second hour with a zoned start and an instant finish", () => {
    const fields = duplicateOf(faceOf(zoned(25, 1, 30), zoned(25, 2, 15)));
    expect(fields?.start).toEqual({ kind: "zoned", zone: ZURICH, value: "20261025T021500" });
    expect(fields?.end).toEqual({ kind: "instant", value: "20261025T010000Z" });
  });

  it("keeps both ends zoned the day before the change", () => {
    const fields = duplicateOf(faceOf(zoned(24, 1, 30), zoned(24, 2, 15)));
    expect(fields?.start).toEqual({ kind: "zoned", zone: ZURICH, value: "20261024T021500" });
    expect(fields?.end).toEqual({ kind: "zoned", zone: ZURICH, value: "20261024T030000" });
  });
});
