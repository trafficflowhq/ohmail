/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryLive, type HistoryLiveOwn } from "../../src/history/live.js";

/** Mutable fixture state; the engine, reader and archive stay the same objects across renders. */
const harness = vi.hoisted(() => {
  const state = {
    filtering: true,
    rows: [] as { id: string; date: string }[],
    archiveRows: [] as ({ id: string; date: string } | "gone" | null)[],
    archiveState: "ready" as string,
  };
  const reader = {
    list: (kind: string) => (kind === "message" ? state.rows : []),
    stampOf: (kind: string) => (kind === "message" ? 1 : 0),
  };
  const engine = { read: () => reader };
  return {
    state,
    engine,
    mirrorInputs: [] as { id: string; date: string }[][],
    quickRows: undefined as { id: string; date: string }[] | undefined,
  };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => harness.engine,
  useDerivedVersion: () => 1,
  atStamp: <T>(_stamp: number, value: T): T => value,
}));

vi.mock("../../src/session/day-clock.js", () => ({
  useDayClock: () => new Date("2026-06-01T00:00:00.000Z"),
}));

vi.mock("../../src/lists/quick-find.js", () => ({
  useFiltering: () => harness.state.filtering,
  useQuickLetters: (_key: string, rows: unknown) => {
    harness.quickRows = rows as { id: string; date: string }[];
    return harness.quickRows ?? [];
  },
  useQuickState: () => ({ words: "" }),
}));

vi.mock("../../src/lists/list-window.js", () => ({
  useListWindow: () => ({ start: 0, end: 2, visibleStart: 0, visibleEnd: 2 }),
}));

vi.mock("../../src/session/store-timeline.js", () => ({
  useStoreTimeline: (_engine: unknown, _derived: number, mirrorRows: { id: string }[]) => {
    harness.mirrorInputs.push(mirrorRows);
    return {
      state: harness.state.archiveState,
      length: harness.state.archiveRows.length,
      total: harness.state.archiveRows.length,
      segments: [],
      shift: 0,
      shifted: 0,
      rowAt: (i: number) => harness.state.archiveRows[i] ?? null,
      want: () => {},
      jump: () => {},
      retry: 0,
    };
  },
}));

vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: { walk: {} } }),
  usePlaceListKeys: () => {},
}));

vi.mock("../../src/press/stable-callback.js", () => ({ useStableCallback: (fn: unknown) => fn }));
vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => new Map() }));
vi.mock("../../src/text/format.js", () => ({ stampOver: () => 0 }));
vi.mock("../../src/history/model.js", () => ({ useHistoryList: () => ({ list: {} }), monthsOf: () => [] }));

vi.mock("@ohmail/client-engine", () => ({
  placedThreadMembers: () => new Map(),
  physicalFolderOf: (m: { folder?: string }) => m.folder ?? "",
  threadMarkOf: () => ({}),
}));

const args = { press: { deleting: { held: new Set<string>() } }, route: { open: null } } as never;
const own: HistoryLiveOwn = { zone: "UTC", scroller: { current: null } } as never;

const dayA = { id: "a", date: "2026-01-01T00:00:00.000Z" };
const dayB = { id: "b", date: "2026-01-02T00:00:00.000Z" };
const dayC = { id: "c", date: "2026-01-04T00:00:00.000Z" };
const freshA = { id: "a", date: "2026-01-03T00:00:00.000Z" };

describe("history filter skips the second sort when nothing changed", () => {
  beforeEach(() => {
    harness.state.filtering = false;
    harness.state.rows = [dayA, dayB];
    harness.state.archiveRows = [dayB, dayA];
    harness.state.archiveState = "ready";
    harness.mirrorInputs = [];
    harness.quickRows = undefined;
  });

  it("hands the very same mirror array to the filter when the archive adds nothing", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    const mirror = harness.mirrorInputs.at(-1);
    harness.state.filtering = true;
    rerender();
    expect(harness.mirrorInputs.at(-1)).toBe(mirror);
    expect(harness.quickRows).toBe(mirror);
  });

  it("re-sorts when an archive row replaces a mirror row by identity", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    harness.state.filtering = true;
    rerender();
    const keepMirror = harness.mirrorInputs.at(-1);
    harness.state.archiveRows = [dayC, freshA];
    rerender();
    expect(harness.mirrorInputs.at(-1)).toBe(keepMirror);
    expect(harness.quickRows?.map((row) => row.id)).toEqual(["c", "a", "b"]);
    expect(harness.quickRows?.[1]).toBe(freshA);
  });
});
