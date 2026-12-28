// @vitest-environment jsdom
/** A search already about one whole address hides the people panel, so ranking the whole book is skipped. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AddressBookEntry, OhmailEngine } from "@ohmail/client-engine";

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
      retry: vi.fn(),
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
vi.mock("../../src/search/order.js", () => ({
  useSearchSort: () => ["relevance", vi.fn()],
}));
vi.mock("../../src/search/facets.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/search/facets.js")>()),
  useFacets: () => [],
}));

import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

const ADDRESS = ["maple", "example.invalid"].join("@");
const book: readonly AddressBookEntry[] = [
  { address: ADDRESS, name: "Maple", count: 1, lastAt: 0, evidence: "they_wrote" as const },
];

afterEach(() => {
  cleanup();
});

describe("a search opened for one complete address", () => {
  const whole = (query: string) => {
    const people = vi.fn(() => book);
    const list = vi.fn(() => [{ from: { address: ADDRESS, name: "Maple" }, to: [], cc: [] }]);
    const input: SearchListInput = {
      engine: { read: () => ({ stampOf: () => 1, list }) } as unknown as OhmailEngine,
      scope: false,
      searchBy: "people",
      query,
      people,
      onExit: "none",
      onQuery: vi.fn(),
      onOpen: vi.fn(),
      boxRef: { current: null },
      scrollerRef: { current: null },
      t: (key: string) => key,
    };
    return { input, people, list };
  };

  it("skips the book ranking while the query is the whole address", async () => {
    const { input, people, list } = whole(ADDRESS);
    const { result, rerender } = renderHook(({ query }) => useSearchList({ ...input, query }), {
      initialProps: { query: ADDRESS },
    });
    expect(result.current.addressOnly).toBe(true);
    expect(result.current.restingPeople).toEqual([]);
    expect(people).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    await act(async () => {
      rerender({ query: "maple" });
    });
    await vi.waitFor(() => expect(result.current.addressOnly).toBe(false));
    expect(result.current.restingPeople).toEqual([{ person: book[0], from: 1, to: 0 }]);
  });
});
