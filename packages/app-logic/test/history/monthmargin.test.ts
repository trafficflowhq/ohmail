/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryLive, type HistoryLiveOwn } from "../../src/history/live.js";

const harness = vi.hoisted(() => {
  const state = {
    filtering: false,
    rows: [] as { id: string; date: string }[],
    archiveRows: [] as { id: string; date: string }[],
  };
  const reader = {
    list: (kind: string) => (kind === "message" ? state.rows : []),
    stampOf: (kind: string) => (kind === "message" ? 1 : 0),
  };
  return { state, engine: { read: () => reader }, monthsOf: vi.fn(() => []) };
});
vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => harness.engine,
  useDerivedVersion: () => 1,
  atStamp: <T>(_stamp: number, value: T): T => value,
}));
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => new Date("2026-06-01T00:00:00Z") }));
vi.mock("../../src/lists/quick-find.js", () => ({
  useFiltering: () => harness.state.filtering,
  useQuickLetters: (_key: string, rows: unknown) => rows,
  useQuickState: () => ({ words: "" }),
}));
vi.mock("../../src/lists/list-window.js", () => ({
  useListWindow: () => ({ start: 0, end: 2, visibleStart: 0, visibleEnd: 2 }),
}));
/* A fresh archive object each render, as an arriving page hands one; its rows stay the same. */
vi.mock("../../src/session/store-timeline.js", () => ({
  useStoreTimeline: () => ({
    state: "ready",
    length: harness.state.archiveRows.length,
    total: harness.state.archiveRows.length,
    segments: [],
    shifted: 0,
    rowAt: (i: number) => harness.state.archiveRows[i] ?? null,
    want: () => {},
    jump: () => {},
    retry: 0,
  }),
}));
vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: { walk: {} } }),
  usePlaceListKeys: () => {},
}));
vi.mock("../../src/press/stable-callback.js", () => ({ useStableCallback: (fn: unknown) => fn }));
vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => new Map() }));
vi.mock("../../src/text/format.js", () => ({ stampOver: () => 0 }));
vi.mock("../../src/history/model.js", () => ({
  monthsOf: harness.monthsOf,
  useHistoryList: () => ({ list: {} }),
}));
vi.mock("@ohmail/client-engine", () => ({
  placedThreadMembers: () => new Map(),
  physicalFolderOf: (m: { folder?: string }) => m.folder ?? "",
  threadMarkOf: () => ({}),
}));

const args = { press: { deleting: { held: new Set<string>() } }, route: { open: null } } as never;
const own: HistoryLiveOwn = { zone: "UTC", scroller: { current: null } } as never;

const dayA = { id: "a", date: "2026-01-01T00:00:00.000Z" };
const freshA = { id: "a", date: "2026-02-03T00:00:00.000Z" };

describe("the month list under a filter", () => {
  beforeEach(() => {
    harness.state.filtering = false;
    harness.state.rows = [dayA];
    harness.state.archiveRows = [dayA];
    harness.monthsOf.mockClear();
  });

  it("counts the months once when the filter opens, and a plain rerender walks them not again", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    harness.state.filtering = true;
    rerender();
    expect(harness.monthsOf.mock.calls.length).toBeGreaterThan(0);
    const counted = harness.monthsOf.mock.calls.length;
    rerender();
    expect(harness.monthsOf.mock.calls.length).toBe(counted);
  });

  it("walks the months again when the archive replaces the filtered row", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    harness.state.filtering = true;
    rerender();
    const counted = harness.monthsOf.mock.calls.length;
    harness.state.archiveRows = [freshA];
    rerender();
    expect(harness.monthsOf.mock.calls.length).toBe(counted + 1);
    const [rows, zone] = harness.monthsOf.mock.calls.at(-1) ?? [];
    expect(zone).toBe("UTC");
    expect(rows).toEqual([freshA]);
  });
});
