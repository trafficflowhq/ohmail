/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { LocalSearchResult, SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { useDevicePaint } from "../../src/search/local-pass.js";
import { NO_NARROWING } from "../../src/search/question.js";

/**
 * THE ARCHIVE ANSWER REPLACES THE DEVICE'S PAINT: once the store's page is ready the local sender sort must not run
 * at all, so no sender is read for rows nobody draws.
 */
const noon = new Date(Date.UTC(2026, 6, 20, 12)).toISOString();

function countingHit(id: string, reads: { count: number }): SearchHit {
  const message = {
    id,
    threadId: `thread-${id}`,
    date: noon,
    subject: "a quiet morning",
    folder: "INBOX",
    unread: false,
    hasAttachments: false,
    from: {
      name: null,
      get address(): string {
        reads.count += 1;
        return `${id}@fernquell.example`;
      },
    },
    to: [],
    cc: [],
    snippet: "",
    labels: [],
    triage: null,
  } as unknown as EngineMessage;
  return { message, score: 0, matches: [] };
}

function result(items: SearchHit[]): LocalSearchResult {
  return {
    items,
    similar: [],
    tier: "exact",
    facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
    coverage: { messages: items.length, full: 0 },
    indexing: false,
  };
}

const pressed: readonly never[] = [];

describe("the archive's arrival skips the local sender sort", () => {
  it("while ready, fresh hits draw no rows and read no sender", () => {
    const reads = { count: 0 };
    const first = result([countingHit("z", reads), countingHit("a", reads)]);
    const { result: paint, rerender } = renderHook(
      ({ res, ready }: { res: LocalSearchResult; ready: boolean }) =>
        useDevicePaint(res, "sender", pressed, ready, NO_NARROWING, null),
      { initialProps: { res: first, ready: true } },
    );
    expect(paint.current.shown).toEqual([]);
    expect(paint.current.shownExact).toEqual([]);
    const fresh = result([countingHit("z", reads), countingHit("a", reads)]);
    rerender({ res: fresh, ready: true });
    expect(paint.current.shown).toEqual([]);
    expect(paint.current.shownExact).toEqual([]);
    expect(reads.count, "no sender read across both renders").toBe(0);
  });

  it("let go again, the same result still paints the sender order", () => {
    const reads = { count: 0 };
    const res = result([countingHit("z", reads), countingHit("a", reads)]);
    const { result: paint, rerender } = renderHook(
      ({ ready }: { ready: boolean }) => useDevicePaint(res, "sender", pressed, ready, NO_NARROWING, null),
      { initialProps: { ready: true } },
    );
    rerender({ ready: false });
    expect(paint.current.shown.map((h) => h.message.id)).toEqual(["a", "z"]);
    expect(res.items.map((h) => h.message.id)).toEqual(["z", "a"]);
  });
});
