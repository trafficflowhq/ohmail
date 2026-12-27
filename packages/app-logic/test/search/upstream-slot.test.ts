// @vitest-environment jsdom
/** Walking up over a waiting row: one that turns out hidden lets the walk continue, one that arrives takes the cursor. */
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
  keyCalls: Array<{ cursor: number; step: (direction: number) => void }>(),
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
  useSearchKeys: (args: { cursor: number; step: (direction: number) => void }) => h.keyCalls.push(args),
}));

const listInput = (): SearchListInput => ({
  engine: {} as OhmailEngine,
  scope: false,
  searchBy: "words",
  query: "paper",
  onExit: "none",
  onQuery: vi.fn(),
  onOpen: h.onOpen,
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
});
const walk = () => {
  h.slots.push(hit("oak"), null, hit("pine"));
  const view = renderHook(() => useSearchList(listInput()));
  return { view, keys: () => h.keyCalls[h.keyCalls.length - 1] };
};
afterEach(() => {
  cleanup();
  h.slots.length = 0;
  h.keyCalls.length = 0;
  h.onOpen.mockClear();
});

describe("walking up over a waiting row", () => {
  it("continues up when the waiting row turns out hidden", () => {
    const { view, keys } = walk();
    act(() => view.result.current.stand("pine"));
    act(() => keys().step(-1));
    expect(view.result.current.cursor).toBe(1);
    h.slots[1] = "gone";
    view.rerender(() => useSearchList(listInput()));
    expect(view.result.current.cursor).toBe(0);
    expect(view.result.current.cursorId).toBe("oak");
    expect(h.onOpen).not.toHaveBeenCalled();
  });
  it("takes the cursor when the waiting row arrives", () => {
    const { view, keys } = walk();
    act(() => view.result.current.stand("pine"));
    act(() => keys().step(-1));
    expect(view.result.current.cursor).toBe(1);
    h.slots[1] = hit("birch");
    view.rerender(() => useSearchList(listInput()));
    expect(view.result.current.cursor).toBe(1);
    expect(view.result.current.cursorId).toBe("birch");
    expect(h.onOpen).not.toHaveBeenCalled();
  });
});
