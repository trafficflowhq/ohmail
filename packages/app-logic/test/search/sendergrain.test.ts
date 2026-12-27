import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { orderHits } from "../../src/search/order.js";

/* Sixteen hits in four sender groups; every letter of a group differs only by case, so the sort
 * must fold case itself, and folding once per address is the whole point of the grain. */
const hit = (id: string, date: string | null, address: string): SearchHit => ({
  message: {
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
  } as EngineMessage,
  score: 1,
  matches: [],
});

const pad = (i: number): string => String(i).padStart(2, "0");
const LETTERS = ["a", "b", "c", "d"];
const BASE = Date.parse("2026-01-01T00:00:00Z");

/* Group by i % 4; alternate blocks keep the letter upper case so the fold is visible. */
const addressOf = (i: number): string => {
  const letter = LETTERS[i % 4];
  const cased = Math.floor(i / 4) % 2 === 1 ? letter : letter.toUpperCase();
  return `${cased}@example.invalid`;
};

const DRAWN: SearchHit[] = Array.from({ length: 16 }, (_, i) =>
  hit(pad(i), i < 12 ? new Date(BASE + i * 60_000).toISOString() : null, addressOf(i)),
);
const idsOf = (hits: readonly SearchHit[]): string[] => hits.map((h) => h.message.id);

describe("the sender sort folds each address exactly once", () => {
  it("lowers no more addresses than there are hits, maps back the original objects, input unchanged", () => {
    const expected = [
      "08",
      "04",
      "00",
      "12",
      "09",
      "05",
      "01",
      "13",
      "10",
      "06",
      "02",
      "14",
      "11",
      "07",
      "03",
      "15",
    ];
    const spy = vi.spyOn(String.prototype, "toLowerCase");
    let out: readonly SearchHit[];
    try {
      out = orderHits(DRAWN, "sender");
      expect(spy.mock.calls.length).toBeLessThanOrEqual(16);
    } finally {
      spy.mockRestore();
    }
    expect(idsOf(out)).toEqual(expected);
    for (let i = 0; i < expected.length; i++) {
      expect(out[i]).toBe(DRAWN.find((h) => h.message.id === expected[i]));
    }
    expect(idsOf(DRAWN)).toEqual(Array.from({ length: 16 }, (_, i) => pad(i)));
  });

  it("keeps the id tiebreak for two same-sender, same-date letters", () => {
    const day = "2026-10-01";
    const a = hit("a", day, "mill@atelier.example");
    const b = hit("b", day, "mill@atelier.example");
    expect(idsOf(orderHits([a, b], "sender"))).toEqual(["b", "a"]);
    expect(idsOf(orderHits([b, a], "sender"))).toEqual(["b", "a"]);
  });
});
