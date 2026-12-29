import { describe, expect, it } from "vitest";
import { readerZones, type CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { copyFields, slotShift } from "../../src/calendar/event-copy.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";

const CHICAGO = "America/Chicago";
const NEW_YORK = "America/New_York";
const ZURICH = "Europe/Zurich";
const zones = readerZones();

type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function zoned(tzid: string, wall: Wall) {
  return { kind: "zoned" as const, tzid, wall };
}

function faceOf(start: CalendarEventFace["start"], end: CalendarEventFace["end"]): CalendarEventFace {
  return { id: "lantern-4", start, end } as unknown as CalendarEventFace;
}

function recordOf(): CalendarEventRecord {
  return {
    id: "lantern-4",
    calendarId: "cal-4",
    uid: "lantern-4",
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title: "Lantern check",
    notes: null,
    place: "Workshop",
    callLink: null,
    start: { kind: "instant", value: "20261001T080000Z" },
    end: { kind: "instant", value: "20261001T080000Z" },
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

function duplicateOf(face: CalendarEventFace, viewer: string) {
  const shift = slotShift(face, "next", viewer, zones);
  expect(shift).not.toBeNull();
  return copyFields(recordOf(), face, false, shift!, viewer, zones);
}

describe("duplicating while a clock changes that night", () => {
  it("starts a zoned copy at the instant the original ends, in the event's own zone", () => {
    const fields = duplicateOf(
      faceOf(
        zoned(NEW_YORK, { year: 2026, month: 10, day: 24, hour: 20, minute: 30, second: 0 }),
        zoned(NEW_YORK, { year: 2026, month: 10, day: 24, hour: 21, minute: 15, second: 0 }),
      ),
      ZURICH,
    );
    expect(fields?.start).toEqual({ kind: "zoned", zone: NEW_YORK, value: "20261024T211500" });
    expect(fields?.end).toEqual({ kind: "zoned", zone: NEW_YORK, value: "20261024T220000" });
  });

  it("keeps a copy over midnight into the repeated hour instead of refusing it", () => {
    const fields = duplicateOf(
      faceOf(
        zoned(CHICAGO, { year: 2026, month: 10, day: 31, hour: 22, minute: 30, second: 0 }),
        zoned(NEW_YORK, { year: 2026, month: 11, day: 1, hour: 1, minute: 0, second: 0 }),
      ),
      NEW_YORK,
    );
    expect(fields).not.toBeNull();
    expect(fields?.start).toEqual({ kind: "zoned", zone: NEW_YORK, value: "20261101T010000" });
    expect(fields?.end).toEqual({ kind: "instant", value: "20261101T063000Z" });
  });

  it("gives a floating meeting the way it gives today", () => {
    const fields = duplicateOf(
      faceOf(
        { kind: "floating", wall: { year: 2026, month: 10, day: 20, hour: 18, minute: 0, second: 0 } },
        { kind: "floating", wall: { year: 2026, month: 10, day: 20, hour: 19, minute: 0, second: 0 } },
      ),
      ZURICH,
    );
    expect(fields?.start).toEqual({ kind: "floating", value: "20261020T190000" });
    expect(fields?.end).toEqual({ kind: "floating", value: "20261020T200000" });
  });

  it("gives a whole-day meeting the way it gives today", () => {
    const fields = duplicateOf(
      faceOf(
        { kind: "date", year: 2026, month: 10, day: 20 },
        { kind: "date", year: 2026, month: 10, day: 21 },
      ),
      ZURICH,
    );
    expect(fields?.start).toEqual({ kind: "date", value: "20261020" });
    expect(fields?.end).toEqual({ kind: "date", value: "20261021" });
  });
});
