import { expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { faceOf } from "../../src/calendar/faces.js";
import { overlapTags } from "../../src/calendar/overlap-tags.js";
import type { Text } from "../../src/text/index.js";
import { calendarRecord, UPDATED } from "../calsetup/world.js";

const zones = readerZones();
const say = vi.fn(
  (_key: string, values?: { title?: string }) => values?.title ?? "overlap",
) as unknown as Text;

const words = {
  busy: () => "Busy",
  waitingDevice: "",
  waitingProvider: "",
  notSaved: "",
  replyUnconfirmed: "",
};

/** An occurrence of one day at 09:00–10:00 UTC, marked busy or free as given. */
function shownOf(title: string, busy: boolean) {
  const record = {
    id: title,
    calendarId: "cal-1",
    uid: title,
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed" as const,
    title,
    notes: null,
    place: null,
    callLink: null,
    start: { kind: "instant" as const, epochMs: Date.UTC(2026, 11, 3, 9) },
    end: { kind: "instant" as const, epochMs: Date.UTC(2026, 11, 3, 10) },
    duration: null,
    startsAt: UPDATED,
    endsAt: UPDATED,
    occurrenceAt: null,
    repeat: null,
    busy,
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
      uid: title,
      key: "",
      source: "single" as const,
      start: record.start,
      end: record.end,
      event: record,
    },
    key: null,
    day: "2026-12-03",
    record,
    series: null,
    writes: { waiting: null, refusal: null, refusedWriteId: null },
    calendar: calendarRecord({ access: "reader" }),
  } as unknown as Parameters<typeof faceOf>[0];
}

it("gives no conflict warning to a meeting marked free", () => {
  const work = faceOf(shownOf("Work", true), new Map(), words, "neutral", null, false);
  const reminder = faceOf(shownOf("Reminder", false), new Map(), words, "neutral", null, false);
  expect(overlapTags(work, [work, reminder], "UTC", zones, say)).toEqual([]);
  expect(overlapTags(reminder, [work, reminder], "UTC", zones, say)).toEqual([]);
  expect(reminder.title).toBe("Reminder");
});

it("still warns when the neighbour is marked busy", () => {
  const work = faceOf(shownOf("Work", true), new Map(), words, "neutral", null, false);
  const reminder = faceOf(shownOf("Reminder", true), new Map(), words, "neutral", null, false);
  expect(overlapTags(work, [work, reminder], "UTC", zones, say)).toEqual([
    { text: "Reminder", tone: "neutral" },
  ]);
});
