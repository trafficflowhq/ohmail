// @vitest-environment jsdom
/** Submitting a query asks the store to retry even when the local rows are empty, for any word. */
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";

const h = vi.hoisted(() => {
  const retry = vi.fn();
  return { retry };
});

vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => ({
    length: 0,
    offset: 0,
    storeLength: 0,
    hitAt: () => null,
    result: null,
    paint: { shown: [], shownExact: [] },
    store: {
      walker: { atEnd: () => true },
      ready: null,
      passState: "idle",
      available: true,
      retry: h.retry,
      /* facets.ts reads these two off the store object; the plan's shape omits them. */
      question: 0,
      askedText: { current: null },
    },
  }),
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStoreWindow: () => ({ win: {}, want: vi.fn() }),
}));
vi.mock("../../src/search/keys.js", () => ({
  useSearchKeys: () => undefined,
}));

import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

const input = (query: string): SearchListInput => ({
  engine: {} as OhmailEngine,
  scope: false,
  searchBy: "words",
  query,
  onExit: "none",
  onQuery: vi.fn(),
  onOpen: vi.fn(),
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
});

afterEach(() => {
  cleanup();
  h.retry.mockClear();
});

describe("submit with no local matches", () => {
  it("retries once for the word blanc", () => {
    const { result } = renderHook(() => useSearchList(input("blanc")));
    result.current.submit();
    expect(h.retry).toHaveBeenCalledTimes(1);
  });

  it("retries once for the word blanc padded and upper-cased", () => {
    const { result } = renderHook(() => useSearchList(input(" BLANC ")));
    result.current.submit();
    expect(h.retry).toHaveBeenCalledTimes(1);
  });

  it("retries once for a word that never matched", () => {
    const { result } = renderHook(() => useSearchList(input("bleu")));
    result.current.submit();
    expect(h.retry).toHaveBeenCalledTimes(1);
  });
});
