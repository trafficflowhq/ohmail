// @vitest-environment jsdom
/** With a filter hiding the row under the cursor, Enter's openAt is given a slot that holds a shown hit. */
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine, SearchHit } from "@ohmail/client-engine";
import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

const hit = (id: string): SearchHit => ({
  message: { id } as SearchHit["message"],
  matches: [],
  score: 1,
});
const h = vi.hoisted(() => ({
  slots: [] as Array<SearchHit | "gone" | null>,
  keyCalls: Array<{ cursor: number; openAt: (i: number) => void }>(),
  onOpen: vi.fn(),
}));
vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => ({
    length: h.slots.length,
    offset: 0,
    storeLength: h.slots.length,
    hitAt: (i: number) => (i >= 0 && i < h.slots.length ? h.slots[i] : null),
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
vi.mock("../../src/search/store-pass.js", () => ({
  useStoreWindow: () => ({ win: {}, want: () => {} }),
}));
vi.mock("../../src/search/facets.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/search/facets.js")>();
  return { ...real, useFacets: () => [] };
});
vi.mock("../../src/search/keys.js", () => ({
  useSearchKeys: (args: { cursor: number; openAt: (i: number) => void }) => h.keyCalls.push(args),
}));

const input = (query: string): SearchListInput => ({
  engine: {} as OhmailEngine,
  scope: false,
  searchBy: "words",
  query,
  onExit: "none",
  onQuery: vi.fn(),
  onOpen: h.onOpen,
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
});
const open = (slots: Array<SearchHit | "gone" | null>) => {
  h.slots.push(...slots);
  const view = renderHook(() => useSearchList(input("paper"))).result;
  return { cursor: view.current.cursor, keys: h.keyCalls[h.keyCalls.length - 1] };
};
afterEach(() => {
  cleanup();
  h.slots.length = 0;
  h.keyCalls.length = 0;
  h.onOpen.mockClear();
});

describe("the cursor past a hidden row", () => {
  it("rests on the first shown row when the one under it is hidden", () => {
    const { cursor, keys } = open(["gone", hit("cedar")]);
    expect(cursor).toBe(1);
    expect(keys.cursor).toBe(1);
    keys.openAt(keys.cursor);
    expect(h.onOpen.mock.calls.map((call) => call[0])).toEqual([hit("cedar")]);
  });
  it("holds no cursor and opens nothing when every row is hidden", () => {
    const { cursor, keys } = open(["gone"]);
    expect(cursor).toBe(-1);
    keys.openAt(keys.cursor);
    expect(h.onOpen).not.toHaveBeenCalled();
  });
  it("stands on a pending row rather than skipping it", () => {
    const { cursor, keys } = open([null, hit("cedar")]);
    expect(cursor).toBe(0);
    expect(keys.cursor).toBe(0);
    keys.openAt(keys.cursor);
    expect(h.onOpen).not.toHaveBeenCalled();
  });
  it("opens the single shown row when nothing is hidden", () => {
    const { keys } = open([hit("cedar")]);
    expect(keys.cursor).toBe(0);
    keys.openAt(keys.cursor);
    expect(h.onOpen).toHaveBeenCalledTimes(1);
  });
});
