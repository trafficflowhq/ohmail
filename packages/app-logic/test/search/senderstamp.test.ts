import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

let reads = 0;

/* Each hit's message is a counting getter: the sender sort must read it exactly once per hit. */
const hit = (id: string, date: string | null, address: string): SearchHit => {
  const message = {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "Mill order",
    from: { name: "Mill works", address },
    to: [],
    cc: [],
    date,
    folder: "INBOX",
    snippet: "Die Lieferung kommt am Donnerstag",
    unread: false,
  } as unknown as EngineMessage;
  return {
    get message() {
      reads += 1;
      return message;
    },
    score: 1,
    matches: [],
  } as unknown as SearchHit;
};

const DRAWN: SearchHit[] = [
  hit("0", "2026-03-01", "B@example.org"),
  hit("1", "2026-01-01", "a@example.org"),
  hit("2", "2026-01-01", "A@example.org"),
  hit("3", null, "a@example.org"),
  hit("4", "bad", "a@example.org"),
  hit("5", "2026-02-01", "a@example.org"),
];

describe("the sender sort reads each message once", () => {
  it("reads the message of every hit exactly once, in address then newest order", () => {
    reads = 0;
    const copy = [...DRAWN];
    const out = orderHits(DRAWN, "sender");
    expect(reads).toBe(6);
    // Address first (all but the last share one), newest within it, id tie on date ties,
    // undated (and unparseable) last by id: 5, then 2 before 1, then 4 before 3, then the lone B sender.
    expect(out.map((h) => copy.indexOf(h))).toEqual([5, 2, 1, 4, 3, 0]);
    // The input array itself was not reordered.
    expect(DRAWN.map((h) => copy.indexOf(h))).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
