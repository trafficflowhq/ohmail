// @vitest-environment jsdom
/** With a preview open over an owed row, reversing an arrow before the row arrives keeps the open result under the cursor. */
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
  openId: "cedar",
  walkPreview: true,
});
const open = (slots: Array<SearchHit | "gone" | null>) => {
  h.slots.push(...slots);
  const view = renderHook(() => useSearchList(listInput()));
  return { view, keys: () => h.keyCalls[h.keyCalls.length - 1] };
};
afterEach(() => {
  cleanup();
  h.slots.length = 0;
  h.keyCalls.length = 0;
  h.onOpen.mockClear();
});

describe("preview walking over an owed row", () => {
  it("keeps the open result under the cursor when the walk reverses before the row arrives", () => {
    const { view, keys } = open([hit("cedar"), null]);
    act(() => keys().step(1));
    act(() => keys().step(-1));
    h.slots[1] = hit("birch");
    view.rerender(() => useSearchList(listInput()));
    expect(h.onOpen).not.toHaveBeenCalled();
    expect(keys().cursor).toBe(0);
  });
  it("opens the row once when it arrives after a single step down", () => {
    const { view, keys } = open([hit("cedar"), null]);
    act(() => keys().step(1));
    h.slots[1] = hit("birch");
    view.rerender(() => useSearchList(listInput()));
    view.rerender(() => useSearchList(listInput()));
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    const call = h.onOpen.mock.calls[0];
    expect((call[0] as SearchHit).message.id).toBe("birch");
    expect(call[2]).toBe(false);
  });
});
