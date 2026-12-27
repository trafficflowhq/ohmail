/**
 * WHAT THE TEST ASKS: a personal folder whose own name collides with a view key still reads its own words in the
 * menu and in the in: matcher; a system folder keeps its view's words and any other key passes through as it is.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchSeat } from "../../src/search/Seat.js";
import { distanceOf } from "../../src/search/folder-word.js";

const world = vi.hoisted(() => ({ beside: null as unknown, facets: [] as unknown[] }));

vi.mock("../../src/search/SearchAbove.js", () => ({
  SearchAbove: (props: { beside?: unknown }) => {
    world.beside = props.beside;
    return null;
  },
}));
vi.mock("../../src/search/blank.js", () => ({ blankOf: () => null }));
vi.mock("../../src/place-list/QuickFind.js", () => ({ useQuickSearchFrom: () => null }));
vi.mock("../../src/place-list/own.js", () => ({ usePlaceListOwn: () => undefined }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    plan: { pointer: "fine" },
    commands: {},
    route: { words: { local: true } },
    host: { capabilities: { searchBy: "words" }, wires: {} },
    previousProduct: null,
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
  useSearchLive: () => ({ model: { length: 0, facets: world.facets } }),
}));
vi.mock("@ohmail/app-logic/action", () => ({ useActionIds: () => new Set<string>() }));
vi.mock("@ohmail/app-logic/place-list", () => ({ usePlaceVerbs: () => ({ verbs: { bulkVerbs: {} } }) }));

type Words = { placeOfFolder: (key: string) => string };

function mountSeat(): Words {
  render(<SearchSeat>{null}</SearchSeat>);
  return (world.beside as { words: Words }).words;
}

function folderGroup(entries: readonly (readonly [string, string | null])[]) {
  return {
    group: "folder",
    items: entries.map(([key, raw]) => ({
      pick: { group: "folder", key, raw },
      label: key,
      count: 1,
      pressed: false,
    })),
  };
}

afterEach(() => {
  cleanup();
});

it("a personal folder that shares a view key's name reads its own words", () => {
  world.facets = [
    folderGroup([
      ["reads", "Work/reads"],
      ["screened", "screened"],
    ]),
  ];
  const { placeOfFolder } = mountSeat();
  expect(placeOfFolder("reads")).toBe("reads");
  expect(distanceOf(placeOfFolder("reads"), "reads")).toBe(0);
  expect(placeOfFolder("screened")).toBe("screened");
  expect(distanceOf(placeOfFolder("screened"), "screened")).toBe(0);
});

it("a system folder keeps its view's words and another key passes through", () => {
  world.facets = [
    folderGroup([
      ["reads", "ohmail/News"],
      ["Work/Paper", "Work/Paper"],
    ]),
  ];
  const { placeOfFolder } = mountSeat();
  expect(placeOfFolder("reads")).toBe("News");
  expect(placeOfFolder("Work/Paper")).toBe("Work/Paper");
});
