/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { LocalSearchResult, SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { useDevicePaint } from "../../src/search/local-pass.js";
import { NO_NARROWING } from "../../src/search/question.js";

/**
 * A search whose second tier holds no hits must not do the conversation-key work of that tier,
 * nor build a fresh list of rows: the matches themselves ARE the rows as shown.
 */
const noon = new Date(Date.UTC(2026, 6, 20, 12)).toISOString();

function hit(id: string, threadId: string): SearchHit {
  const message = {
    id,
    threadId,
    date: noon,
    subject: "a shared thread",
    folder: "INBOX",
    unread: false,
    hasAttachments: false,
    from: { name: null, address: `${id}@fernquell.example` },
    to: [],
    cc: [],
    snippet: "",
    labels: [],
    triage: null,
  } as unknown as EngineMessage;
  return { message, score: 0, matches: [] };
}

function result(items: SearchHit[], similar: SearchHit[]): LocalSearchResult {
  return {
    items,
    similar,
    tier: items.length === 0 && similar.length > 0 ? "similar" : "exact",
    facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
    coverage: { messages: items.length + similar.length, full: 0 },
    indexing: false,
  };
}

const pressed: readonly never[] = [];

describe("a search whose closest-words tier is empty", () => {
  it("reads the thread key once and gives the matches themselves as the rows", () => {
    const a = hit("letter-a", "thread-one");
    const b = hit("letter-b", "thread-one");
    let reads = 0;
    Object.defineProperty(a.message, "threadId", {
      get: () => {
        reads += 1;
        return "thread-one";
      },
      enumerable: true,
    });
    const res = result([a, b], []);
    const { result: paint } = renderHook(() =>
      useDevicePaint(res, "relevance", pressed, false, NO_NARROWING, null),
    );
    const seen = reads; // captured before any comparison
    const { shown, shownExact, similarOn } = paint.current;
    expect(seen, "the thread key is read once, for the fold alone").toBe(1);
    expect(shown, "no second tier, so the rows ARE the matches").toBe(shownExact);
    expect(shown.map((h) => h.message.id)).toEqual(["letter-a"]);
    expect(similarOn).toBe(false);
  });

  it("a tier of only closest words still folds its own conversations", () => {
    const a = hit("letter-a", "thread-one");
    const b = hit("letter-b", "thread-one");
    const c = hit("letter-c", "thread-two");
    const res = result([], [a, b, c]);
    const { result: paint } = renderHook(() =>
      useDevicePaint(res, "relevance", pressed, false, NO_NARROWING, null),
    );
    const { shown, shownExact, similarOn } = paint.current;
    expect(shown.map((h) => h.message.id)).toEqual(["letter-a", "letter-c"]);
    expect(shownExact).toHaveLength(0);
    expect(similarOn).toBe(true);
  });
});
