import { describe, expect, it } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { faceOf, type FaceWords } from "../../src/calendar/faces.js";
import { findCalendarEvents } from "../../src/calsearch/find.js";

const words: FaceWords = {
  busy: () => "Busy",
  waitingDevice: "Waiting",
  waitingProvider: "Saving",
  notSaved: "Not saved",
  replyUnconfirmed: "Checking",
};

const record = {
  id: "e",
  calendarId: "cal-1",
  uid: "e@example.test",
  recurrenceId: "",
  thisAndFuture: false,
  sequence: 0,
  status: "confirmed" as const,
  title: "Lunch",
  notes: "Bring a pen",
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
  organizer: { name: "Max", address: "studio@example.test" },
  myAnswer: null,
  mailAnswer: null,
  heldBack: false,
  invitees: [{ address: "pottery@example.test", name: "Pat" }],
  alarms: [],
  cut: false,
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

const face = faceOf(shown, new Map(), words, "neutral", null, false);
const busyFace = faceOf(
  { ...shown, calendar: { ...shown.calendar, access: "busy" } } as Parameters<typeof faceOf>[0],
  new Map(),
  words,
  "neutral",
  null,
  false,
);

describe("a named guest keeps its address findable", () => {
  it.each(["studio", "pottery"])("the search finds the Lunch event by %s", (q) => {
    const result = findCalendarEvents(q, [face], "2026-12-25", "UTC", readerZones());
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.item).toBe(face);
  });

  it("shows the names, not the addresses", () => {
    expect(face.people).toEqual(["Max", "Pat"]);
  });

  it("finds nothing while the calendar is busy", () => {
    const result = findCalendarEvents("pottery", [busyFace], "2026-12-25", "UTC", readerZones());
    expect(result.hits).toHaveLength(0);
  });
});
