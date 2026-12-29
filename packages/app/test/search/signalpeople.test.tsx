/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NetworkContext } from "@ohmail/app-logic/session/browser-online";
import { SearchSeat } from "../../src/search/Seat.js";
const world = vi.hoisted(() => ({
  searchBy: undefined as unknown,
  online: false,
  listeners: new Set<() => void>(),
  read: vi.fn<() => Promise<"people" | "words">>(),
}));
vi.mock("../../src/search/SearchAbove.js", () => ({ SearchAbove: () => null }));
vi.mock("../../src/search/blank.js", () => ({ blankOf: () => null }));
vi.mock("../../src/place-list/QuickFind.js", () => ({ useQuickSearchFrom: () => null }));
vi.mock("../../src/place-list/own.js", () => ({ usePlaceListOwn: () => undefined }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    plan: { pointer: "fine" },
    commands: {},
    route: { words: { local: true } },
    host: { capabilities: { searchBy: world.read }, wires: {} },
  }),
  useSearchPosition: () => ({ current: null }),
  useSearchQuery: () => ({ current: "" }),
}));
vi.mock("../../src/frame/route.js", () => ({ fragmentOf: () => "" }));
vi.mock("../../src/frame/room.js", () => ({ useRoomHolds: () => ({ places: new Map() }) }));
vi.mock("../../src/frame/place-live.js", () => ({ usePlaceLiveArgs: () => undefined }));
vi.mock("../../src/tags/preference.js", () => ({ useTagsPreference: () => ({ enabled: false }) }));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/calendar/mail-search.js", () => ({ useCalendarMatches: () => null }));
vi.mock("../../src/host/index.js", () => ({ NONE: Symbol("none") }));
vi.mock("@ohmail/app-logic/session/ui-vitals", () => ({ useSwitchEnded: () => undefined }));
vi.mock("@ohmail/app-logic/search", () => ({
  useSearchLive: (_args: unknown, own: { searchBy: unknown }) => {
    world.searchBy = own.searchBy;
    return { model: { length: 0, facets: [] } };
  },
}));
vi.mock("@ohmail/app-logic/action", () => ({ useActionIds: () => new Set<string>() }));
vi.mock("@ohmail/app-logic/place-list", () => ({ usePlaceVerbs: () => ({ verbs: { bulkVerbs: {} } }) }));
function seatView() {
  return (
    <NetworkContext.Provider
      value={{
        read: () => world.online,
        subscribe(changed: () => void) {
          world.listeners.add(changed);
          return () => world.listeners.delete(changed);
        },
      }}
    >
      <SearchSeat>{null}</SearchSeat>
    </NetworkContext.Provider>
  );
}
async function flip(online: boolean) {
  await act(async () => {
    world.online = online;
    world.listeners.forEach((changed) => changed());
  });
}
afterEach(() => {
  cleanup();
  world.online = false;
  world.read.mockClear();
  world.listeners.clear();
});
it("searching by person finds the person filters once the service returns", async () => {
  world.read.mockImplementation(() =>
    world.online ? Promise.resolve("people") : Promise.reject(new Error("no route")),
  );
  act(() => render(seatView()));
  expect(world.searchBy).toBe("words");
  expect(world.read).toHaveBeenCalledTimes(0);
  await flip(true);
  await vi.waitFor(() => expect(world.searchBy).toBe("people"));
  expect(world.read).toHaveBeenCalledTimes(1);
  await flip(false);
  expect(world.searchBy).toBe("people");
  await flip(true);
  expect(world.read).toHaveBeenCalledTimes(1);
});
it("a server that takes only words is asked once", async () => {
  world.read.mockResolvedValue("words");
  world.online = true;
  let seat: ReturnType<typeof render>;
  act(() => {
    seat = render(seatView());
  });
  await vi.waitFor(() => expect(world.read).toHaveBeenCalledTimes(1));
  await act(() => seat.rerender(seatView()));
  expect(world.searchBy).toBe("words");
  expect(world.read).toHaveBeenCalledTimes(1);
});
