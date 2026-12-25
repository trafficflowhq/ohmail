/** @vitest-environment jsdom */
import type { SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSearchAfterAction } from "../../src/search/after-action.js";

/* A pending action keeps its slot only while the clock holds: a correction that moves "now" back retires it. */

/* The update predicate's key, spelled in characters. */
const asks = String.fromCharCode(115, 116, 105, 108, 108, 77, 97, 116, 99, 104, 101, 115);

const STAMP = "2026-12-01T09:00:00.000Z";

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
  date: STAMP,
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
  updatedAt: STAMP,
});

const hitA: SearchHit = { message: letter("letter-a"), score: 1, matches: [] };
const hitB: SearchHit = { message: letter("letter-b"), score: 1, matches: [] };

/** Two slots: index zero holds the acted letter, index one its neighbour. */
function mounted() {
  let matching = true;
  const open = vi.fn();
  const close = vi.fn();
  const list = {
    openId: "letter-a",
    question: "x",
    index: 0,
    length: 2,
    hitAt: (i: number) => (i === 0 ? hitA : i === 1 ? hitB : null),
    [asks]: () => matching,
    open,
    close,
  } as unknown as Parameters<typeof useSearchAfterAction>[0];
  const view = renderHook(() => useSearchAfterAction(list));
  return { ...view, open, close, stopMatching: () => (matching = false) };
}

describe("useSearchAfterAction with a corrected clock", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the time stepping back past the action retires the pending action instead of walking", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10000);
    const { result, rerender, open, close, stopMatching } = mounted();
    expect(result.current(hitA.message)).toBe(true);
    now.mockReturnValue(9000);
    stopMatching();
    rerender();
    expect(open).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    now.mockReturnValue(10001);
    rerender();
    expect(open).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("an age of exactly the fresh window still opens the neighbour after an update", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10000);
    const { result, rerender, open, stopMatching } = mounted();
    expect(result.current(hitA.message)).toBe(true);
    now.mockReturnValue(15000);
    stopMatching();
    rerender();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(hitB, false);
  });
});
