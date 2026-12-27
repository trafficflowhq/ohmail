import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

const BASE_MS = 1700000000000;
const offsetOf = (i: number): number => (i * 13) % 32;
const dateOf = (i: number): string => new Date(BASE_MS + offsetOf(i) * 60_000).toISOString();

/* One shared message object behind a counting getter: every read of `hit.message` is counted, so
 * reads inside the comparator show up. */
const COUNTED: { hits: SearchHit[]; reads: () => number; reset: () => void } = (() => {
  let reads = 0;
  const hits: SearchHit[] = [];
  for (let i = 0; i < 32; i++) {
    const message = {
      id: String(i),
      accountId: "acct",
      mailboxId: "box",
      threadId: null,
      messageIdHeader: null,
      subject: "Kiln order",
      from: { name: "Kiln workshop", address: "kiln@atelier.example" },
      to: [],
      cc: [],
      date: dateOf(i),
      folder: "INBOX",
      snippet: "Die Lieferung kommt am Donnerstag",
      unread: false,
    } as EngineMessage;
    hits.push({
      score: 1,
      matches: [],
      get message() {
        reads++;
        return message;
      },
    } as SearchHit);
  }
  return { hits, reads: () => reads, reset: () => (reads = 0) };
})();

const plain = (id: string, date: string | null): SearchHit => ({
  message: {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "Kiln order",
    from: { name: "Kiln workshop", address: "kiln@atelier.example" },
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

describe("a date ordering reads each message at most once", () => {
  it("orders by the drawn offsets with no more reads than there are hits, both directions", () => {
    // gcd(13, 32) is one, so every offset is distinct: no ties to break.
    const byOffsetDesc = Array.from({ length: 32 }, (_, i) => i).sort((x, y) => offsetOf(y) - offsetOf(x));
    const byOffsetAsc = [...byOffsetDesc].reverse();

    for (const [sort, expected] of [
      ["date_desc" as const, byOffsetDesc],
      ["date_asc" as const, byOffsetAsc],
    ] as const) {
      COUNTED.reset();
      const out = orderHits(COUNTED.hits, sort);
      const reads = COUNTED.reads();
      expect(reads).toBeLessThanOrEqual(32);
      for (let j = 0; j < 32; j++) expect(out[j]).toBe(COUNTED.hits[expected[j]]);
    }
  });

  it("breaks ties by id and keeps undated and unparseable last in both directions", () => {
    const four = [
      plain("a", "2025-06-01"),
      plain("b", "2025-06-01"),
      plain("c", null),
      plain("d", "nonsense"),
    ];
    expect(orderHits(four, "date_desc").map((h) => h.message.id)).toEqual(["b", "a", "d", "c"]);
    expect(orderHits(four, "date_asc").map((h) => h.message.id)).toEqual(["a", "b", "c", "d"]);
  });
});
