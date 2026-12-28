/**
 * A span the server serves empty still counts as read: the engine appends it to what the device held even when
 * nothing was written, so the port must publish once anyway — the view memoizes its edges on the version.
 */
import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";
import type { CalendarWindow, MutationOutcome, SyncSnapshotPage } from "@ohmail/wire";
import type { CalendarWriteTransport } from "@ohmail/client-engine/calendar-writes";
import { calendarPortOf } from "../../src/calendar/index.js";

const WINDOW: CalendarWindow = { daysBack: 366, daysAhead: 731, maxRows: 10_000 };
const SPAN = { from: "2026-10-01", to: "2026-10-28" };

/** An empty calendar page, the stub's shape from the evening-margin case. */
const emptyPage: () => Promise<SyncSnapshotPage> = async () => ({
  asOfSeq: 1,
  changes: [],
  nextCursor: null,
  window: { days: 90, minRows: 500 },
  calendarWindow: WINDOW,
});

async function engineOf(snapshot: (p?: Record<string, unknown>) => Promise<SyncSnapshotPage>) {
  const adapter = {
    snapshot,
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0",
      hasMore: false,
      serverTime: new Date(0).toISOString(),
    }),
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    fetchBody: async () => null,
  } as unknown as EngineAdapter;
  const store = new MemoryMirrorStore();
  await store.load();
  return new OhmailEngine({ adapter, store, now: () => new Date("2026-12-01T12:00:00.000Z") });
}

let n = 0;
const transport: CalendarWriteTransport = {
  writeCalendar: async () => {
    throw new Error("no writes in this case");
  },
  retryCalendarWrite: async () => {
    throw new Error("no writes in this case");
  },
  dismissCalendarWrite: async () => {
    throw new Error("no writes in this case");
  },
};

async function portOver(engine: OhmailEngine) {
  return calendarPortOf({
    engine,
    transport,
    clock: { uuid: () => `key-${++n}`, now: () => Date.UTC(2026, 9, 1) },
    settings: async () => ({
      enabledAt: null,
      secondZone: null,
      weekNumbers: false,
      dayFromMinute: null,
      dayToMinute: null,
      newEventsCalendarId: null,
    }),
    held: () => engine.calendarHeld(),
    load: (span) => engine.loadCalendar(span),
  });
}

describe("a span read with no appointments", () => {
  it("publishes once: the listener sees the held span grow and the version move", async () => {
    const engine = await engineOf(emptyPage);
    const port = await portOver(engine);
    const seen: number[] = [];
    const off = port.subscribe(() => seen.push(port.held().loaded.length));
    const before = port.version();
    expect(await port.load(SPAN)).toBe(true);
    expect(seen).toEqual([1]);
    expect(port.version()).not.toBe(before);
    off();
  });

  it("a refused read returns false, publishes nothing and leaves the version", async () => {
    const engine = await engineOf(async () => {
      throw new Error("offline");
    });
    const port = await portOver(engine);
    const seen: number[] = [];
    const off = port.subscribe(() => seen.push(port.held().loaded.length));
    const before = port.version();
    expect(await port.load(SPAN)).toBe(false);
    expect(seen).toEqual([]);
    expect(port.version()).toBe(before);
    off();
  });
});
