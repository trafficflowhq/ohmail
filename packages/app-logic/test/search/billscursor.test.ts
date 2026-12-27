// @vitest-environment jsdom
/** A restored exact folder and a later pick can both say the same name; the cursor must tell the paths apart. */
import { act, cleanup, renderHook } from "@testing-library/react";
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
afterEach(() => {
  cleanup();
  h.slots.length = 0;
  h.keyCalls.length = 0;
  h.onOpen.mockClear();
});

describe("two folders that share a name", () => {
  it("tells an exact path apart from a later pick of the same name", () => {
    h.slots.push(hit("Work/Bills0"), hit("Work/Bills1"));
    const { result, rerender } = renderHook(() => useSearchList(input("paper")));
    act(() => result.current.pick({ group: "folder", key: "Bills", raw: "Work/Bills" }));
    act(() => result.current.stand("Work/Bills1"));
    rerender();
    expect(result.current.cursorId).toBe("Work/Bills1");

    h.slots.length = 0;
    h.slots.push(hit("Home/Bills0"), hit("Home/Bills1"));
    act(() => result.current.pick({ group: "folder", key: "Bills", raw: "Home/Bills" }));
    rerender();
    expect(result.current.cursor).toBe(0);
    expect(result.current.cursorId).toBe("Home/Bills0");
    const keys = h.keyCalls[h.keyCalls.length - 1];
    keys.openAt(keys.cursor);
    expect(h.onOpen.mock.calls.map((call) => call[0])).toEqual([hit("Home/Bills0")]);
  });
});
