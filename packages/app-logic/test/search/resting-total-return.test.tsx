// @vitest-environment jsdom
/** A failed counts answer is not cached: the next return to rest asks the reader again. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";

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

import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

const input = (query: string, readMailboxTotal: () => Promise<number | null>): SearchListInput => ({
  engine: {} as OhmailEngine,
  scope: null,
  searchBy: "words",
  query,
  readMailboxTotal,
  onExit: "none",
  onQuery: vi.fn(),
  onOpen: vi.fn(),
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
});

afterEach(() => {
  cleanup();
});

describe("mailbox total after a failed count", () => {
  it("asks again once the box is cleared after a failed first count", async () => {
    const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(42);
    const { result, rerender } = renderHook(
      ({ query }: { query: string }) => useSearchList(input(query, read)),
      { initialProps: { query: "" } },
    );
    await act(async () => {
      rerender({ query: "" });
    });
    expect(result.current.mailboxTotal).toBe(null);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      rerender({ query: "tea" });
    });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      rerender({ query: "" });
    });
    expect(result.current.mailboxTotal).toBe(42);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps zero cached and never asks again", async () => {
    const read = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(42);
    const { result, rerender } = renderHook(
      ({ query }: { query: string }) => useSearchList(input(query, read)),
      { initialProps: { query: "" } },
    );
    await act(async () => {});
    expect(result.current.mailboxTotal).toBe(0);
    await act(async () => {
      rerender({ query: "tea" });
    });
    await act(async () => {
      rerender({ query: "" });
    });
    expect(result.current.mailboxTotal).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
