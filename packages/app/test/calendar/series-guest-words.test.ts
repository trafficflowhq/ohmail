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

function ruleShown(key: string, day: number, record: ReturnType<typeof shownWith>["record"]) {
  const start = { kind: "date" as const, year: 2026, month: 2, day };
  const end = { kind: "date" as const, year: 2026, month: 2, day: day + 1 };
  return {
    occurrence: { uid: "series@example.test", key: "", source: "rule", start, end, event: record },
    key,
    day: `2026-02-${String(day).padStart(2, "0")}`,
    record,
    series: null,
    writes: { waiting: null, refusal: null, refusedWriteId: null },
    calendar: { id: "cal-1", access: "reader", connectionId: "conn-1", subscribed: false },
  } as unknown as Parameters<typeof faceOf>[0];
}

function shownWith(organizer: ReturnType<typeof guest> | undefined, invitees: ReturnType<typeof guest>[]) {
  return {
    id: "e",
    status: "confirmed" as const,
    title: "Lunch",
    notes: null,
    place: "Corner table",
    start: { kind: "date" as const, year: 2026, month: 2, day: 9 },
    end: { kind: "date" as const, year: 2026, month: 2, day: 10 },
    busy: true,
    organizer,
    myAnswer: null,
    mailAnswer: null,
    invitees,
    writes: [],
    updatedAt: new Date(0),
  };
}

describe("one guest lookup per recurring meeting when search builds its faces", () => {
  it("reads the names of two occurrences on one record once between them", () => {
    const host = guest("host@example.invalid", " Host ");
    const guestOne = guest("guest@example.invalid", "Guest");
    const record = shownWith(host, [guestOne]);
    const first = ruleShown("20260209T100000Z", 9, record);
    const second = ruleShown("20260216T100000Z", 16, record);
    const map = new Map();
    nameReads = 0;
    const firstFace = faceOf(first, new Map(), words, "neutral", null, false, map);
    const secondFace = faceOf(second, new Map(), words, "neutral", null, false, map);
    expect(nameReads).toBe(2);
    expect(firstFace.people).toEqual([" Host ", "Guest"]);
    expect(firstFace.searchAddresses).toEqual(["host@example.invalid", "guest@example.invalid"]);
    expect(secondFace.people).toEqual([" Host ", "Guest"]);
    expect(secondFace.searchAddresses).toEqual(["host@example.invalid", "guest@example.invalid"]);
    expect(firstFace.id).not.toBe(secondFace.id);
    expect(firstFace.start).toEqual(first.occurrence.start);
    expect(secondFace.start).toEqual(second.occurrence.start);
  });

  it("keeps a later copy of a record's people to its own key, and a busy face reads no name", () => {
    const host = guest("host@example.invalid", " Host ");
    const guestOne = guest("guest@example.invalid", "Guest");
    const record = shownWith(host, [guestOne]);
    const first = ruleShown("20260209T100000Z", 9, record);
    nameReads = 0;
    const map = new Map();
    faceOf(first, new Map(), words, "neutral", null, false, map);
    const replacement = { ...record, invitees: [guest("new@example.invalid", "Newcomer")] };
    const changed = ruleShown("20260209T100000Z", 9, replacement);
    const changedFace = faceOf(changed, new Map(), words, "neutral", null, false, map);
    expect(changedFace.people).toEqual([" Host ", "Newcomer"]);
    expect(changedFace.searchAddresses).toEqual(["host@example.invalid", "new@example.invalid"]);
    expect(changedFace.people).not.toContain("Guest");
    expect(changedFace.searchAddresses).not.toContain("guest@example.invalid");
    const busyShown = ruleShown("20260209T100000Z", 9, record);
    busyShown.calendar = { ...busyShown.calendar, access: "busy" };
    const busyFace = faceOf(busyShown, new Map(), words, "neutral", null, false, map);
    expect(busyFace.people).toEqual([]);
    expect("searchAddresses" in busyFace).toBe(false);
  });
});
