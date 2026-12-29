// @vitest-environment jsdom
/** Escape empties a field that holds spaces first; only a truly empty field takes the exit. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

type KeyShape = { chord: string; disabled?: boolean; run: (event: KeyboardEvent) => void };
const h = vi.hoisted(() => ({
  keyLists: [] as KeyShape[],
  onQuery: vi.fn(),
  onExit: vi.fn(),
}));
vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => ({
    length: 0,
    offset: 0,
    storeLength: 0,
    hitAt: () => null,
    openMatches: undefined,
    paint: { shown: [], shownExact: [] },
    store: {
      walker: { atEnd: () => true, atBound: () => true },
      rev: 0,
      ready: null,
      passState: "idle",
      available: true,
      retry: vi.fn(),
    },
  }),
}));
vi.mock("../../src/search/store-pass.js", () => ({ useStoreWindow: () => ({ win: {}, want: () => {} }) }));
vi.mock("../../src/search/facets.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/search/facets.js")>();
  return { ...real, useFacets: () => [] };
});
vi.mock("../../src/keys/zone-nav.js", () => ({ useZoneIs: (zone: string) => zone === "list" }));
vi.mock("../../src/keys/keymap.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/keys/keymap.js")>();
  return {
    ...real,
    useKeyBindings: (keys: KeyShape[]) => {
      h.keyLists.push(keys);
    },
  };
});

const input = (query: string): SearchListInput => ({
  engine: {} as OhmailEngine,
  scope: false,
  searchBy: "words",
  query,
  onExit: h.onExit,
  onQuery: h.onQuery,
  straightBack: false,
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
});

const pressEscape = (): void => {
  const latest = h.keyLists.at(-1);
  const escape = latest?.find((binding) => binding.chord === "Escape");
  expect(escape?.disabled).toBe(false);
  act(() => escape?.run(new KeyboardEvent("keydown", { key: "Escape" })));
};

afterEach(() => {
  cleanup();
  h.keyLists.length = 0;
  h.onQuery.mockClear();
  h.onExit.mockClear();
});

describe("Escape over a field that holds only spaces", () => {
  it("clears the spaces with one query write and stays put", () => {
    renderHook(() => useSearchList(input("  ")));
    pressEscape();
    expect(h.onQuery).toHaveBeenCalledTimes(1);
    expect(h.onQuery).toHaveBeenCalledWith("");
    expect(h.onExit).not.toHaveBeenCalled();
  });
  it("exits without a query write when the field is empty", () => {
    renderHook(() => useSearchList(input("")));
    pressEscape();
    expect(h.onExit).toHaveBeenCalledTimes(1);
    expect(h.onQuery).not.toHaveBeenCalled();
  });
});
