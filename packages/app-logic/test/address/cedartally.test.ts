/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAddressLive } from "../../src/address/live.js";
import type { PlaceLiveArgs } from "../../src/lists/place-live.js";

const world = vi.hoisted(() => {
  const cedar = "cedar@example.org";
  const cedarOne = { id: "cedar-one", from: { name: null, address: cedar }, to: [], cc: [] };
  const cedarTwo = { id: "cedar-two", from: { name: null, address: cedar }, to: [], cc: [] };
  const state = { version: 1, available: new Set<string>(["cedar-one"]) };
  const view = {
    deviceMessages: [],
    items: [{ hit: { message: cedarOne } }, { hit: { message: cedarTwo } }],
    counts: { any: 0, from: 0, to: 0 },
    coverage: "complete",
    indexing: false,
    archive: { state: "ready", items: [cedarOne, cedarTwo], total: 2, direction: "any", importing: false },
  };
  const fake = {
    subscribe: () => () => {},
    searchIndexRevision: () => 0,
    drainsCompleted: () => 0,
    serverAddressSearchAvailable: () => false,
    storePageRow: (message: { id: string }) => (state.available.has(message.id) ? message : null),
  };
  return { fake, state, view };
});

vi.mock("../../src/engine/context.js", () => ({
  atStamp: (_stamp: number, value: unknown) => value,
  useEngine: () => world.fake,
  useDerivedVersion: () => world.state.version,
  useSearchIndexRevision: () => 0,
}));
vi.mock("../../src/address/archive.js", () => ({ useAddressView: () => world.view }));
vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: { walk: {} }, settled: true, owed: false }),
  usePlaceListKeys: () => {},
}));
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return { ...actual, usePlaceList: (input: { rows: readonly unknown[] }) => ({ rows: input.rows }) };
});
vi.mock("../../src/session/day-clock.js", () => ({
  useDayClock: () => new Date("2026-03-02T09:00:00Z"),
}));

type Shown = {
  list: { rows: { id: string }[] };
  counts: { all: number; from: number; to: number };
  archive?: { archive?: { state: string; total: number; items: { id: string }[] } };
};

it("counts only the archive letters the store still holds", () => {
  const { result, rerender, unmount } = renderHook(() =>
    useAddressLive(
      { route: { sub: "cedar@example.org" }, commands: { open: () => {} } } as unknown as PlaceLiveArgs,
      { zone: "UTC", placeLabel: (folder: string) => folder, back: null } as unknown as {
        zone: string;
        placeLabel: (folder: string) => string;
        back: null;
      },
    ),
  );
  const shown = (): Shown => result.current as unknown as Shown;

  expect(shown().list.rows.map((row) => row.id)).toEqual(["cedar-one"]);
  expect(shown().counts).toEqual({ all: 1, from: 1, to: 0 });
  const first = shown().archive?.archive;
  expect(first?.state).toBe("ready");
  expect(first?.total).toBe(1);
  expect(first?.items.map((m) => m.id)).toEqual(["cedar-one"]);

  world.state.available.add("cedar-two");
  world.state.version += 1;
  rerender();

  expect(shown().list.rows.map((row) => row.id)).toEqual(["cedar-one", "cedar-two"]);
  expect(shown().counts).toEqual({ all: 2, from: 2, to: 0 });
  const second = shown().archive?.archive;
  expect(second?.state).toBe("ready");
  expect(second?.total).toBe(2);
  expect(second?.items.map((m) => m.id)).toEqual(["cedar-one", "cedar-two"]);
  unmount();
});
