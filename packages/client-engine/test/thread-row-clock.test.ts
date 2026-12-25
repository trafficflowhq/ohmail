import type { ScreenerHeldMail, ScreenerSenderDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { foldConversations } from "../src/screener-conversations.js";

/**
 * A row speaks for one letter: its time is the newest letter it holds, never another letter's.
 * A conversation row and a member's rest row each take the time from the very letter their id names.
 */
let n = 0;
const letter = (thread: string, time: string): ScreenerHeldMail => ({
  id: `m${++n}`,
  subject: "Re: Cosmiq Universe",
  time,
  body: "",
  threadId: thread,
});
const sender = (address: string, time: string, held: ScreenerHeldMail[]): ScreenerSenderDTO => ({
  id: held.at(-1)!.id,
  segment: "waiting",
  from: { name: address.split("@")[0]!, address },
  initial: address[0]!.toUpperCase(),
  time,
  scope: "sender",
  ai: null,
  held,
  derived: true,
  updatedAt: "2026-12-25T08:00:00.000Z",
});
const shown = (rows: ScreenerSenderDTO[]) => rows.map((r) => [r.id, r.time]);

describe("a folded row shows the time of the letter it names", () => {
  it("a rest row keeps the time of its own newest letter, not the sender's newest conversation letter", () => {
    // The first sender: an older letter elsewhere, then the newest of the shared conversation.
    const elsewhere = letter("thread-other", "09:00");
    const inThread = letter("thread-main", "12:00");
    const first = sender("first@example.test", "12:00", [elsewhere, inThread]);
    const second = sender("second@example.test", "10:00", [letter("thread-main", "10:00")]);

    const rows = foldConversations([first, second]);
    expect(shown(rows)).toEqual([
      [inThread.id, "12:00"],
      [elsewhere.id, "09:00"],
    ]);
    // The row objects the fold was given stay as they were.
    expect(first.time).toBe("12:00");
  });

  it("a conversation row keeps the time of the letter its id names, whatever the member's own time", () => {
    // The first sender holds a letter inside the conversation and one elsewhere; the second sender is older.
    const early = letter("thread-main", "09:00");
    const later = letter("thread-other", "12:00");
    const first = sender("first@example.test", "12:00", [early, later]);
    const second = sender("second@example.test", "08:00", [letter("thread-main", "08:00")]);

    const rows = foldConversations([first, second]);
    expect(shown(rows)).toEqual([
      [early.id, "09:00"],
      [later.id, "12:00"],
    ]);
    expect(first.time).toBe("12:00");
  });
});