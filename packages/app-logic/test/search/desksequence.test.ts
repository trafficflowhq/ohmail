import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/* The sibling test's shape: only the id, the sender's local part and the date vary. */
const hit = (id: string, localPart: string, date: string | null): SearchHit => ({
  message: {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "Desk notes",
    from: { name: "", address: `${localPart}@example.invalid` },
    to: [],
    cc: [],
    date,
    folder: "INBOX",
    snippet: "",
    unread: false,
  } as EngineMessage,
  score: 1,
  matches: [],
});

const idsOf = (hits: readonly SearchHit[]): string[] => hits.map((h) => h.message.id);

describe("sender order compares the precomputed keys as plain strings", () => {
  it("orders punctuated senders by code point, so the plus leads and the underscore closes", () => {
    const hits = [
      hit("0", "desk.team", null),
      hit("1", "desk+team", null),
      hit("2", "desk_team", null),
      hit("3", "desk-team", null),
    ];
    expect(idsOf(orderHits(hits, "sender"))).toEqual(["1", "3", "0", "2"]);
  });

  it("keeps the dated letter before the undated one for one sender, whichever way they arrive", () => {
    const a = hit("a", "Desk", "2026-10-01");
    const b = hit("b", "desk", null);
    expect(idsOf(orderHits([a, b], "sender"))).toEqual(["a", "b"]);
    expect(idsOf(orderHits([b, a], "sender"))).toEqual(["a", "b"]);
  });
});
