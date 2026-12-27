import { describe, expect, it, vi } from "vitest";

// A fake store: every select answers with the next queued array and keeps the projection it was given.
const world = vi.hoisted(() => {
  const queue: unknown[][] = [];
  const projections: Record<string, unknown>[] = [];
  return {
    queue,
    projections,
    tx: {
      select: (projection: Record<string, unknown>) => {
        projections.push(projection);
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

import { storedAsIs, storedRowsOf, type StoredRow } from "../src/calendar/apply.js";
import type { MappedRow } from "../src/calendar/map.js";

const ctx = { key: { accountId: "acct" }, calendar: { id: "cal" }, notesCompared: true } as never;

const event = {
  id: "a",
  providerId: "p",
  recurrenceId: "",
  uid: "",
  versionTag: "v",
  providerModifiedAt: null,
  myAnswer: null,
  partial: false,
  portableCopy: false,
  googleDefaultEvent: false,
  calendarOrganizer: false,
  notes: null,
  place: null,
  startKind: "instant",
  startLocal: "20261226T100000Z",
  startZone: null,
  endKind: null,
  endLocal: null,
  endZone: null,
};

/** A narrow mapped row of the one event, with its compared text replaced. */
const mapped = (changes: { place?: string | null; notes?: string | null }) =>
  ({ values: { ...event, ...changes }, alarms: [], invitees: [] }) as unknown as MappedRow;

describe("a room recovered where the version stands still", () => {
  it("reads a place with the other compared facts", async () => {
    world.queue.push([event], [], []);
    await storedRowsOf(ctx, ["p"], []);
    expect(world.projections).toHaveLength(3);
    expect(Object.keys(world.projections[0]!)).toContain("place");
    expect(Object.keys(world.projections[0]!)).toContain("notes");
  });

  it("refreshes a recovered room, stays still otherwise, and leaves the room alone without the gate", async () => {
    world.queue.push([event], [], []);
    const [stored] = (await storedRowsOf(ctx, ["p"], [])) as StoredRow[];
    const verdicts = [
      storedAsIs([mapped({ place: "Hall" })], [stored], true, true),
      storedAsIs([mapped({})], [stored], true, true),
      storedAsIs([mapped({ notes: "new" })], [stored], true, true),
    ];
    expect(verdicts).toEqual([false, true, false]);
    expect(storedAsIs([mapped({ place: "Hall" })], [stored], true, false)).toBe(true);
  });
});
