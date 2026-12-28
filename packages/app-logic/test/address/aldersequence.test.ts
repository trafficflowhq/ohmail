/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAddressLive } from "../../src/address/live.js";
import type { PlaceLiveArgs } from "../../src/lists/place-live.js";

const world = vi.hoisted(() => {
  const cedar = "cedar@example.org";
  const sender = { name: null, address: cedar };
  const letter = (id: string, date: string) => ({ id, date, from: sender, to: [], cc: [] });
  const deviceNewest = letter("device-newest", "2026-12-24T08:00:00Z");
  const deviceOldest = letter("device-oldest", "2026-12-19T08:00:00Z");
  const archiveMiddle = letter("archive-middle", "2026-12-22T08:00:00Z");
  const state = { version: 1, available: new Set(["device-newest", "device-oldest", "archive-middle"]) };
  const hit = (message: unknown, archiveOnly: boolean) => ({
    hit: { message, score: 0, matches: [] },
    archiveOnly,
  });
  const view = {
    deviceMessages: [deviceNewest, deviceOldest],
    items: [hit(deviceNewest, false), hit(deviceOldest, false), hit(archiveMiddle, true)],
    counts: { any: 2, from: 2, to: 0 },
    coverage: "complete",
    indexing: false,
    archive: { state: "ready", items: [archiveMiddle], total: 1, direction: "any", importing: false },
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
  useDayClock: () => new Date("2026-12-28T09:00:00Z"),
}));

type Shown = {
  list: { rows: { id: string }[] };
  counts: { all: number; from: number; to: number };
};

function open(): ReturnType<typeof renderHook<() => unknown, Shown>> {
  return renderHook(() =>
    useAddressLive(
      { route: { sub: "cedar@example.org" }, commands: { open: () => {} } } as unknown as PlaceLiveArgs,
      { zone: "UTC", placeLabel: (folder: string) => folder, back: null } as unknown as {
        zone: string;
        placeLabel: (folder: string) => string;
        back: null;
      },
    ),
  );
}

it("stands an archive letter between the device letters by its own date", () => {
  world.state.available.add("archive-middle");
  const { result, unmount } = open();
  const shown = (): Shown => result.current as unknown as Shown;

  expect(shown().list.rows.map((row) => row.id)).toEqual([
    "device-newest",
    "archive-middle",
    "device-oldest",
  ]);
  expect(shown().counts).toEqual({ all: 3, from: 3, to: 0 });
  unmount();
});

it("keeps the device order once the archive letter leaves the store", () => {
  world.state.available.add("archive-middle");
  const { result, rerender, unmount } = open();
  const shown = (): Shown => result.current as unknown as Shown;
  world.state.available.delete("archive-middle");
  world.state.version += 1;
  rerender();

  expect(shown().list.rows.map((row) => row.id)).toEqual(["device-newest", "device-oldest"]);
  expect(shown().counts).toEqual({ all: 2, from: 2, to: 0 });
  unmount();
});

it("keeps two device letters of one time in the device's order beside an archive letter", () => {
  const twin = (id: string) => ({ ...world.view.deviceMessages[1]!, id });
  const added = ["twin-b", "twin-a"].map((id) => ({
    hit: { message: twin(id), score: 0, matches: [] },
    archiveOnly: false,
  }));
  for (const id of ["archive-middle", "twin-b", "twin-a"]) world.state.available.add(id);
  world.view.items.push(...added);
  world.state.version += 1;
  const { result, unmount } = open();
  const ids = (result.current as unknown as Shown).list.rows.map((row) => row.id);
  expect(ids).toEqual(["device-newest", "archive-middle", "device-oldest", "twin-b", "twin-a"]);
  world.view.items.splice(-added.length);
  unmount();
});
