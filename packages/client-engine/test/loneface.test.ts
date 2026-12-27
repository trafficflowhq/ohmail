import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { foldOhboxRows } from "../src/ohbox-rows.js";

/**
 * A lone member on an Ohbox row wins every ranking: its own face, its own open target, and no
 * date read at all — a fold over many singletons must not compare each letter with itself.
 */

let dateReads = 0;

/** No sortAt: arrival falls through to the date getter, which counts every read. */
function mk(id: string, threadId: string, unread: boolean, days: number, itipReplyHeader?: boolean): EngineMessage {
  const day = new Date(Date.UTC(2026, 11, 14 + days, 9)).toISOString();
  const m = {
    id, accountId: "acct", mailboxId: "mb", threadId, messageIdHeader: null,
    subject: "Plan", from: { name: id, address: `${id}@example.invalid` }, to: [], cc: [],
    folder: "INBOX", snippet: "", unread, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: day,
    ...(itipReplyHeader ? { itipReplyHeader: true } : {}),
    get date(): string {
      dateReads += 1;
      return day;
    },
  };
  return m as unknown as EngineMessage;
}

describe("a lone member row", () => {
  it("four singletons: every field is the member itself, and no date is read", () => {
    const a = mk("a", "th-a", true, 0);
    const b = mk("b", "th-b", false, 0);
    const c = mk("c", "th-c", true, 0);
    const d = mk("d", "th-d", false, 0, true);
    const rows = foldOhboxRows({ resurfaced: [], new: [a, b, c, d], earlier: [] }, []);
    const reads = dateReads;
    expect(reads, "date reads over a fold of singletons").toBe(0);
    expect(rows.new).toHaveLength(4);
    expect(rows.earlier).toEqual([]);
    expect(rows.resurfaced).toEqual([]);
    const singles: readonly [EngineMessage, number][] = [[a, 1], [b, 0], [c, 1], [d, 0]];
    for (const [i, [m, unreadCount]] of singles.entries()) {
      const row = rows.new[i]!;
      expect(row.key).toBe(m.threadId);
      expect(row.section).toBe("new");
      expect(row.members).toHaveLength(1);
      expect(row.members[0]).toBe(m);
      expect(row.placing).toHaveLength(1);
      expect(row.placing[0]).toBe(m);
      expect(row.face).toBe(m);
      expect(row.openTarget).toBe(m);
      expect(row.unreadCount).toBe(unreadCount);
    }
  });

  it("two members on one thread keep the ranking the fold had", () => {
    const a = mk("a", "th-pair", true, 0);
    const b = mk("b", "th-pair", false, 1);
    const rows = foldOhboxRows({ resurfaced: [], new: [a, b], earlier: [] }, []);
    expect(rows.new).toHaveLength(1);
    const row = rows.new[0]!;
    expect(row.key).toBe("th-pair");
    expect(row.members).toHaveLength(2);
    expect(row.members[0]).toBe(a);
    expect(row.members[1]).toBe(b);
    expect(row.face).toBe(b);
    expect(row.openTarget).toBe(b);
    expect(row.unreadCount).toBe(1);
  });
});