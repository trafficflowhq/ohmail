import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/* Same mailbox and sender for every hit: only the id and the date can decide the order. */
const hit = (id: string, date: string | null): SearchHit => ({
  message: {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "Order note",
    from: { name: "Atelier", address: "atelier@example.test" },
    to: [],
    cc: [],
    date,
    folder: "INBOX",
    snippet: "The delivery arrives on Thursday",
    unread: false,
  } as EngineMessage,
  score: 1,
  matches: [],
});

const idsOf = (hits: readonly SearchHit[]): string[] => hits.map((h) => h.message.id);

describe("date sorts touch the ids only when the dates tie", () => {
  it("never compares ids when every date is distinct", () => {
    const a = hit("a", "2026-12-01T12:00:00Z");
    const b = hit("b", "2026-12-02T12:00:00Z");
    const c = hit("c", null);
    const input = [a, b, c];
    let desc: readonly SearchHit[] = [];
    let asc: readonly SearchHit[] = [];
    let calls = 0;
    const spy = vi.spyOn(String.prototype, "localeCompare");
    try {
      desc = orderHits(input, "date_desc");
      asc = orderHits(input, "date_asc");
      calls = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(idsOf(desc)).toEqual(["b", "a", "c"]);
    expect(idsOf(asc)).toEqual(["a", "b", "c"]);
    expect(calls).toBe(0);
    expect(idsOf(input)).toEqual(["a", "b", "c"]);
  });

  it("still breaks equal-date and missing-date ties by id in both directions", () => {
    const day = "2026-12-01T12:00:00Z";
    const a = hit("a", day);
    const b = hit("b", day);
    const c = hit("c", null);
    const d = hit("d", null);
    const input = [a, b, c, d];
    expect(idsOf(orderHits(input, "date_desc"))).toEqual(["b", "a", "d", "c"]);
    expect(idsOf(orderHits(input, "date_asc"))).toEqual(["a", "b", "c", "d"]);
    expect(idsOf(input)).toEqual(["a", "b", "c", "d"]);
  });
});
