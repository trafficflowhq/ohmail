/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { LocalSearchResult, SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { foldHits, useDevicePaint } from "../../src/search/local-pass.js";
import { NO_NARROWING } from "../../src/search/question.js";

/**
 * THE DEVICE'S FIRST PAINT DRAWS A CONVERSATION ONCE, as the store does: the first member in the order asked stands
 * for it (the best match under relevance, the newest under Newest first), only a member the pressed facets keep, and
 * the closest words never draw a conversation the matches drew.
 */
const at = (h: number): string => new Date(Date.UTC(2026, 6, 20, h)).toISOString();

function hit(
  id: string,
  threadId: string | null,
  hour: number,
  score: number,
  over: Partial<EngineMessage> = {},
): SearchHit {
  const message = {
    id,
    threadId,
    date: at(hour),
    subject: "R&R: Mails und Fernquell",
    folder: "INBOX",
    unread: false,
    hasAttachments: false,
    from: { name: null, address: id.startsWith("own") ? "mila@lichtgrat.example" : "nora@fernquell.example" },
    to: [],
    cc: [],
    snippet: "",
    labels: [],
    triage: null,
    ...over,
  } as unknown as EngineMessage;
  return { message, score, matches: [] };
}

function result(items: SearchHit[], similar: SearchHit[] = []): LocalSearchResult {
  return {
    items,
    similar,
    tier: "exact",
    facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
    coverage: { messages: items.length, full: 0 },
    indexing: false,
  };
}

/** Twelve letters of one conversation, the strongest match in the middle, the account's own replies among them. */
const thread = Array.from({ length: 12 }, (_, k) =>
  hit(
    k % 2 === 1 ? `own-${k}` : `in-${k}`,
    "thread-a",
    k,
    k === 5 ? 9 : 1,
    k % 2 === 1 ? { folder: "Sent Items" } : {},
  ),
);
const others = [hit("solo-1", null, 20, 3), hit("b-1", "thread-b", 15, 2), hit("b-2", "thread-b", 16, 2)];

describe("the device's first paint folds by conversation", () => {
  it("one row per conversation, first claim in the order given", () => {
    const folded = foldHits([...thread, ...others]);
    expect(folded.map((h) => h.message.id)).toEqual(["in-0", "solo-1", "b-1"]);
  });

  it("under relevance the best match stands for its conversation; under Newest first, the newest", () => {
    // The index answers its matches best first.
    const res = result([...thread, ...others].sort((x, y) => y.score - x.score));
    const relevance = renderHook(() => useDevicePaint(res, "relevance", [], false, NO_NARROWING, null)).result
      .current;
    expect(relevance.shown.map((h) => h.message.id)).toEqual(["own-5", "solo-1", "b-1"]);
    const newest = renderHook(() => useDevicePaint(res, "date_desc", [], false, NO_NARROWING, null)).result
      .current;
    expect(newest.shown.map((h) => h.message.id)).toEqual(["solo-1", "b-2", "own-11"]);
    expect(newest.merged, "the facets still count over every member").toHaveLength(15);
  });

  it("a pressed place chooses the member: Sent Items stands for the conversation by its own reply", () => {
    const res = result([...thread, ...others]);
    const sent = renderHook(() =>
      useDevicePaint(
        res,
        "date_desc",
        [{ group: "folder", label: "Sent Items", raw: "Sent Items" }],
        false,
        NO_NARROWING,
        null,
      ),
    ).result.current;
    expect(sent.shown.map((h) => h.message.id)).toEqual(["own-11"]);
  });

  it("the closest words draw a conversation once too", () => {
    const res = result(
      [],
      [hit("in-0", "thread-a", 0, 1), hit("in-1", "thread-a", 1, 1), hit("near", null, 2, 1)],
    );
    const paint = renderHook(() => useDevicePaint(res, "relevance", [], false, NO_NARROWING, null)).result
      .current;
    expect(paint.similarOn).toBe(true);
    expect(paint.shown.map((h) => h.message.id)).toEqual(["in-0", "near"]);
  });
});
