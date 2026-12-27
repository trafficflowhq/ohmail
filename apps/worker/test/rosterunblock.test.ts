/**
 * A deferral of one parked connection that throws must not strand the rest of the roster: the queue
 * still pumps after the loop over the connections to turn, and the scan still reports the failure.
 */
import { describe, expect, it, vi } from "vitest";
import { silentLogger } from "@trafficflow/core";
import { startCalendarRunner, type CalendarRunner, type CalendarRunnerDeps } from "../src/start/calendar.js";
import type { CalendarSyncOutcome, DueConnection } from "@ohmail/organizer/calendar-sync";

const due = (id: string, accountId = `acct-${id}`): DueConnection => ({ id, accountId, provider: "caldav", status: "active" });
const synced = (more: boolean): CalendarSyncOutcome => ({ kind: "synced", calendars: 1, pages: 1, changed: 0, dropped: 0, more });

const bellPasses = vi.hoisted(() => [] as Array<(by: "signal" | "floor") => Promise<unknown>>);

vi.mock("../src/sync-kick.js", () => ({
  startSyncKickBell: (options: { pass: (by: "signal" | "floor") => Promise<unknown> }) => {
    bellPasses.push(options.pass);
    return { ring: () => {}, stop: () => {} };
  },
}));

function start(o: Partial<CalendarRunnerDeps> & Pick<CalendarRunnerDeps, "roster" | "turn">): CalendarRunner {
  return startCalendarRunner({ lanes: 1, floorMs: 60_000, gapMs: 0, isStopped: () => false, now: () => Date.now(), log: silentLogger, ...o });
}

describe("a failed park does not strand the queue", () => {
  it("turns the other connection's turn and empties the queue when deferring one threw", async () => {
    const turns: string[] = [];
    const parks: string[] = [];
    let scans = 0;
    let runner: CalendarRunner | null = null;
    try {
      runner = start({
        roster: async () => { scans++; return scans === 1 ? [due("a"), due("b")] : []; },
        turn: async (c) => { turns.push(c.id); return synced(false); },
        parked: async () => new Set(["acct-b"]),
        park: async (c) => { parks.push(c.id); throw new Error("offline"); },
      });
      const pass = bellPasses.at(-1)!;
      await expect(pass("signal")).rejects.toThrow("offline");
      await runner.settled();
      await pass("floor");
      await runner.settled();
      expect(runner.load()).toEqual({ running: 0, queued: 0 });
      expect(turns).toEqual(["a"]);
      expect(scans).toBe(2);
      expect(parks).toEqual(["b"]);
    } finally {
      runner?.stop();
    }
  });

  it("turns a connection that stands behind the one it could not defer", async () => {
    const turns: string[] = [];
    let runner: CalendarRunner | null = null;
    try {
      runner = start({
        roster: async () => [due("b"), due("a")],
        turn: async (c) => { turns.push(c.id); return synced(false); },
        parked: async () => new Set(["acct-b"]),
        park: async () => { throw new Error("offline"); },
      });
      const pass = bellPasses.at(-1)!;
      await expect(pass("signal")).rejects.toThrow("offline");
      await runner.settled();
      expect(turns).toEqual(["a"]);
    } finally {
      runner?.stop();
    }
  });

  it("turns the same set when the deferral succeeds", async () => {
    const turns: string[] = [];
    const parks: string[] = [];
    let scans = 0;
    let runner: CalendarRunner | null = null;
    try {
      runner = start({
        roster: async () => { scans++; return scans === 1 ? [due("a"), due("b")] : []; },
        turn: async (c) => { turns.push(c.id); return synced(false); },
        parked: async () => new Set(["acct-b"]),
        park: async (c) => { parks.push(c.id); },
      });
      const pass = bellPasses.at(-1)!;
      await pass("signal");
      await runner.settled();
      await pass("floor");
      await runner.settled();
      expect(runner.load()).toEqual({ running: 0, queued: 0 });
      expect(turns).toEqual(["a"]);
      expect(scans).toBe(2);
      expect(parks).toEqual(["b"]);
    } finally {
      runner?.stop();
    }
  });
});
