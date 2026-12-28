import { describe, expect, it } from "vitest";
import { faceOf, type FaceWords } from "../../src/calendar/faces.js";

const words: FaceWords = {
  busy: () => "Busy",
  waitingDevice: "Waiting",
  waitingProvider: "Saving",
  notSaved: "Not saved",
  replyUnconfirmed: "Checking",
};

function attendee(address: string, name: string) {
  return { address, name };
}

function makeEvent(
  organizer: { address: string; name?: string },
  invitees: { address: string; name?: string }[],
) {
  const record = {
    id: "e",
    calendarId: "cal-1",
    uid: "e@example.test",
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed" as const,
    title: "Lunch",
    notes: null,
    place: "Corner table",
    callLink: null,
    start: { kind: "date" as const, year: 2026, month: 12, day: 25 },
    end: { kind: "date" as const, year: 2026, month: 12, day: 26 },
    duration: null,
    startsAt: new Date(0),
    endsAt: new Date(0),
    occurrenceAt: null,
    repeat: null,
    busy: true,
    private: false,
    organizer,
    myAnswer: null,
    mailAnswer: null,
    heldBack: false,
    invitees,
    alarms: [],
    cut: false,
    writes: [],
    updatedAt: new Date(0),
  };
  return {
    occurrence: {
      uid: "e@example.test",
      key: "",
      source: "single",
      start: record.start,
      end: record.end,
      event: record,
    },
    key: null,
    day: "2026-12-25",
    record,
    series: null,
    writes: { waiting: null, refusal: null, refusedWriteId: null },
    calendar: { id: "cal-1", access: "reader", connectionId: "conn-1", subscribed: false },
  } as unknown as Parameters<typeof faceOf>[0];
}

describe("organizer seat appears once in guestPeople", () => {
  it("omits an attendee entry that has the same address key as the organizer", () => {
    const organizer = attendee("mia@example.org", "Mia");
    const invitees = [attendee("MIA@example.org", "Mia"), attendee("lee@example.org", "Lee")];
    const face = faceOf(makeEvent(organizer, invitees), new Map(), words, "neutral", null, false);
    expect(face.people).toEqual(["Mia", "Lee"]);
  });

  it("keeps a different name on the organizer's attendee entry in searchAddresses", () => {
    const organizer = attendee("mia@example.org", "Mia");
    const invitees = [attendee("MIA@example.org", "M. Rivera"), attendee("lee@example.org", "Lee")];
    const face = faceOf(makeEvent(organizer, invitees), new Map(), words, "neutral", null, false);
    expect(face.people).toEqual(["Mia", "Lee"]);
    expect(face.searchAddresses).toContain("M. Rivera");
    expect(face.searchAddresses).toContain("MIA@example.org");
  });

  it("does not suppress an attendee with a different address even if they have the same name", () => {
    const organizer = attendee("mia@example.org", "Mia");
    const invitees = [attendee("other@example.org", "Mia"), attendee("lee@example.org", "Lee")];
    const face = faceOf(makeEvent(organizer, invitees), new Map(), words, "neutral", null, false);
    expect(face.people).toEqual(["Mia", "Mia", "Lee"]);
    expect(face.searchAddresses).toEqual(["mia@example.org", "other@example.org", "lee@example.org"]);
  });
});
