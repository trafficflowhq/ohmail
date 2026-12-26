/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryLive, type HistoryLiveOwn } from "../../src/history/live.js";
import type { PlaceLiveArgs } from "../../src/lists/place-live.js";
import { newestFirst } from "../../src/place-list/place-list.js";

/** One fixture row: just enough of the wire shape for the two sorts to read. */
type Row = { readonly id: string; readonly date: string | null; readonly sortAt?: string };

const harness = vi.hoisted(() => ({
  rows: [] as Row[],
  reads: 0,
  snapshots: [] as number[],
  captured: [] as { readonly id: string }[][],
  stop: new Error("arrival-order capture stops the render here"),
}));

/* The history seat is only reached through the live hook; the store's timeline is where the first paint is handed over. */
vi.mock("../../src/session/store-timeline.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/session/store-timeline.js")>();
  return {
    ...actual,
    useStoreTimeline: (...rest: unknown[]) => {
      harness.captured.push([...(rest[2] as readonly { readonly id: string }[])]);
      throw harness.stop;
    },
  };
});

vi.mock("../../src/engine/context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/engine/context.js")>();
  return {
    ...actual,
    useEngine: () => ({
      read: () => ({
        list: (kind: string) => {
          if (kind !== "message") return [];
          harness.snapshots.push(harness.reads);
          return harness.rows as unknown as EngineMessage[];
        },
      }),
    }),
    useDerivedVersion: () => 1,
    atStamp: <T,>(_stamp: number, value: T): T => value,
  };
});

vi.mock("../../src/session/day-clock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/session/day-clock.js")>();
  return { ...actual, useDayClock: () => new Date("2026-06-01T00:00:00.000Z") };
});

const ROWS = 5_000;

/** Fill the harness with rows whose date is counted on every read. */
function manyCountedRows(): void {
  let seed = 17;
  const rows: Row[] = [];
  for (let i = 0; i < ROWS; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const iso = new Date(Math.floor((seed / 2 ** 32) * 1e10)).toISOString();
    const row = { id: `row-${i}` };
    Object.defineProperty(row, "date", {
      get() {
        harness.reads += 1;
        return iso;
      },
      enumerable: true,
      configurable: true,
    });
    rows.push(row);
  }
  harness.rows = rows;
}

function renderSeat(): void {
  const own = { zone: "UTC" } as unknown as HistoryLiveOwn;
  const args = {} as unknown as PlaceLiveArgs;
  expect(() => renderHook(() => useHistoryLive(args, own))).toThrow(harness.stop);
}

describe("history's first page order", () => {
  beforeEach(() => {
    harness.rows = [];
    harness.reads = 0;
    harness.snapshots = [];
    harness.captured = [];
  });

  it("parses each date at most once per captured attempt on a large first page", () => {
    manyCountedRows();
    renderSeat();
    /* The reads between two list calls are one render attempt's sort; the last attempt runs to the end. */
    const perAttempt = harness.snapshots.map(
      (start, index) =>
        (index + 1 < harness.snapshots.length ? harness.snapshots[index + 1] : harness.reads) - start,
    );
    expect(perAttempt.length).toBeGreaterThan(0);
    for (const reads of perAttempt) expect(reads).toBeLessThanOrEqual(ROWS);
    const reference = [...harness.rows].sort(newestFirst).map((m) => m.id);
    expect(harness.captured[0]?.map((m) => m.id)).toEqual(reference);
  });

  it("keeps sortAt overrides, missing dates, invalid text, epoch ties and equal instants in the comparator's order", () => {
    const mixed: Row[] = [
      { id: "bravo", date: "2024-03-01T12:00:00.000Z" },
      { id: "alpha", date: "2024-03-01T13:00:00.000+01:00" },
      { id: "clamped", date: "2000-01-01T00:00:00.000Z", sortAt: "2026-01-01T00:00:00.000Z" },
      { id: "epoch", date: "1970-01-01T00:00:00.000Z" },
      { id: "invalid", date: "not a date at all" },
      { id: "before-epoch", date: "1960-06-01T00:00:00.000Z" },
      { id: "twin-a", date: "2010-01-01T00:00:00.000Z" },
      { id: "twin-b", date: "2010-01-01T00:00:00.000Z" },
      { id: "undated", date: null },
    ];
    harness.rows = mixed;
    const handedIn = mixed.map((m) => m.id);
    renderSeat();
    const reference = [...mixed].sort(newestFirst);
    expect(harness.captured[0]?.map((m) => m.id)).toEqual(reference.map((m) => m.id));
    /* The sorted page hands back the very rows it was given, and the array it was given keeps its order. */
    expect(harness.captured[0]?.every((row, index) => row === reference[index])).toBe(true);
    expect(mixed.map((m) => m.id)).toEqual(handedIn);
  });
});
