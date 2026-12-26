import { describe, expect, it, vi } from "vitest";

// A fake store: every select answers with the next queued array, guest rows count their eventId reads.
const world = vi.hoisted(() => {
  const queue: unknown[][] = [];
  return {
    queue,
    reads: { guest: 0 },
    tx: {
      select: () => ({ from: () => ({ where: async () => queue.shift() ?? [] }) }),
    },
  };
});

vi.mock("../src/calendar/connection.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/calendar/connection.js")>();
  return {
    ...real,
    inConnection: async (_db: unknown, _key: unknown, fn: (c: { tx: unknown }) => Promise<unknown>) =>
      fn({ tx: world.tx }),
  };
});

import { alarmKey, inviteeKey, storedRowsOf, timesKey } from "../src/calendar/apply.js";

const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

const ctx = { key: { accountId: "acct" }, calendar: { id: "cal" } } as never;

const core = { providerId: "p", recurrenceId: "", versionTag: null, providerModifiedAt: null, uid: "" };
const marks = { partial: false, portableCopy: false, googleDefaultEvent: false, calendarOrganizer: false };
const tail = { myAnswer: null, repeats: false, excludes: false, unknownGoogleExclusions: false };
const start = { startKind: "instant", startLocal: "20261226T100000Z", startZone: null };
const finish = { endKind: null, endLocal: null, endZone: null };
const eventRow = (id: string) => ({ id, ...start, ...finish, ...core, ...marks, ...tail });

const events = [eventRow("a"), eventRow("b"), eventRow("c")];

const firstAlarm = { minutesBefore: 15, method: "display" };
const alarms = [
  { eventId: "a" as string | null, ...firstAlarm },
  { eventId: null, ...firstAlarm },
];

function guestRows() {
  // Nine required accepted guests alternating between the first two events, each read of eventId counted.
  return words.map((word, i) => {
    const eventId = i % 2 === 0 ? "a" : "b";
    return {
      get eventId() {
        world.reads.guest += 1;
        return eventId;
      },
      address: `guest${word}@example.invalid`,
      role: "REQ-PARTICIPANT",
      answer: "ACCEPTED",
    };
  });
}

function readWith(children: unknown[][]) {
  world.queue.push(...children);
  return storedRowsOf(ctx, ["p"], []);
}

describe("calendar row buckets", () => {
  it("reads each guest's event once and answers with complete rows", async () => {
    const guests = guestRows();
    const done = readWith([events, alarms, guests]);
    const rows = await done;
    expect(world.reads.guest).toBe(9);
    expect(world.queue).toHaveLength(0);
    expect(Array.isArray(rows)).toBe(true);
    const stored = rows as { id: string; times: string; alarms: string; invitees: string }[];
    expect(stored.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(stored.map((r) => r.times)).toEqual(events.map((e) => timesKey(e)));
    expect(stored.map((r) => r.alarms)).toEqual([alarmKey([firstAlarm]), "", ""]);
    // Building expectations reads eventId more; the count above is the one the fix must keep at nine.
    const forA = guests.filter((g) => g.eventId === "a");
    const forB = guests.filter((g) => g.eventId === "b");
    expect(stored[0].invitees).toBe(inviteeKey(forA));
    expect(stored[1].invitees).toBe(inviteeKey(forB));
    expect(stored[2].invitees).toBe("");
  });

  it("answers unchanged rows with empty child keys when no children exist", async () => {
    const done = readWith([events, [], []]);
    const rows = (await done) as { id: string; times: string; alarms: string; invitees: string }[];
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(rows.map((r) => r.times)).toEqual(events.map((e) => timesKey(e)));
    expect(rows.map((r) => r.alarms)).toEqual(["", "", ""]);
    expect(rows.map((r) => r.invitees)).toEqual(["", "", ""]);
  });
});
