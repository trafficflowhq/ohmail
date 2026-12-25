import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/* Two letters, one sender and one mailbox: only the id and the date differ, so every tie below
 * is decided by the id alone. */
const hit = (id: string, date: string | null): SearchHit => ({
  message: {
    id,
    accountId: "acct",
    mailboxId: "box",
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

const RANK = new Map([["box", 0]]);

describe("ties broken the way the archive breaks them: newest id first", () => {
  const day = "2026-10-01";
  const a = hit("a", day);
  const b = hit("b", day);

  it("puts b before a on every descending tie, whatever the input order", () => {
    expect(idsOf(orderHits([a, b], "date_desc"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([b, a], "date_desc"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([a, b], "sender"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([b, a], "sender"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([a, b], "mailbox", RANK))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([b, a], "mailbox", RANK))).toEqual(["b", "a"]);
  });

  it("keeps date_asc ascending and the input order on a tie", () => {
    expect(idsOf(orderHits([a, b], "date_asc"))).toEqual(["a", "b"]);
    /* The ascending id tiebreak puts them back even when the input was reversed. */
    expect(idsOf(orderHits([b, a], "date_asc"))).toEqual(["a", "b"]);
  });

  it("answers the same way when both dates are absent", () => {
    const n1 = hit("a", null);
    const n2 = hit("b", null);
    expect(idsOf(orderHits([n1, n2], "date_desc"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([n2, n1], "date_desc"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([n1, n2], "sender"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([n2, n1], "sender"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([n1, n2], "mailbox", RANK))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([n2, n1], "mailbox", RANK))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([n1, n2], "date_asc"))).toEqual(["a", "b"]);
  });

  it("keeps undated letters last in all four orders and leaves relevance alone", () => {
    const c = hit("c", null);
    expect(idsOf(orderHits([a, b, c], "date_desc"))).toEqual(["b", "a", "c"]);
    expect(idsOf(orderHits([a, b, c], "date_asc"))).toEqual(["a", "b", "c"]);
    expect(idsOf(orderHits([a, b, c], "sender"))).toEqual(["b", "a", "c"]);
    expect(idsOf(orderHits([a, b, c], "mailbox", RANK))).toEqual(["b", "a", "c"]);
    const asked = [a, b, c];
    const ranked = orderHits(asked, "relevance");
    expect(ranked).toBe(asked);
    expect(idsOf(ranked)).toEqual(["a", "b", "c"]);
    expect(idsOf(asked)).toEqual(["a", "b", "c"]);
  });
});
