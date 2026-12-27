/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAddressLive } from "../../src/address/live.js";
import type { PlaceLiveArgs } from "../../src/lists/place-live.js";

const world = vi.hoisted(() => {
  const letterA = { id: "letter-a", folder: "inbox" };
  const letterB = { id: "letter-b", folder: "inbox" };
  const calls: string[] = [];
  const fake = {
    subscribe: () => () => {},
    searchIndexRevision: () => 0,
    drainsCompleted: () => 0,
    serverAddressSearchAvailable: () => false,
    storePageRow: (row: unknown) => row,
    messagesWith: (_address: string, direction: string) => {
      calls.push(direction);
      const hits =
        direction === "any" ? [{ message: letterA }, { message: letterB }] : [{ message: letterA }];
      return { items: hits, counts: { any: 2, from: 1, to: 1 }, indexing: false };
    },
  };
  const captured: { current: unknown } = { current: null };
  return { fake, calls, letterA, letterB, captured };
});

vi.mock("../../src/engine/context.js", () => ({
  atStamp: (_stamp: number, value: unknown) => value,
  useEngine: () => world.fake,
  useDerivedVersion: () => 1,
  useSearchIndexRevision: () => 0,
}));
vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: { walk: {} } }),
  usePlaceListKeys: () => {},
}));
vi.mock("../../src/address/model.js", () => ({
  useAddressList: (input: unknown) => {
    world.captured.current = input;
    return input;
  },
}));
vi.mock("../../src/session/day-clock.js", () => ({
  useDayClock: () => new Date("2026-03-02T09:00:00Z"),
}));

type SeatModel = {
  messages: { id: string }[];
  archive: { items: { hit: { message: { id: string } } }[] };
  choose: (side: "from" | "to") => void;
};

it("opening all reads the address once, and the toggle keeps the full device set for names", () => {
  const { result, unmount } = renderHook(() =>
    useAddressLive(
      {
        route: { sub: "alerts@example.invalid" },
        commands: { open: () => {} },
      } as unknown as PlaceLiveArgs,
      { zone: "UTC", placeLabel: (folder: string) => folder, back: null } as unknown as {
        zone: string;
        placeLabel: (folder: string) => string;
        back: null;
      },
    ),
  );
  const model = () => result.current as unknown as SeatModel;
  expect(world.calls).toEqual(["any"]);

  act(() => {
    model().choose("from");
  });
  expect(world.calls).toEqual(["any", "from"]);
  expect(model().archive.items.map((row) => row.hit.message.id)).toEqual([world.letterA.id]);
  // Names and counts read the whole device set, not only the shown direction.
  expect(model().messages.map((m) => m.id)).toEqual([world.letterA.id, world.letterB.id]);
  expect((world.captured.current as SeatModel).messages.map((m) => m.id)).toEqual([
    world.letterA.id,
    world.letterB.id,
  ]);
  unmount();
});
