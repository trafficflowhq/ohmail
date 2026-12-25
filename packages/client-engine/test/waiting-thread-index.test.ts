import type { ScreenerHeldMail, ScreenerSenderDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { conversationKey, foldConversations } from "../src/index.js";

/**
 * Folding many waiting pairs must not re-read every sender id once per conversation. Every pair folds into
 * one conversation row with a small count of id reads, the rest rows still land right after their conversation, and a split pair still returns as its members' own rows.
 */
const pairCount = 200;

let n = 0;
const letter = (thread: string): ScreenerHeldMail => ({
  id: `letter-${++n}`, subject: `subject-${n}`, time: "09:00", body: "", threadId: thread,
});
const rowFor = (index: number): ScreenerSenderDTO => {
  const held = [letter(`thread-${Math.floor(index / 2)}`)];
  return {
    id: held[0]!.id, segment: "waiting",
    from: { name: `sender-${index}`, address: `sender-${index}@example.test` },
    initial: "s", time: "09:00", scope: "sender", ai: null, held, derived: true,
    updatedAt: "2026-12-25T08:00:00.000Z",
  };
};

/** Copies of the rows whose id read is counted; the value stays the original. */
const counting = (rows: ScreenerSenderDTO[]): { wrapped: ScreenerSenderDTO[]; reads: () => number } => {
  let reads = 0;
  const wrapped = rows.map((row) => {
    const { id, ...rest } = row;
    Object.defineProperty(rest, "id", { get: () => { reads += 1; return id; }, enumerable: true, configurable: true });
    return rest as ScreenerSenderDTO;
  });
  return { wrapped, reads: () => reads };
};

describe("the fold indexes each waiting sender's conversation once", () => {
  it("folds 400 waiting senders in 200 pairs with far fewer than 4,000 id reads", () => {
    const rows = Array.from({ length: pairCount * 2 }, (_, index) => rowFor(index));
    const { wrapped, reads } = counting(rows);
    const out = foldConversations(wrapped);
    expect(out.filter((r) => r.conversation !== undefined)).toHaveLength(pairCount);
    expect(reads()).toBeLessThan(4_000);
  });

  it("keeps a sender's letter outside the conversation on its own row right after the conversation", () => {
    const rows = Array.from({ length: pairCount * 2 }, (_, index) => rowFor(index));
    const first = rows[0]!;
    const outside = letter("thread-outside");
    first.held.push(outside);
    const out = foldConversations(rows);
    expect(out[0]!.conversation?.key).toBe(conversationKey("thread-0"));
    expect(out[1]!.conversationRest).toBe(conversationKey("thread-0"));
    expect(out[1]!.held.map((h) => h.id)).toEqual([outside.id]);
    expect(out[1]!.id).toBe(outside.id);
    // The split pair is its members' own rows again, unchanged.
    const splitOut = foldConversations(rows, new Set([conversationKey("thread-0")]));
    expect(splitOut[0]).toBe(first);
    expect(splitOut[1]).toBe(rows[1]!);
  });
});