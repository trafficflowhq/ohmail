import { describe, expect, it } from "vitest";
import { faceOf } from "../../src/calendar/faces.js";
import { calendarRecord, connectionRecord, UPDATED, ZURICH } from "../calsetup/world.js";

describe("calendar event faces", () => {
  it("keeps a newly created CalDAV event movable while its write is pending", () => {
    const record = {
      id: "new-event",
      calendarId: "cal-1",
      uid: "",
      recurrenceId: "",
      thisAndFuture: false,
      sequence: 0,
      status: "confirmed" as const,
      title: "Morning meeting",
      notes: null,
      place: null,
      callLink: null,
      start: { kind: "zoned" as const, value: "20261203T100000", zone: ZURICH },
      end: { kind: "zoned" as const, value: "20261203T110000", zone: ZURICH },
      duration: null,
      startsAt: UPDATED,
      endsAt: UPDATED,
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
      updatedAt: UPDATED,
    };
    const shown = {
      occurrence: {
        uid: "",
        key: "",
        source: "single",
        start: record.start,
        end: record.end,
        event: record,
      },
      key: null,
      day: "2026-12-03",
      record,
      series: null,
      writes: { waiting: "provider", refusal: null, refusedWriteId: null },
      calendar: calendarRecord(),
    } as const;
    const face = faceOf(
      shown,
      new Map([["conn-1", connectionRecord()]]),
      {
        busy: () => "Busy",
        waitingDevice: "Waiting",
        waitingProvider: "Saving",
        notSaved: "Not saved",
        replyUnconfirmed: "Checking",
      },
      "neutral",
      null,
      false,
    );
    expect(face.failedCreate).toBeUndefined();
    expect(face.pendingCreate).toBe(true);
    expect(face.timeEditable).toBe(true);
  });
});
