/**
 * The account export must read each calendar's connection key and each alert's calendar key once
 * per row, not once per connection: sixty-four connections must not filter a sixty-four-row list
 * sixty-four times.
 */
import { describe, expect, it } from "vitest";
import { calendarExport } from "../src/calendar/export.js";

/** A db whose select answers in order from a queue, no SQL anywhere. */
function fakeDb(queue: object[][]) {
  const rest = [...queue];
  return {
    select: () => ({
      from: () => ({
        where: () => {
          const rows = rest.shift()!;
          return Object.assign(rows, { orderBy: () => rows });
        },
      }),
    }),
  };
}

describe("calendarExport groups connections and alerts once", () => {
  it("reads each calendar's connection and each alert's calendar at most twice per row", async () => {
    let connectionReads = 0;
    let calendarReads = 0;
    const many = 64;
    const connections = Array.from({ length: many }, (_, i) => ({
      id: String(i),
      provider: "google",
      label: String(i),
      status: "ready",
      serverUrl: null,
      sourceHost: null,
      principal: null,
      mailboxId: null,
    }));
    const calendars = Array.from({ length: many }, (_, i) => ({
      id: String(i),
      get connectionId() {
        connectionReads += 1;
        return String(i);
      },
      name: String(i),
      color: null,
      access: "reader",
      shown: true,
      timeZone: null,
      availabilityKey: null,
    }));
    const alerts = Array.from({ length: many }, (_, i) => ({
      get calendarId() {
        calendarReads += 1;
        return String(i);
      },
      minutesBefore: i,
      method: "notice",
    }));
    const queue: object[][] = [
      [],
      connections,
      calendars,
      alerts,
      [{ n: 7 }],
      [{ n: 2 }],
      [{ n: 1 }],
    ];
    const db = fakeDb(queue) as unknown as Parameters<typeof calendarExport>[0];
    const out = await calendarExport(db, "acct");
    expect(out).not.toBeNull();
    if (out === null) throw new Error("the account holds connections");

    expect(connectionReads).toBeLessThanOrEqual(2 * many);
    expect(calendarReads).toBeLessThanOrEqual(2 * many);
    expect(out.connections).toHaveLength(many);
    for (let i = 0; i < many; i += 1) {
      expect(out.connections[i].calendars).toHaveLength(1);
      expect(out.connections[i].calendars[0].name).toBe(String(i));
      expect(out.connections[i].calendars[0].defaultAlerts).toEqual([{ minutesBefore: i, method: "notice" }]);
    }
    expect(out.notCarried).toEqual({ events: 7, pendingWrites: 2, suggestions: 1 });
  });

  it("keeps row order, empty lists empty, and no ids in the projection", async () => {
    const connections = [
      { id: "first", provider: "google", label: "first", status: "ready", serverUrl: null, sourceHost: null, principal: null, mailboxId: null },
      { id: "second", provider: "google", label: "second", status: "ready", serverUrl: null, sourceHost: null, principal: null, mailboxId: null },
    ];
    const calendars = [
      { id: "cedar", connectionId: "first", name: "cedar", color: null, access: "reader", shown: true, timeZone: null, availabilityKey: null },
      { id: "maple", connectionId: "first", name: "maple", color: null, access: "reader", shown: true, timeZone: null, availabilityKey: null },
    ];
    const alerts = [
      { calendarId: "maple", minutesBefore: 20, method: "notice" },
      { calendarId: "maple", minutesBefore: 5, method: "popup" },
    ];
    const queue: object[][] = [
      [],
      connections,
      calendars,
      alerts,
      [{ n: 0 }],
      [{ n: 0 }],
      [{ n: 0 }],
    ];
    const db = fakeDb(queue) as unknown as Parameters<typeof calendarExport>[0];
    const out = await calendarExport(db, "acct");
    expect(out).not.toBeNull();
    if (out === null) throw new Error("the account holds connections");

    expect(out.connections[0].calendars.map((k) => k.name)).toEqual(["cedar", "maple"]);
    expect(out.connections[0].calendars[0].defaultAlerts).toEqual([]);
    expect(out.connections[0].calendars[1].defaultAlerts).toEqual([
      { minutesBefore: 20, method: "notice" },
      { minutesBefore: 5, method: "popup" },
    ]);
    expect(out.connections[1].calendars).toEqual([]);
    for (const c of out.connections) {
      for (const k of c.calendars) {
        expect(k).not.toHaveProperty("id");
        expect(k).not.toHaveProperty("connectionId");
      }
    }
  });
});