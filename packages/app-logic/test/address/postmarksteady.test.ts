/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAddressLive } from "../../src/address/live.js";
import type { PlaceLiveArgs } from "../../src/lists/place-live.js";

const world = vi.hoisted(() => {
  const sender = { name: null, address: "cedar@example.org" };
  const letter = (id: string, date: string | null, sortAt?: string) => ({
    id,
    date,
    sortAt,
    from: sender,
    to: [],
    cc: [],
  });
  type Letter = ReturnType<typeof letter>;
  type Item = { hit: { message: Letter; score: number; matches: [] }; archiveOnly: boolean };
  type Pass =
    | { state: "searching" }
    | { state: "ready"; items: Letter[]; total: number; direction: "any"; importing: boolean };
  const hit = (message: Letter, archiveOnly: boolean): Item => ({
    hit: { message, score: 0, matches: [] },
    archiveOnly,
  });
  const state = { version: 1 };
  const view = {
    deviceMessages: [] as Letter[],
    items: [] as Item[],
    counts: { any: 0, from: 0, to: 0 },
    coverage: "complete",
    indexing: false,
    archive: { state: "searching" } as Pass,
  };
  const fake = {
    subscribe: () => () => {},
    searchIndexRevision: () => 0,
    drainsCompleted: () => 0,
    serverAddressSearchAvailable: () => false,
    storePageRow: (message: Letter) => message,
  };
  return { fake, state, view, letter, hit };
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
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => new Date("2026-12-28T09:00:00Z") }));

type Shown = { list: { rows: { id: string }[] } };
function open(): ReturnType<typeof renderHook<() => unknown, Shown>> {
  const own = { zone: "UTC", placeLabel: (folder: string) => folder, back: null };
  return renderHook(() =>
    useAddressLive(
      { route: { sub: "cedar@example.org" }, commands: { open: () => {} } } as unknown as PlaceLiveArgs,
      own as unknown as Parameters<typeof useAddressLive>[1],
    ),
  );
}

it("ranks a notice without a Date above dated device letters, then keeps an archive letter last", () => {
  const earlier = world.letter("earlier", "2026-12-27T14:00:00Z");
  const notice = world.letter("notice", null, "2026-12-28T09:00:00Z");
  world.view.items = [world.hit(earlier, false), world.hit(notice, false)];
  world.view.counts = { any: 2, from: 2, to: 0 };
  world.view.archive = { state: "searching" };
  const { result, rerender, unmount } = open();
  const shown = (): Shown => result.current as unknown as Shown;
  expect(shown().list.rows.map((row) => row.id)).toEqual(["notice", "earlier"]);
  const old = world.letter("old", "2026-12-01T08:00:00Z");
  world.view.items = [...world.view.items, world.hit(old, true)];
  world.view.archive = { state: "ready", items: [old], total: 1, direction: "any", importing: false };
  world.state.version += 1;
  rerender();
  expect(shown().list.rows.map((row) => row.id)).toEqual(["notice", "earlier", "old"]);
  unmount();
});

it("keeps two device hits of one time in the device order", () => {
  const first = world.letter("b", "2026-12-27T14:00:00Z");
  const second = world.letter("a", "2026-12-27T14:00:00Z");
  world.view.items = [world.hit(first, false), world.hit(second, false)];
  world.view.counts = { any: 2, from: 2, to: 0 };
  world.view.archive = { state: "searching" };
  const { result, unmount } = open();
  expect((result.current as unknown as Shown).list.rows.map((row) => row.id)).toEqual(["b", "a"]);
  unmount();
});
