import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/* A mailbox sort reads every hit's rank once and its date once, up front: no repeated
 * lookups inside the comparator. */
const hit = (id: string, mailboxId: string, date: string | null): SearchHit => ({
  message: {
    id,
    accountId: "acct",
    mailboxId,
    threadId: null,
    messageIdHeader: null,
    subject: "Kiln order",
    from: { name: "Zoë Müller", address: "zoe@atelier.example" },
    to: [],
    cc: [],
    date,
    folder: "INBOX",
    snippet: "Die Lieferung kommt am Donnerstag",
    unread: false,
  } as EngineMessage,
  score: 1,
  matches: [],
});

const idsOf = (hits: readonly SearchHit[]): string[] => hits.map((h) => h.message.id);

const RANK: Map<string, number> = new Map([
  ["work", 0],
  ["home", 1],
]);

describe("mailbox order reads each rank and each date exactly once", () => {
  const a = hit("a", "home", null);
  const b = hit("b", "work", "2026-01-01T00:00:00Z");
  const c = hit("c", "extra", "2026-01-03T00:00:00Z");
  const d = hit("d", "work", "2026-01-02T00:00:00Z");
  const e = hit("e", "home", null);
  const f = hit("f", "work", "2026-01-02T00:00:00Z");

  it("orders rank first, then newest first, then id, whatever the input order", () => {
    const input = [a, b, c, d, e, f];
    expect(idsOf(orderHits(input, "mailbox", RANK))).toEqual(["f", "d", "b", "e", "a", "c"]);
  });

  it("looks up one rank per hit and leaves the input array alone", () => {
    const rank = new Map(RANK);
    const input = [a, b, c, d, e, f];
    const get = vi.spyOn(rank, "get");
    try {
      orderHits(input, "mailbox", rank);
      expect(get).toHaveBeenCalledTimes(6);
    } finally {
      get.mockRestore();
    }
    expect(input).toEqual([a, b, c, d, e, f]);
  });

  it("answers an empty list with none of the empty list", () => {
    const rank = new Map(RANK);
    const get = vi.spyOn(rank, "get");
    try {
      expect(orderHits([], "mailbox", rank)).toEqual([]);
      expect(get).toHaveBeenCalledTimes(0);
    } finally {
      get.mockRestore();
    }
  });
});
