/**
 * WHAT THE TEST ASKS: the in: picker's label lookup hands back a folder's own name even when that name collides with
 * a key every object inherits, so the operator matcher can still lowercase it; a real folder still reads its label.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchSeat } from "../../src/search/Seat.js";

const seen = vi.hoisted(() => ({ beside: null as unknown }));

vi.mock("../../src/search/SearchAbove.js", () => ({
  SearchAbove: (props: { beside?: unknown }) => {
    seen.beside = props.beside;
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
/* NONE only stands in for "no such wire"; the value itself never reaches an assertion here. */
vi.mock("../../src/host/index.js", () => ({ NONE: Symbol("none") }));
vi.mock("@ohmail/app-logic/session/ui-vitals", () => ({ useSwitchEnded: () => undefined }));
vi.mock("@ohmail/app-logic/search", () => ({ useSearchLive: () => ({ model: { length: 0 } }) }));
vi.mock("@ohmail/app-logic/action", () => ({ useActionIds: () => new Set<string>() }));
vi.mock("@ohmail/app-logic/place-list", () => ({ usePlaceVerbs: () => ({ verbs: { bulkVerbs: {} } }) }));

type Words = { placeOfFolder: (key: string) => string };

function mountSeat(): Words {
  seen.beside = null;
  render(<SearchSeat>{null}</SearchSeat>);
  return (seen.beside as { words: Words }).words;
}

afterEach(() => {
  cleanup();
});

it("a folder named like an inherited key comes back as its own words", () => {
  const { placeOfFolder } = mountSeat();
  expect(placeOfFolder("constructor")).toBe("constructor");
  expect(placeOfFolder("constructor").toLowerCase()).toBe("constructor");
  expect(placeOfFolder("__proto__")).toBe("__proto__");
  expect(placeOfFolder("__proto__").toLowerCase()).toBe("__proto__");
});

it("a real folder still reads its label", () => {
  expect(mountSeat().placeOfFolder("ohbox")).toBe("Ohbox");
});
