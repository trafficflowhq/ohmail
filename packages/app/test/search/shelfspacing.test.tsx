/**
 * WHAT THE TEST ASKS: the screened place and a personal folder whose key spells the same words with a double space
 * are one name once keyed; both then wear their own path, and a folder whose words stand alone keeps them.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchSeat } from "../../src/search/Seat.js";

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

it("the screened place and a folder spelling it with a double space wear their own paths", () => {
  world.facets = [
    folderGroup([
      ["screened", "ohmail/Screened"],
      ["Screened  out", "Work/Screened  out"],
      ["Paper", "Work/Paper"],
    ]),
  ];
  const { placeOfFolder } = mountSeat();
  expect(placeOfFolder("screened")).toBe("ohmail/Screened");
  expect(placeOfFolder("Screened  out")).toBe("Work/Screened  out");
  expect(placeOfFolder("Paper")).toBe("Paper");
});
