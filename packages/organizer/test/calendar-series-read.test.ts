import { describe, expect, it, vi } from "vitest";

// A fake store: every select answers with the next queued array, and every select is counted.
const world = vi.hoisted(() => {
  const queue: unknown[][] = [];
  return {
    queue,
    selects: 0,
    tx: {
      select: () => {
        world.selects += 1;
        return { from: () => ({ where: async () => queue.shift() ?? [] }) };
      },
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

import { alarmKey, inviteeKey, storedRowsOf, type SeriesRow } from "../src/calendar/apply.js";

const ctx = { key: { accountId: "acct" }, calendar: { id: "cal" } } as never;

const core = { providerId: "p", versionTag: null, providerModifiedAt: null };
const start = { startKind: "instant", startLocal: "20261226T100000Z", startZone: null };
const finish = { endKind: null, endLocal: null, endZone: null };

const eventRow = (id: string, uid: string, recurrenceId: string, excludes: boolean) => ({
  id,
  uid,
  recurrenceId,
  excludes,
  ...core,
  ...start,
  ...finish,
});

const rows = [
  eventRow("a", "A", "", true),
  eventRow("b", "A", "day1", false),
  eventRow("c", "B", "", false),
  eventRow("d", "B", "day2", false),
];

const oneAlarm = { eventId: "a", minutesBefore: 15, method: "display" };
const oneGuest = {
  eventId: "a",
  address: "guest@example.invalid",
  role: "REQ-PARTICIPANT",
  answer: "ACCEPTED",
};

const uids = ["A", "A", "B"];

const shape = (r: SeriesRow) => [r.id, r.uid, r.recurrenceId, r.excludes];

describe("series membership reads", () => {
  it("the plain read asks the child questions and counts three selects", async () => {
    world.queue.push(rows, [oneAlarm], [oneGuest]);
    const done = await storedRowsOf(ctx, [], uids);
    if (done === "gone") throw new Error("the store answered gone");
    expect(world.selects).toBe(3);
    expect(world.queue).toHaveLength(0);
    expect(done.map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
    expect(done[0].alarms).toBe(alarmKey([oneAlarm]));
    expect(done[0].invitees).toBe(inviteeKey([oneGuest]));
    expect(done.slice(1).map((r) => [r.alarms, r.invitees])).toEqual([
      ["", ""],
      ["", ""],
      ["", ""],
    ]);
  });

  it("the series read skips the child selects and gives the same parent rows", async () => {
    world.queue.push(rows, [oneAlarm], [oneGuest]);
    const plain = await storedRowsOf(ctx, [], uids);
    if (plain === "gone") throw new Error("the store answered gone");
    world.queue.push(rows);
    world.selects = 0;
    const done = await storedRowsOf(ctx, [], uids, "series");
    if (done === "gone") throw new Error("the store answered gone");
    expect(world.selects).toBe(1);
    expect(done.map(shape)).toEqual(plain.map(shape));
  });
});
