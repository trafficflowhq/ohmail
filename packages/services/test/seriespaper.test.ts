import { describe, expect, it, vi } from "vitest";

vi.mock("@ohmail/cal-providers/series", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/cal-providers/series")>();
  return { ...real, storedObjectFacts: vi.fn(real.storedObjectFacts) };
});
vi.mock("../src/calendar/write-marks.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/calendar/write-marks.js")>();
  return { ...real, writeMarksOf: vi.fn(() => Promise.resolve(new Map())) };
});
vi.mock("@trafficflow/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/db")>();
  return { ...real, readOwnAddresses: vi.fn(() => Promise.resolve(new Set<string>())) };
});

import { buildEvents } from "../src/calendar/feed.js";
import { storedObjectFacts } from "@ohmail/cal-providers/series";

const parse = vi.mocked(storedObjectFacts);

/** A shared CalDAV feed: one select per statement, the answers given up front, in order. */
function fakeDb(results: readonly (readonly unknown[])[]): Parameters<typeof buildEvents>[0] {
  let next = 0;
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => {
      const rows = results[next++] ?? [];
      Object.defineProperty(rows, "orderBy", { value: () => rows, enumerable: false });
      return rows;
    },
  };
  return { select: () => chain } as unknown as Parameters<typeof buildEvents>[0];
}

const when = new Date("2026-01-05T09:00:00.000Z");
const row = (id: string) => ({
  providerId: id, access: "reader", provider: "caldav", versionTag: null, principal: null,
  organizerAddresses: null, partial: false, availabilityKey: null, id, calendarId: "c", uid: "team",
  recurrenceId: "", thisAndFuture: false, sequence: 1, status: "confirmed", title: "weekly sync",
  notes: null, place: null, callLink: null, startKind: "date", startLocal: "20260105", startZone: null,
  endKind: null, endLocal: null, endZone: null, duration: null, startsAt: when, endsAt: null,
  occurrenceAt: null, repeatRule: null, excludedDates: null, addedDates: null, busy: false,
  private: false, organizer: "weekly@team.example.invalid", organizerName: null, myAnswer: null,
  mailAnswer: null, portableCopy: false, googleDefaultEvent: false, calendarOrganizer: false,
  removedOccurrences: null, heldBack: false, updatedAt: when,
});

const withOrganizer = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:team\r\n"
  + "DTSTART;VALUE=DATE:20260105\r\nORGANIZER:mailto:weekly@team.example.invalid\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const withoutOrganizer = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:team\r\n"
  + "DTSTART;VALUE=DATE:20260105\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

const names = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh"];
const texts: (string | null)[] = [withOrganizer, withOrganizer, withoutOrganizer, withoutOrganizer, "broken", "broken", null];
const pairs: [string, string | null][] = names.map((id, i) => [id, texts[i]!]);

/** One build over the given rows, answering rows, alarms, attendees and originals in order. */
function buildFor(given: readonly [string, string | null][]) {
  const db = fakeDb([
    given.map(([id]) => row(id)),
    [],
    [],
    given.map(([id, original]) => ({ id, original })),
  ]);
  return buildEvents(db, "account", given.map(([id]) => id));
}

async function referenceMap() {
  const expected = new Map<string, unknown>();
  for (const pair of pairs) {
    for (const [id, value] of await buildFor([pair])) expected.set(id, value);
  }
  return expected;
}

describe("a shared object is read once for the organizer", () => {
  it("one parse per distinct object, the same records as one at a time", async () => {
    const expected = await referenceMap();
    parse.mockClear();
    const built = await buildFor(pairs);
    expect(built).toEqual(expected);
    expect(parse).toHaveBeenCalledTimes(3);
  });

  it("a second build parses anew, and no null object reaches the parser", async () => {
    const expected = await referenceMap();
    parse.mockClear();
    const built = await buildFor(pairs);
    expect(built).toEqual(expected);
    expect(parse).toHaveBeenCalledTimes(3);
    for (const [text] of parse.mock.calls) expect(text).not.toBeNull();
  });
});