/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { LocalSearchResult, SearchHit, SearchTier, ServerSearchSort } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { useDevicePaint, useLocalPass } from "../../src/search/local-pass.js";
import { NO_NARROWING } from "../../src/search/question.js";

type AnyEngine = Parameters<typeof useLocalPass>[0];

// Mailbox order on this device: hits over two mailboxes at different addresses draw by address first, newest
// inside each address, in both tiers; a date order asks nothing of the mailbox list.
const at = (day: number): string => new Date(Date.UTC(2026, 11, day)).toISOString();

function hit(id: string, mailboxId: string, day: number): SearchHit {
  const message = {
    id,
    threadId: null,
    date: at(day),
    subject: "letter",
    folder: "INBOX",
    mailboxId,
    unread: false,
    hasAttachments: false,
    from: { name: null, address: "p@example.test" },
    to: [],
    cc: [],
    snippet: "",
    labels: [],
    triage: null,
  } as unknown as EngineMessage;
  return { message, score: 1, matches: [] };
}

// z is newest, then a, then b; z sits in the first mailbox, a and b share the second.
const letterZ = hit("z", "1", 3);
const letterA = hit("a", "2", 2);
const letterB = hit("b", "2", 1);

const answer = (items: SearchHit[], tier: SearchTier, similar: SearchHit[] = []): LocalSearchResult => ({
  items,
  similar,
  tier,
  facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
  coverage: { messages: items.length, full: 0 },
  indexing: false,
});

function makeEngine(asked: LocalSearchResult) {
  let mailboxCalls = 0;
  const engine = {
    subscribe: () => () => {},
    placementStamp: () => 1,
    searchIndexRevision: () => 1,
    warmSearchIndex: () => Promise.resolve(),
    search: () => asked,
    read: () => ({
      stampExcept: () => 1,
      list: (kind: string) => {
        if (kind !== "mailbox") return [];
        mailboxCalls += 1;
        return [
          { id: "1", address: "z@test.example" },
          { id: "2", address: "Ada@test.example" },
        ];
      },
    }),
  };
  return { engine: engine as unknown as AnyEngine, mailboxCalls: () => mailboxCalls };
}

function paintWith(engine: AnyEngine, sort: ServerSearchSort) {
  return renderHook(() => {
    const pass = useLocalPass(engine, "rent", null, false);
    return useDevicePaint(pass.result, sort, [], false, NO_NARROWING, null);
  }).result.current;
}

describe("choosing mailbox order on this device", () => {
  it("under mailbox order the matches draw by address, not date", () => {
    const { engine } = makeEngine(answer([letterZ, letterA, letterB], "exact"));
    expect(paintWith(engine, "mailbox").shown.map((h) => h.message.id)).toEqual(["a", "b", "z"]);
  });

  it("the closest words draw by address too", () => {
    const { engine } = makeEngine(answer([], "similar", [letterZ, letterA, letterB]));
    expect(paintWith(engine, "mailbox").shown.map((h) => h.message.id)).toEqual(["a", "b", "z"]);
  });

  it("under a date order the mailbox list is never read", () => {
    const { engine, mailboxCalls } = makeEngine(answer([letterZ, letterA, letterB], "exact"));
    const paint = paintWith(engine, "date_desc");
    expect(paint.shown.map((h) => h.message.id)).toEqual(["z", "a", "b"]);
    expect(mailboxCalls()).toBe(0);
  });
});
