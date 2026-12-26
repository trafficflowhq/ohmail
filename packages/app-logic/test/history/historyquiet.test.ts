/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryLive, type HistoryLiveOwn } from "../../src/history/live.js";

/** Mutable fixture state; the engine and reader below stay the same objects on every render. */
const harness = vi.hoisted(() => {
  const state = { derived: 1, messageStamp: 1, lists: 0, rows: [] as { id: string; date: string }[] };
  const reader = {
    list: (kind: string) => ((state.lists += 1), kind === "message" ? state.rows : []),
    stampOf: (kind: string) => (kind === "message" ? state.messageStamp : 0),
  };
  const engine = { read: () => reader };
  return { state, reader, engine, captured: [] as { id: string }[][] };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => harness.engine,
  useDerivedVersion: () => harness.state.derived,
  atStamp: <T>(_stamp: number, value: T): T => value,
}));

vi.mock("../../src/session/day-clock.js", () => ({
  useDayClock: () => new Date("2026-06-01T00:00:00.000Z"),
}));

vi.mock("../../src/lists/quick-find.js", () => ({
  useFiltering: () => false,
  useQuickLetters: (_key: string, rows: unknown) => rows,
  useQuickState: () => ({ words: "" }),
}));

vi.mock("../../src/lists/list-window.js", () => ({
  useListWindow: () => ({ start: 0, end: 0, visibleStart: 0, visibleEnd: 0 }),
}));

vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: { walk: {} } }),
  usePlaceListKeys: () => {},
}));

vi.mock("../../src/press/stable-callback.js", () => ({ useStableCallback: (fn: unknown) => fn }));

vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => harness.reader }));

vi.mock("../../src/text/format.js", () => ({ stampOver: () => 0 }));
vi.mock("../../src/history/model.js", () => ({
  useHistoryList: () => ({ list: {} }),
  monthsOf: () => [],
}));

vi.mock("../../src/session/store-timeline.js", () => ({
  useStoreTimeline: (...rest: unknown[]) => {
    harness.captured.push(rest[2] as { id: string }[]);
    return { state: "ready", length: 0, total: 0, segments: [], want: () => {}, jump: () => {} };
  },
}));

vi.mock("@ohmail/client-engine", () => ({
  placedThreadMembers: () => new Map(),
  physicalFolderOf: (m: { folder?: string }) => m.folder ?? "",
  threadMarkOf: () => ({}),
}));

const args = { press: { deleting: { held: new Set<string>() } }, route: { open: null } } as never;
const own = { zone: "UTC" } as never;

describe("history mirror rows across renders", () => {
  beforeEach(() => {
    harness.state.derived = 1;
    harness.state.messageStamp = 1;
    harness.state.rows = [
      { id: "a", date: "2026-01-01T00:00:00.000Z" },
      { id: "b", date: "2026-01-02T00:00:00.000Z" },
    ];
    harness.captured = [];
  });

  it("keeps the sorted rows by reference when only the derived version moves", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    expect(harness.captured[0]?.map((row) => row.id)).toEqual(["b", "a"]);
    const first = harness.captured[0];
    harness.state.derived = 2;
    rerender();
    expect(harness.captured.length).toBe(2);
    expect(harness.captured[1]).toBe(first);
  });

  it("re-sorts when the message stamp moves to a newer row", () => {
    const { rerender } = renderHook(() => useHistoryLive(args, own));
    const newer = { id: "a", date: "2026-01-03T00:00:00.000Z" };
    harness.state.rows = [newer, { id: "b", date: "2026-01-02T00:00:00.000Z" }];
    harness.state.derived = 3;
    harness.state.messageStamp = 3;
    rerender();
    expect(harness.captured[1]?.map((row) => row.id)).toEqual(["a", "b"]);
    expect(harness.captured[1]?.[0]).toBe(newer);
  });
});
