import { describe, expect, it } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { faceOf, type FaceWords } from "../../src/calendar/faces.js";
import { asLetterSays } from "../../src/calendar/later-letters.js";
import { findCalendarEvents } from "../../src/calsearch/find.js";

const words: FaceWords = {
  busy: () => "Busy",
  waitingDevice: "Waiting",
  waitingProvider: "Saving",
  notSaved: "Not saved",
  replyUnconfirmed: "Checking",
  later: () => ({ id: "b", cancelled: false, text: "Changed" }),
};

const record = {
  id: "e",
  calendarId: "cal-1",
  status: "confirmed" as const,
  title: "Lunch",
  place: "Rosenhof",
  notes: null,
  organizer: null,
  invitees: [],
  myAnswer: null,
  mailAnswer: null,
  uid: "e@example.test",
  start: { kind: "date" as const, year: 2026, month: 12, day: 25 },
  end: { kind: "date" as const, year: 2026, month: 12, day: 26 },
  writes: [],
  updatedAt: new Date(0),
};

const shown = {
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

const face = asLetterSays(faceOf(shown, new Map(), words, "neutral", null, false));
const busyFace = asLetterSays(
  faceOf(
    { ...shown, calendar: { ...shown.calendar, access: "busy" } } as Parameters<typeof faceOf>[0],
    new Map(),
    words,
    "neutral",
    null,
    false,
  ),
);

describe("the place stays findable after a change letter", () => {
  it("Rosenhof and Changed each find the same single drawn face", () => {
    const byPlace = findCalendarEvents("Rosenhof", [face], "2026-12-25", "UTC", readerZones());
    const byWord = findCalendarEvents("Changed", [face], "2026-12-25", "UTC", readerZones());
    expect(byPlace.hits).toHaveLength(1);
    expect(byWord.hits).toHaveLength(1);
    expect(byPlace.hits[0]?.item).toBe(face);
    expect(byWord.hits[0]?.item).toBe(face);
    expect(face.second).toBe("Changed");
  });

  it("finds nothing by the place while the calendar is busy", () => {
    const result = findCalendarEvents("Rosenhof", [busyFace], "2026-12-25", "UTC", readerZones());
    expect(result.hits).toHaveLength(0);
  });
});
