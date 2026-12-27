import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * The ranking parse is once per letter, before the sort — not on both sides of every comparison.
 * A common query matches many letters, and a comparator that parses per comparison turns the
 * sort into the cost of the whole index. Same order either way: the comparator and the tie rule
 * are unchanged, only the number of parses is.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  folder: "ohmail/News",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-09-08T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

/** Same subject, sender, snippet and fields everywhere; only the id and the date differ. */
function msg(o: { id: string; date: string | null }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: "Invoice",
    from: { name: null, address: "shop@merchant.test" },
    snippet: "",
    date: o.date,
  };
}

const YEAR = "2026-06-01T00:00:00.000Z";

function corpus(): SearchIndex {
  const idx = new SearchIndex();
  // Added c, b, d, a: the answer must come out ranked, not in insertion order.
  for (const m of [
    msg({ id: "c", date: "2025-01-01T00:00:00.000Z" }),
    msg({ id: "b", date: YEAR }),
    msg({ id: "d", date: null }),
    msg({ id: "a", date: YEAR }),
  ]) {
    idx.add(m);
  }
  return idx;
}

describe("ranking parses each date once", () => {
  it("parses each dated letter once, and the undated one never", () => {
    const idx = corpus();
    const spy = vi.spyOn(Date, "parse");
    try {
      const res = idx.search("invoice");
      // Three letters carry a date. A per-comparison parse would call it many more times.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(3);
      // The same order the comparator gives: newest first, a and b tied on date by their id as the archive
      // ties them, the older one after, the undated last.
      expect(res.items.map((h) => h.message.id)).toEqual(["b", "a", "c", "d"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("a limit cuts to hits that are still plain hits", () => {
    const idx = corpus();
    const first = idx.search("invoice").items[0]!;
    const res = idx.search("invoice", { limit: 2 });
    expect(res.items.map((h) => h.message.id)).toEqual(["b", "a"]);
    // The original message references, and nothing from the ranking rows on the hits.
    expect(res.items[0]!.message).toBe(first.message);
    for (const hit of res.items) {
      expect(Object.keys(hit).sort()).toEqual(["matches", "message", "score"]);
    }
  });
});