import { describe, expect, it } from "vitest";
import { faceOf, type FaceWords } from "../../src/calendar/faces.js";

const words: FaceWords = {
  busy: () => "Busy",
  waitingDevice: "Waiting",
  waitingProvider: "Saving",
  notSaved: "Not saved",
  replyUnconfirmed: "Checking",
};

let nameReads = 0;

function guest(address: string, name: string) {
  return {
    address,
    get name(): string {
      nameReads += 1;
      return name;
    },
  };
}

function shownWith(organizer: ReturnType<typeof guest> | undefined, invitees: ReturnType<typeof guest>[]) {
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

function build(organizer: ReturnType<typeof guest> | undefined, invitees: ReturnType<typeof guest>[]) {
  nameReads = 0;
  const face = faceOf(shownWith(organizer, invitees), new Map(), words, "neutral", null, false);
  return { face, nameReads };
}

describe("guest names and addresses when a face is built", () => {
  it("reads each person's name once and keeps the name beside its address", () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => `${x}@example.invalid`);
    const { face, nameReads: reads } = build(guest(a, " Host "), [
      guest(b, " "),
      guest(c, "Mia"),
      guest(d, "Mia"),
    ]);
    expect(face.people).toEqual([" Host ", b, "Mia", "Mia"]);
    expect(face.searchAddresses).toEqual([a, c, d]);
    expect(reads).toBe(4);
  });

  it("shows only the address of a blank guest and no search addresses", () => {
    const b = "b@example.invalid";
    const { face } = build(undefined, [guest(b, " ")]);
    expect(face.people).toEqual([b]);
    expect("searchAddresses" in face).toBe(false);
  });
});
