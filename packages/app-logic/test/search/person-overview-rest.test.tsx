// @vitest-environment jsdom
/** A search opened already narrowed to one person counts nobody: the whole book is read only once the person leaves. */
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

describe("a search opened with one person already linked", () => {
  const narrowed = () => {
    const people = vi.fn(() => book);
    const list = vi.fn(() => [{ from: { address: ADDRESS, name: "Maple" }, to: [], cc: [] }]);
    const input: SearchListInput = {
      engine: { read: () => ({ stampOf: () => 1, list }) } as unknown as OhmailEngine,
      scope: false,
      searchBy: "people",
      query: "",
      linkWords: { who: ADDRESS, dir: "from" },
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

  it("counts nobody while the linked person stands", () => {
    const { input, people, list } = narrowed();
    const { result } = renderHook(() => useSearchList(input));
    expect(result.current.person).toEqual({ address: ADDRESS, name: null, dir: "from" });
    expect(result.current.restingPeople).toEqual([]);
    expect(people).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("counts the book again once the person is cleared", () => {
    const { input, people, list } = narrowed();
    const { result } = renderHook(() => useSearchList(input));
    act(() => {
      result.current.setPerson(null);
    });
    expect(people).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(result.current.restingPeople).toEqual([{ person: book[0], from: 1, to: 0 }]);
  });
});
