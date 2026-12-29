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
  startLocal: "20270101T003000Z",
  startZone: null,
  endKind: null,
  endLocal: null,
  endZone: null,
};

/** A narrow mapped row: the event's values, plus the one field the case replaces. */
const mapped = (changes: { duration?: string | null }) =>
  ({ values: { ...event, ...changes }, alarms: [], invitees: [] }) as unknown as MappedRow;

describe("a length recovered where the version stands still", () => {
  it("reads the stored length and repairs the recovered 45 minutes", async () => {
    world.queue.push([{ ...event, duration: null }], [], []);
    const [blankStored] = (await storedRowsOf(ctx, ["p"], [])) as StoredRow[];
    world.queue.push([{ ...event, duration: "PT45M" }], [], []);
    const [keptStored] = (await storedRowsOf(ctx, ["p"], [])) as StoredRow[];

    const verdicts = [
      storedAsIs([mapped({ duration: "PT45M" })], [blankStored], true, true),
      storedAsIs([mapped({ duration: "PT45M" })], [keptStored], true, true),
    ];
    expect(verdicts).toEqual([false, true]);
    expect(Object.keys(world.projections[0]!)).toContain("duration");
    expect(world.projections).toHaveLength(6);
    expect(world.queue).toHaveLength(0);
  });
});
