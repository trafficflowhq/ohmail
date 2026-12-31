import { describe, expect, it } from "vitest";
import { faceOf } from "../../src/calendar/faces.js";
import { previewOfDraft, startDraft } from "../../src/calendar/event-draft.js";
import { calendarRecord, connectionRecord, UPDATED, ZURICH } from "../calsetup/world.js";

describe("calendar event faces", () => {
  it("keeps the draft chip key when it becomes the queued event", () => {
    const face = previewOfDraft(
      {
        ...startDraft("2026-12-03", 600),
        title: "Morning meeting",
        from: "10:00",
        to: "11:00",
        zone: ZURICH,
      },
      calendarRecord(),
      ZURICH,
      "New event",
      "neutral",
      "event-123",
    );
    expect(face?.id).toBe("event-123");
    expect(face?.recordId).toBe("event-123");
  });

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

  it.each(["accepted", "tentative", "declined"] as const)(
    "says the %s answer mailed for a personal copy, which has no organizer and no provider answer",
    (answer) => {
      const record = {
        id: "mailed-copy",
        calendarId: "cal-1",
        uid: "mailed-copy@studio.test",
        recurrenceId: "",
        thisAndFuture: false,
        sequence: 0,
        status: "confirmed" as const,
        title: "Quarterly planning",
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
        busy: answer !== "declined",
        private: false,
        organizer: null,
        myAnswer: null,
        mailAnswer: answer,
        heldBack: false,
        invitees: [],
        alarms: [],
        cut: false,
        writes: [],
        updatedAt: UPDATED,
      };
      const shown = {
        occurrence: {
          uid: record.uid,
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
        writes: { waiting: null, refusal: null, refusedWriteId: null },
        calendar: calendarRecord(),
      } as const;
      const words = {
        busy: () => "Busy",
        waitingDevice: "",
        waitingProvider: "",
        notSaved: "",
        replyUnconfirmed: "",
      };
      const face = faceOf(shown, new Map([["conn-1", connectionRecord()]]), words, "neutral", null, false);
      expect(face.said).toEqual({ answer, apart: false });
      expect(face.waits).toBe(false);
      expect(face.state).toBe(answer === "tentative" ? "maybe" : "plain");
      const { mailAnswer: _mailed, ...unanswered } = record;
      expect(
        faceOf({ ...shown, record: unanswered }, new Map(), words, "neutral", null, false).said,
      ).toBeUndefined();
    },
  );

  const faceWords = {
    busy: () => "Busy",
    waitingDevice: "Waiting",
    waitingProvider: "Saving",
    notSaved: "Not saved",
    replyUnconfirmed: "Checking",
  };

  function shownOn(calendar: ReturnType<typeof calendarRecord>) {
    const record = {
      id: "kiln-day",
      calendarId: calendar.id,
      uid: "kiln-day",
      recurrenceId: "",
      thisAndFuture: false,
      sequence: 0,
      status: "confirmed" as const,
      title: "Kiln check",
      notes: null,
      place: null,
      callLink: null,
      start: { kind: "zoned" as const, value: "20261116T090000", zone: ZURICH },
      end: { kind: "zoned" as const, value: "20261116T100000", zone: ZURICH },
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
    return {
      occurrence: {
        uid: record.uid,
        key: "",
        source: "single" as const,
        start: record.start,
        end: record.end,
        event: record,
      },
      key: null,
      day: "2026-11-16",
      record,
      series: null,
      writes: { waiting: null, refusal: null, refusedWriteId: null },
      calendar,
    };
  }

  it("says a waiting sign-in on the face of an owner's calendar", () => {
    const face = faceOf(
      shownOn(calendarRecord()),
      new Map([["conn-1", connectionRecord({ status: "reconnect" })]]),
      faceWords,
      "neutral",
      null,
      false,
    );
    expect(face.viewOnly).toBe(true);
    expect(face.viewOnlyReason).toBeUndefined();
    expect(face.signInNeeded).toBe(true);
  });

  it("says no waiting sign-in on a healthy connection or on another read-only reason", () => {
    const waiting = new Map([["conn-1", connectionRecord({ status: "reconnect" })]]);
    const healthy = new Map([["conn-1", connectionRecord()]]);
    const face = (calendar: ReturnType<typeof calendarRecord>, connections: typeof waiting) =>
      faceOf(shownOn(calendar), connections, faceWords, "neutral", null, false);
    expect(face(calendarRecord(), healthy).signInNeeded).toBeUndefined();
    const subscription = face(calendarRecord({ subscribed: true }), waiting);
    expect(subscription.viewOnlyReason).toBe("subscription");
    expect(subscription.signInNeeded).toBeUndefined();
    const reader = face(calendarRecord({ access: "reader" }), waiting);
    expect(reader.viewOnlyReason).toBe("permission");
    expect(reader.signInNeeded).toBeUndefined();
    const busy = face(calendarRecord({ access: "busy" }), waiting);
    expect(busy.viewOnlyReason).toBe("busy");
    expect(busy.signInNeeded).toBeUndefined();
  });

  it("says a new event the server refused is not saved, whatever the calendar's access", () => {
    const calendar = calendarRecord({ access: "reader" });
    const connections = new Map([["conn-1", connectionRecord()]]);
    const shown = shownOn(calendar);
    const kept = faceOf(
      {
        ...shown,
        writes: { waiting: null, refusal: "calendar_read_only", refusedWriteId: null, neverSent: true },
      },
      connections,
      faceWords,
      "neutral",
      null,
      false,
    );
    expect(kept.failedCreate).toBe("calendar_read_only");
    expect(kept.viewOnly).toBe(false);
    expect(kept.viewOnlyReason).toBeUndefined();
    expect(kept.timeEditable).toBe(false);
    const same = faceOf(
      { ...shown, writes: { waiting: null, refusal: "calendar_read_only", refusedWriteId: null } },
      connections,
      faceWords,
      "neutral",
      null,
      false,
    );
    expect(same.failedCreate).toBeUndefined();
    expect(same.viewOnly).toBe(true);
    expect(same.viewOnlyReason).toBe("permission");
  });
});
