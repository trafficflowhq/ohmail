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

import { inviteeKey, storedAsIs, storedRowsOf, type StoredRow } from "../src/calendar/apply.js";
import type { MappedRow } from "../src/calendar/map.js";

const ctx = { key: { accountId: "acct" }, calendar: { id: "cal" } } as never;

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
  startKind: "instant",
  startLocal: "20261226T100000Z",
  startZone: null,
  endKind: null,
  endLocal: null,
  endZone: null,
};
const guest = {
  eventId: "a",
  address: "cedar@example.invalid",
  role: "required",
  answer: "accepted",
  name: "cedar",
};

/** One stored read of the one event: the event, no reminders, one guest. */
async function storedRow(): Promise<StoredRow> {
  world.queue.push([event], [], [guest]);
  const rows = (await storedRowsOf(ctx, ["p"], [])) as StoredRow[];
  return rows[0]!;
}

const mapped = (person: { name: string | null; answer: string }) =>
  ({
    values: event,
    alarms: [],
    invitees: [{ address: guest.address, name: person.name, role: "required", answer: person.answer }],
  }) as unknown as MappedRow;

describe("guest label refresh", () => {
  it("reads a guest's name with the other guest facts", async () => {
    const stored = await storedRow();
    expect(world.projections).toHaveLength(3);
    expect(Object.keys(world.projections[2]!)).toContain("name");
    expect(stored.invitees).toBe(inviteeKey([guest]));
  });

  it("refreshes a guest whose name moved, and stays still otherwise", async () => {
    const stored = await storedRow();
    const verdicts = [
      storedAsIs([mapped({ name: "cedar row", answer: "accepted" })], [stored]),
      storedAsIs([mapped({ name: null, answer: "accepted" })], [stored]),
      storedAsIs([mapped({ name: "cedar", answer: "accepted" })], [stored]),
      storedAsIs([mapped({ name: "cedar", answer: "declined" })], [stored]),
    ];
    expect(verdicts).toEqual([false, false, true, false]);
  });
});
