import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/* Dates at the first of the year plus drawn minute offsets, so the chronological order follows
 * from the offsets alone. Ids padded to two digits so a string tiebreak reads like the numbers. */
const BASE_MS = Date.parse("2025-01-01T00:00:00Z");
const offsetOf = (i: number): number => (i * 7919) % 5000;
const dateOf = (i: number): string => new Date(BASE_MS + offsetOf(i) * 60_000).toISOString();
const pad = (i: number): string => String(i).padStart(2, "0");

const hit = (id: string, date: string | null): SearchHit => ({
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

const idsOf = (hits: readonly SearchHit[]): string[] => hits.map((h) => h.message.id);

const DRAWN: SearchHit[] = [];
for (let i = 0; i < 32; i++) DRAWN.push(hit(pad(i), dateOf(i)));
DRAWN.push(hit("32", null));
DRAWN.push(hit("33", "bad"));

const RANK = new Map([["box", 0]]);

describe("a large local search parses each date once per ordering", () => {
  it("parses no more dates than there are, and orders by newest first with undated last", () => {
    const dated = Array.from({ length: 32 }, (_, i) => i).sort((x, y) => offsetOf(y) - offsetOf(x));
    const expectedDesc = [...dated.map(pad), "33", "32"];
    const parseSpy = vi.spyOn(Date, "parse");
    try {
      const desc = orderHits(DRAWN, "date_desc");
      const parses = parseSpy.mock.calls.length;
      expect(parses).toBeLessThanOrEqual(33);
      expect(idsOf(desc)).toEqual(expectedDesc);

      const asc = orderHits(DRAWN, "date_asc");
      expect(idsOf(asc)).toEqual([...[...dated].reverse().map(pad), "32", "33"]);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("orders sender and mailbox newest-first and leaves relevance untouched", () => {
    const indices = [3, 11, 20];
    const trio = indices.map((i) => hit(pad(i), dateOf(i)));
    const newest = [...trio].sort((x, y) => offsetOf(Number(y.message.id)) - offsetOf(Number(x.message.id)));
    expect(idsOf(orderHits(trio, "sender"))).toEqual(idsOf(newest));
    expect(idsOf(orderHits(trio, "mailbox", RANK))).toEqual(idsOf(newest));

    const asked = [...trio];
    const ranked = orderHits(asked, "relevance");
    expect(ranked).toBe(asked);
    expect(idsOf(ranked)).toEqual(indices.map(pad));
    expect(idsOf(asked)).toEqual(indices.map(pad));
  });
});
