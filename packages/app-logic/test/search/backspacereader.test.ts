// @vitest-environment jsdom
/** A cancelled edit must not dismiss the open reader when the overtaken question later arrives without a match. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

const h = vi.hoisted(() => ({
  openMatches: undefined as boolean | undefined,
  dismissPreview: vi.fn(),
}));
vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => ({
    length: 0,
    offset: 0,
    storeLength: 0,
    hitAt: () => null,
    openMatches: h.openMatches,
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
vi.mock("../../src/search/keys.js", () => ({ useSearchKeys: () => {} }));

const input = (query: string): SearchListInput => ({
  engine: {} as OhmailEngine,
  scope: false,
  searchBy: "words",
  query,
  openId: "a",
  dismissPreview: h.dismissPreview,
  onExit: "none",
  onQuery: vi.fn(),
  onOpen: vi.fn(),
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
});
const mounted = (query: string) =>
  renderHook(({ q }) => useSearchList(input(q)), { initialProps: { q: query } });

afterEach(() => {
  cleanup();
  h.openMatches = undefined;
  h.dismissPreview.mockClear();
});

describe("the preview edit across a quick backspace", () => {
  it("keeps the open reader when the cancelled edit's question arrives without a match", async () => {
    h.openMatches = true;
    const { result, rerender } = mounted("paper");
    act(() => {
      result.current.type("papers");
      result.current.type("paper");
    });
    await act(async () => rerender({ q: "paper" }));
    h.openMatches = false;
    await act(async () => rerender({ q: "papers" }));
    expect(h.dismissPreview).not.toHaveBeenCalled();
  });
  it("dismisses once when the latest edit's question arrives without a match", async () => {
    const { result, rerender } = mounted("paper");
    act(() => result.current.type("papers"));
    await act(async () => rerender({ q: "papers" }));
    act(() => result.current.type("papers "));
    await act(async () => rerender({ q: "papers " }));
    h.openMatches = false;
    await act(async () => rerender({ q: "papers " }));
    expect(h.dismissPreview).toHaveBeenCalledTimes(1);
  });
});
