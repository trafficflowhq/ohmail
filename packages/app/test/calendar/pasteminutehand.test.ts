import { describe, expect, it } from "vitest";
import { readerZones, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { copyFields, slotShift } from "../../src/calendar/event-copy.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";

const ZURICH = "Europe/Zurich";
const zones = readerZones();

function zoned(hour: number, minute: number, second: number) {
  const wall = { year: 2026, month: 12, day: 26, hour, minute, second };
  return { kind: "zoned" as const, tzid: ZURICH, wall };
}

function faceOf(): CalendarEventFace {
  const face = {
    id: "kiln-1",
    start: zoned(10, 0, 50),
    end: zoned(10, 30, 5),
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

describe("pasting into a calendar slot with seconds", () => {
  it("keeps the minute the slot selected, dropping the source's late seconds", () => {
    const face = faceOf();
    const shift = slotShift(face, { day: "2026-12-26", minute: 660 }, ZURICH, zones);
    expect(shift).not.toBeNull();
    const fields = copyFields(recordOf(), face, false, shift!, ZURICH, zones);
    expect(fields?.start).toEqual({ kind: "zoned", zone: ZURICH, value: "20261226T110000" });
    expect(fields?.end).toEqual({ kind: "zoned", zone: ZURICH, value: "20261226T112915" });
  });

  it("leaves the time alone when the destination day has no minute", () => {
    const face = faceOf();
    const shift = slotShift(face, { day: "2026-12-27" }, ZURICH, zones);
    expect(shift).not.toBeNull();
    const fields = copyFields(recordOf(), face, false, shift!, ZURICH, zones);
    expect(fields?.start).toEqual({ kind: "zoned", zone: ZURICH, value: "20261227T100050" });
    expect(fields?.end).toEqual({ kind: "zoned", zone: ZURICH, value: "20261227T103005" });
  });
});
