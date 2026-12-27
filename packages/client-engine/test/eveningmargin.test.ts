import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter } from "../src/index.js";
import { CALENDAR_SPAN_CASES } from "../src/engine/calendar-span.js";
import type { CalendarWindow, MutationOutcome, SyncSnapshotPage } from "@ohmail/wire";

/**
 * THE SPAN'S LAST DAY ENDS AT ITS END: a `to` written as a bare day reads through to that day's
 * last instant, so an evening appointment on the last day asked for stays inside the held span.
 */

const WINDOW: CalendarWindow = { daysBack: 366, daysAhead: 731, maxRows: 10_000 };

/** A stub server: it captures each snapshot request and answers one empty page. */
function stub() {
  const seen: Array<Record<string, unknown>> = [];
  const adapter = {
    snapshot: async (p: Record<string, unknown> = {}): Promise<SyncSnapshotPage> => {
      seen.push(p);
      return { asOfSeq: 1, changes: [], nextCursor: null, window: { days: 90, minRows: 500 }, calendarWindow: WINDOW };
    },
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0", hasMore: false, serverTime: new Date(0).toISOString(),
    }),
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    fetchBody: async () => null,
  } as unknown as EngineAdapter;
  return { adapter, seen };
}

async function engineOf(adapter: EngineAdapter): Promise<OhmailEngine> {
  const store = new MemoryMirrorStore();
  await store.load();
  return new OhmailEngine({ adapter, store, now: () => new Date("2026-12-01T12:00:00.000Z") });
}

describe("the last day a span names", () => {
  it("a bare day end reads to that day's last instant, and an evening appointment lands inside the span", async () => {
    const s = stub();
    const engine = await engineOf(s.adapter);
    expect(await engine.loadCalendar({ from: "2027-01-01", to: "2027-01-28" })).toBe(true);
    const asked = s.seen[0];
    expect(asked.from).toBe("2027-01-01T00:00:00.000Z");
    expect(asked.to).toBe("2027-01-28T23:59:59.999Z");
    const held = engine.calendarHeld().loaded[0];
    expect(held.fromMs).toBe(Date.parse("2027-01-01T00:00:00.000Z"));
    expect(held.toMs).toBe(Date.parse("2027-01-28T23:59:59.999Z"));
    const evening = {
      startsAt: Date.UTC(2027, 0, 28, 19), endsAt: Date.UTC(2027, 0, 28, 20),
      occurrenceAt: null, thisAndFuture: false,
    };
    expect(CALENDAR_SPAN_CASES.rangeMeets(evening, held)).toBe(true);
  });

  it("an end that carries a time passes through as written", async () => {
    const s = stub();
    const engine = await engineOf(s.adapter);
    expect(await engine.loadCalendar({ from: "2027-01-28T00:00:00Z", to: "2027-01-28T20:00:00Z" })).toBe(true);
    const asked = s.seen[0];
    expect(asked.to).toBe("2027-01-28T20:00:00.000Z");
    expect(engine.calendarHeld().loaded[0].toMs).toBe(Date.parse("2027-01-28T20:00:00.000Z"));
  });
});