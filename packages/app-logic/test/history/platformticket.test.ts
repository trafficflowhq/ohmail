/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryLive, type HistoryLiveOwn } from "../../src/history/live.js";

const harness = vi.hoisted(() => {
  const state = {
    filtering: false,
    inside: false,
    shifted: 2,
    timelineCount: undefined as number | undefined,
  };
  const reader = { list: () => [], stampOf: () => 1 };
  const letter = (id: string) => ({ id, date: "2026-10-22T00:00:00.000Z" });
  // Tea sits two slots below the top, train one below; other rides one above tea.
  const rowAt = (i: number) => {
    const s = state.shifted;
    // One letter came in between the two: tea stands where it stood, train one further down.
    if (state.inside) return i === 50 ? letter("tea") : i === 49 + s ? letter("train") : null;
    if (i === 48 + s) return letter("tea");
    if (i === 49 + s) return letter("train");
    return i === 47 + s ? letter("other") : null;
  };
  return { state, engine: { read: () => reader }, rowAt, inputIds: [] as string[] };
});
vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => harness.engine,
  useDerivedVersion: () => 1,
  atStamp: <T>(_stamp: number, value: T): T => value,
}));
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => new Date(0) }));
vi.mock("../../src/lists/quick-find.js", () => ({
  useFiltering: () => harness.state.filtering,
  useQuickLetters: (_key: string, rows: { id: string }[]) => {
    harness.inputIds = rows.map((row) => row.id);
    return harness.state.filtering ? rows.filter((row) => row.id === "train") : rows;
  },
  useQuickState: () => ({ words: "" }),
}));
vi.mock("../../src/lists/list-window.js", () => ({
  useListWindow: () => ({ start: 50, end: 52, visibleStart: 50, visibleEnd: 52 }),
}));
vi.mock("../../src/session/store-timeline.js", () => ({
  useStoreTimeline: () => ({
    state: "ready",
    length: 120,
    total: 120,
    segments: [],
    shift: 0,
    shifted: harness.state.shifted,
    rowAt: harness.rowAt,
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
  useHistoryList: (args: { timelineCount?: number }) => {
    harness.state.timelineCount = args.timelineCount;
    return { list: {} };
  },
  monthsOf: () => [],
}));
vi.mock("@ohmail/client-engine", () => ({
  placedThreadMembers: () => new Map(),
  physicalFolderOf: (m: { folder?: string }) => m.folder ?? "",
  threadMarkOf: () => ({}),
}));
const args = { press: { deleting: { held: new Set<string>() } }, route: { open: null } } as never;
const own: HistoryLiveOwn = { zone: "UTC", scroller: { current: null } } as never;
describe("history filter holds its results while new mail arrives above", () => {
  beforeEach(() => {
    harness.state.filtering = false;
    harness.state.shifted = 2;
    harness.state.inside = false;
    harness.inputIds = [];
    harness.state.timelineCount = undefined;
  });
  it("keeps the same two results as the archive shifts down", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    harness.state.filtering = true;
    for (const shift of [2, 3, 4]) {
      harness.state.shifted = shift;
      rerender();
      expect(harness.inputIds).toEqual(expect.arrayContaining(["tea", "train"]));
      expect(harness.state.timelineCount).toBe(1);
    }
  });
  it("keeps both when the new letter comes in between them", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    harness.state.filtering = true;
    harness.state.inside = true;
    harness.state.shifted = 3;
    rerender();
    expect(harness.inputIds).toEqual(["tea", "train"]);
  });
  it("holds the same results on a later render and unmounts cleanly", () => {
    const { rerender, unmount } = renderHook(() => useHistoryLive(args, own));
    harness.state.filtering = true;
    for (const shift of [2, 3, 4, 4]) {
      harness.state.shifted = shift;
      rerender();
    }
    expect(harness.inputIds).toEqual(expect.arrayContaining(["tea", "train"]));
    expect(harness.state.timelineCount).toBe(1);
    unmount();
  });
});
