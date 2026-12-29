import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/*
 * "One rule for the list comparators": storeInstantOf is `sortAt ?? date`
 * (client-engine/src/store-pages.ts), shownDateOf clamps a lying header against sortAt
 * (client-engine/src/stamp.ts), and the narrowing's own searchDateOf reads sortAt. A hit's
 * place in a date sort must read the same instant, or a letter the list stamps as one day is
 * ordered as another day here.
 */
const hit = (
  id: string,
  over: { date: string | null; sortAt?: string | null; arrivedAt?: string | null },
): SearchHit => ({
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
    folder: "INBOX",
    snippet: "The delivery arrives on Thursday",
    unread: false,
    ...over,
  } as EngineMessage,
  score: 1,
  matches: [],
});

const idsOf = (hits: readonly SearchHit[]): string[] => hits.map((h) => h.message.id);

describe("a date sort reads the sort instant the rest of the search reads", () => {
  it("places a lying header and a missing header by sortAt, not by the header alone", () => {
    const lying = hit("lying", {
      date: "2027-06-01T10:00:00Z", // a header the sender got wrong; arrival says 2026-12-20
      sortAt: "2026-12-20T09:00:00Z",
      arrivedAt: "2026-12-20T09:00:00Z",
    });
    const missing = hit("missing", {
      date: null, // the stranger sent no Date: header; arrival says 2026-12-25
      sortAt: "2026-12-25T08:00:00Z",
      arrivedAt: "2026-12-25T08:00:00Z",
    });
    const plain = hit("plain", { date: "2026-12-10T12:00:00Z" });
    // The newest by the one instant: missing (12-25), lying (12-20), plain (12-10).
    expect(idsOf(orderHits([lying, plain, missing], "date_desc"))).toEqual(["missing", "lying", "plain"]);
    expect(idsOf(orderHits([lying, plain, missing], "date_asc"))).toEqual(["plain", "lying", "missing"]);
  });

  it("places a letter with neither by its arrival, the instant its row shows", () => {
    const bare = hit("z-bare", { date: null, arrivedAt: "2026-12-25T08:00:00Z" });
    const older = hit("a-older", {
      date: null,
      sortAt: "2026-12-20T09:00:00Z",
      arrivedAt: "2026-12-20T09:00:00Z",
    });
    expect(idsOf(orderHits([older, bare], "date_desc"))).toEqual(["z-bare", "a-older"]);
    expect(idsOf(orderHits([bare, older], "date_asc"))).toEqual(["a-older", "z-bare"]);
  });
});
