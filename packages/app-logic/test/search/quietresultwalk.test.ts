/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { LocalSearchResult, SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { useDevicePaint } from "../../src/search/local-pass.js";
import type { SearchNarrowing } from "../../src/search/question.js";

/**
 * STEPPING THROUGH PREVIEWS MUST NOT REDO THE DATE CHECKS AND THE FOLDING for a question the open letter cannot
 * change: the open letter exempts rows only where the question asks for unread. Elsewhere the rows stay the same
 * array while the letter moves from one result to the next.
 */
const noon = new Date(Date.UTC(2026, 6, 20, 12)).toISOString();

function hit(id: string): SearchHit {
  const message = {
    id,
    threadId: `thread-${id}`,
    date: noon,
    subject: "a quiet morning",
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
const days: SearchNarrowing = { person: null, unread: false, date: { from: "2026-01-01", to: "2026-12-31" } };
const unreadDays: SearchNarrowing = { ...days, unread: true };

describe("stepping through previews keeps the date search results ready", () => {
  it("a read question keeps the shown rows while the open letter moves", () => {
    const res = result([hit("letter-a"), hit("letter-b")]);
    const { result: paint, rerender } = renderHook(
      ({ openId }) => useDevicePaint(res, "date_desc", pressed, false, days, openId),
      { initialProps: { openId: "letter-a" as string | null } },
    );
    const first = paint.current.shown;
    expect(first.map((h) => h.message.id)).toEqual(["letter-b", "letter-a"]);
    rerender({ openId: "letter-b" });
    expect(paint.current.shown, "the same rows after opening the next letter").toBe(first);
    expect(paint.current.shown.map((h) => h.message.id)).toEqual(["letter-b", "letter-a"]);
  });

  it("an unread question still follows the open letter", () => {
    const res = result([hit("letter-a"), hit("letter-b")]);
    const { result: paint, rerender } = renderHook(
      ({ openId }) => useDevicePaint(res, "date_desc", pressed, false, unreadDays, openId),
      { initialProps: { openId: "letter-a" as string | null } },
    );
    expect(paint.current.shown.map((h) => h.message.id)).toEqual(["letter-a"]);
    rerender({ openId: "letter-b" });
    expect(paint.current.shown.map((h) => h.message.id)).toEqual(["letter-b"]);
  });
});
