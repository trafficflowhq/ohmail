/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import type { LocalSearchResult } from "@ohmail/client-engine";
import { describe, expect, it, vi } from "vitest";
import { useLocalPass } from "../../src/search/local-pass.js";

/**
 * The filter-only answer comes off the plain mirror list, which never consults the word index: a build settling,
 * which moves the index revision alone, must leave that answer — its very array — untouched, while a moved mirror
 * stamp rebuilds it. A query WITH words does read the index, so there a revision change alone must re-ask.
 */
const at = (day: number): string => new Date(Date.UTC(2026, 11, day)).toISOString();

const letter = (id: string, day: number): EngineMessage =>
  ({
    id,
    threadId: id,
    folder: "INBOX",
    hasAttachments: false,
    date: at(day),
    unread: true,
    from: { name: null, address: "p@example.test" },
    to: [],
    cc: [],
    labels: [],
    triage: null,
  }) as unknown as EngineMessage;

let revision = 1;
let stamp = 1;
let mirror: EngineMessage[] = [letter("b", 1), letter("a", 2)];

const list = vi.fn(() => mirror);
const noHits: LocalSearchResult = {
  items: [],
  similar: [],
  tier: "exact",
  facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
  coverage: { messages: 0, full: 0 },
  indexing: false,
};
const search = vi.fn(() => noHits);
const engine = {
  subscribe: () => () => {},
  placementStamp: () => stamp,
  searchIndexRevision: () => revision,
  warmSearchIndex: () => Promise.resolve(),
  search,
  read: () => ({ stampExcept: () => stamp, list }),
} as unknown as Parameters<typeof useLocalPass>[0];

const ids = (hits: readonly { message: EngineMessage }[]): string[] => hits.map((hit) => hit.message.id);

describe("the index finishing does not re-sort the filter-only answer", () => {
  it("keeps the same array when only the index revision moves, and rebuilds when the stamp moves", () => {
    const { result, rerender } = renderHook(() => useLocalPass(engine, "", null, true));
    const first = result.current.result!.items;
    expect(ids(first)).toEqual(["a", "b"]);

    list.mockClear();
    revision += 1;
    rerender();
    expect(result.current.result!.items).toBe(first);
    expect(list).not.toHaveBeenCalled();

    stamp = 2;
    mirror = [letter("b", 1), letter("a", 2), letter("c", 3)];
    rerender();
    expect(result.current.result!.items).not.toBe(first);
    expect(ids(result.current.result!.items)).toEqual(["c", "a", "b"]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("asks the index again on a revision change alone when words were typed", () => {
    const { rerender } = renderHook(() => useLocalPass(engine, "rent", null, false));
    search.mockClear();
    revision += 1;
    rerender();
    expect(search).toHaveBeenCalledTimes(1);
  });
});
