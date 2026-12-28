import { describe, expect, it, vi } from "vitest";

vi.mock("../src/calendar/write-marks.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/calendar/write-marks.js")>();
  return { ...real, writeMarksOf: vi.fn(() => Promise.resolve(new Map())) };
});
vi.mock("@trafficflow/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/db")>();
  return { ...real, readOwnAddresses: vi.fn(() => Promise.resolve(new Set<string>())) };
});

import { buildEvents } from "../src/calendar/feed.js";

const when = new Date("2026-01-05T09:00:00.000Z"); const mine = "weekly@team.example.invalid";

/** A compact master row of a CalDAV calendar: the fields the builder reads. */
const row = (id: string, extra: { recurrenceId?: string; repeatRule?: string | null } = {}) => ({
  providerId: id, access: "owner", provider: "caldav", versionTag: null, principal: null,
  organizerAddresses: null, partial: true, availabilityKey: null, id, calendarId: "c", uid: "team",
  recurrenceId: "", thisAndFuture: false, sequence: 1, status: "confirmed", title: "weekly sync",
  notes: null, place: null, callLink: null, startKind: "date", startLocal: "20260105", startZone: null,
  endKind: null, endLocal: null, endZone: null, duration: null, startsAt: when, endsAt: null,
  occurrenceAt: null, repeatRule: "FREQ=WEEKLY", excludedDates: null, addedDates: null, busy: false,
  private: false, organizer: mine, organizerName: null, myAnswer: null,
  mailAnswer: null, portableCopy: false, googleDefaultEvent: false, calendarOrganizer: false,
  removedOccurrences: null, heldBack: false, updatedAt: when, ...extra,
});

/** A matching stored row: the object text already sits on the master itself. */
const storedRow = (id: string, original: string | null) => ({
  id, original, provider: "caldav", partial: true, mirrored: false,
  hasOverrides: false, serverUrl: null, principal: null, organizer: mine,
});

const withOrganizer = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:team\r\n"
  + "DTSTART;VALUE=DATE:20260105\r\nORGANIZER:mailto:weekly@team.example.invalid\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const withoutOrganizer = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:team\r\n"
  + "DTSTART;VALUE=DATE:20260105\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

/** One select per statement, the answers given up front in order, with a count of the reads. */
function fakeDb(results: readonly (readonly unknown[])[]) {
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
  const db = { select: () => chain } as unknown as Parameters<typeof buildEvents>[0];
  return { db, reads: () => next };
}

const masters: [string, string | null][] = [["a", withOrganizer], ["b", withoutOrganizer], ["c", null]];

describe("a master's stored object is read once, not twice", () => {
  it("takes the text from the stored row and selects only what is missing", async () => {
    const withSource = fakeDb([
      masters.map(([id]) => row(id)),
      masters.map(([id, original]) => storedRow(id, original)),
      [], [], [],
    ]);
    const built = await buildEvents(withSource.db, "account", masters.map(([id]) => id));
    expect(withSource.reads()).toBe(4);
    const reference = fakeDb([
      masters.map(([id]) => row(id)),
      [], [], [],
      masters.map(([id, original]) => ({ id, original })),
    ]);
    const shown = await buildEvents(reference.db, "account", masters.map(([id]) => id));
    expect(reference.reads()).toBe(5);
    expect(built).toEqual(shown);
    expect(built.get("b")!.organizer).toBeNull();
    expect(built.get("c")!.organizer?.address).toBe(mine);
  });

  it("still reads the object of a changed day that has no stored row", async () => {
    const four: [string, string | null][] = [...masters, ["d", withOrganizer]];
    const rowFor = (id: string) => id === "d" ? row(id, { recurrenceId: "20260112", repeatRule: null }) : row(id);
    const withSource = fakeDb([
      four.map(([id]) => rowFor(id)),
      masters.map(([id, original]) => storedRow(id, original)),
      [], [],
      [{ id: "d", original: withOrganizer }],
    ]);
    const built = await buildEvents(withSource.db, "account", four.map(([id]) => id));
    expect(withSource.reads()).toBe(5);
    const reference = fakeDb([
      four.map(([id]) => rowFor(id)),
      [], [], [],
      four.map(([id, original]) => ({ id, original })),
    ]);
    const shown = await buildEvents(reference.db, "account", four.map(([id]) => id));
    expect(reference.reads()).toBe(5);
    expect(built).toEqual(shown);
    expect(built.get("d")!.organizer).not.toBeNull();
  });
});