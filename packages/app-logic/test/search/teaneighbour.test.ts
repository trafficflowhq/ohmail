/** @vitest-environment jsdom */
import type { SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSearchAfterAction } from "../../src/search/after-action.js";

const letter = (id: string): EngineMessage => ({
  id,
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  subject: "a letter",
  from: { name: null, address: "one@ex.example" },
  to: [],
  cc: [],
  date: "2026-12-01T09:00:00.000Z",
  folder: "INBOX",
  snippet: "",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false,
    category: null,
    no_ai: false,
    no_forward: false,
    no_kb: false,
    priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-12-01T09:00:00.000Z",
});
const hitOf = (id: string): SearchHit => ({ message: letter(id), score: 1, matches: [] });

function drawn(...frames: [string[], number][]) {
  let at = 0;
  let lookups = 0;
  const open = vi.fn();
  const close = vi.fn();
  const view = renderHook(() => {
    const [order, cursor] = frames[at];
    return useSearchAfterAction({
      openId: "a",
      question: "tea",
      index: cursor,
      length: order.length,
      hitAt: (i: number) => {
        lookups += 1;
        return order[i] === undefined ? null : hitOf(order[i]);
      },
      /* The letter leaves the list on the last draw only. */
      stillMatches: () => order.includes("a"),
      open,
      close,
    } as unknown as Parameters<typeof useSearchAfterAction>[0]);
  });
  const step = () => {
    at += 1;
    lookups = 0;
    view.rerender();
  };
  return { result: view.result, open, close, lookups: () => lookups, step };
}
function walksForward(h: ReturnType<typeof drawn>, mid?: () => void) {
  expect(h.result.current(letter("a"))).toBe(true);
  h.step();
  mid?.();
  expect(h.open).not.toHaveBeenCalled();
  h.step();
  expect(h.open).toHaveBeenCalledTimes(1);
  expect(h.open).toHaveBeenCalledWith(hitOf("b"), false);
  expect(h.close).not.toHaveBeenCalled();
}

describe("useSearchAfterAction with shifting results", () => {
  it("a letter pushed down, and a list that shrank under it, both walk forward", () => {
    vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      walksForward(drawn([["a", "b"], 0], [["x", "a", "b"], 1], [["x", "b"], 0]));
      walksForward(drawn([["x", "a", "b"], 1], [["a", "b"], 0], [["b"], 0]));
    } finally {
      vi.restoreAllMocks();
    }
  });
  it("an unchanged list still walks forward, with one slot lookup per matching render", () => {
    vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      const steady = drawn([["a", "b"], 0], [["a", "b"], 0], [["b"], 0]);
      walksForward(steady, () => expect(steady.lookups()).toBe(1));
    } finally {
      vi.restoreAllMocks();
    }
  });
});
