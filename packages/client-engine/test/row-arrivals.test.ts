import type { EngineMessage } from "@ohmail/wire";
import { beforeEach, describe, expect, it } from "vitest";
import { foldOhboxRows } from "../src/ohbox-rows.js";

/**
 * Every ranking reads each member's date once. No rescans, and a tie — or letters with no date at
 * all — still keeps the earlier one in row order.
 */

let dateReads = 0;

beforeEach(() => {
  dateReads = 0;
});

/** No sortAt, no arrivedAt, no filing: the date getter is the arrival source and counts each read. */
function mk(id: string, threadId: string, unread: boolean, days: number | null): EngineMessage {
  const day = days === null ? null : new Date(Date.UTC(2026, 11, 20 + days, 9)).toISOString();
  const m = {
    id, accountId: "acct", mailboxId: "mb", threadId, messageIdHeader: null,
    subject: "Plan", from: { name: id, address: `${id}@example.invalid` }, to: [], cc: [],
    folder: "INBOX", snippet: "", unread, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: day ?? "",
    get date(): string | null {
      dateReads += 1;
      return day;
    },
  };
  return m as unknown as EngineMessage;
}

describe("each arrival is read once per ranking", () => {
  it("three read threads: the newest offset wins, ties and undated keep the first", () => {
    const cedar = [mk("cedar-0", "th-cedar", false, 0), mk("cedar-1", "th-cedar", false, 2), mk("cedar-2", "th-cedar", false, 1)];
    const birch = [mk("birch-0", "th-birch", false, 2), mk("birch-1", "th-birch", false, 2), mk("birch-2", "th-birch", false, 0)];
    const elm = [mk("elm-0", "th-elm", false, null), mk("elm-1", "th-elm", false, null), mk("elm-2", "th-elm", false, null)];
    const rows = foldOhboxRows({ resurfaced: [], new: [...cedar, ...birch, ...elm], earlier: [] }, []);
    expect(rows.new).toHaveLength(3);
    // The old strict-greater scan over the same offsets picks these same members.
    const winners: [EngineMessage, EngineMessage[]][] = [[cedar[1]!, cedar], [birch[0]!, birch], [elm[0]!, elm]];
    for (const [i, [winner, members]] of winners.entries()) {
      const row = rows.new[i]!;
      expect(row.face).toBe(winner);
      expect(row.openTarget).toBe(winner);
      expect(row.members).toEqual(members);
      expect(row.placing).toEqual(members);
      expect(row.unreadCount).toBe(0);
    }
  });

  it("three unread on one thread: twelve date reads, the second member wins", () => {
    const rowanA = mk("rowan-0", "th-rowan", true, 0);
    const rowanB = mk("rowan-1", "th-rowan", true, 2);
    const rowanC = mk("rowan-2", "th-rowan", true, 1);
    const rows = foldOhboxRows({ resurfaced: [], new: [rowanA, rowanB, rowanC], earlier: [] }, []);
    const reads = dateReads;
    expect(rows.new).toHaveLength(1);
    expect(reads, "date reads over the two rankings of three members").toBe(12);
    const row = rows.new[0]!;
    expect(row.face).toBe(rowanB);
    expect(row.openTarget).toBe(rowanB);
    expect(row.unreadCount).toBe(3);
  });
});