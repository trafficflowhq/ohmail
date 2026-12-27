/**
 * WHAT THE TEST ASKS: a news pile and a personal folder that shares the pile's name stop reading the same word —
 * when two folder picks' words come out equal each wears its own path; words that stand alone stay as they are.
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

it("two folder picks whose words come out equal each wear their own path", () => {
  world.facets = [
    folderGroup([
      ["News", "Work/News"],
      ["reads", "ohmail/News"],
      ["Paper", "Work/Paper"],
    ]),
  ];
  const { placeOfFolder } = mountSeat();
  const words = [placeOfFolder("News"), placeOfFolder("reads"), placeOfFolder("Paper")];
  expect(words).toEqual(["Work/News", "ohmail/News", "Paper"]);
  expect(distanceOf(words[0], "Work/News")).toBe(0);
  expect(distanceOf(words[0], "ohmail/News")).not.toBe(0);
  expect(distanceOf(words[1], "ohmail/News")).toBe(0);
  expect(distanceOf(words[1], "Work/News")).not.toBe(0);
});

it("folder picks whose words stand alone keep them", () => {
  world.facets = [
    folderGroup([
      ["reads", "ohmail/News"],
      ["screened", "Work/screened"],
    ]),
  ];
  const { placeOfFolder } = mountSeat();
  expect(placeOfFolder("reads")).toBe("News");
  expect(placeOfFolder("screened")).toBe("screened");
});
