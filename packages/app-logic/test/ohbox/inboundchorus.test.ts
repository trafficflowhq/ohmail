/** A Sent copy flagged unread is no incoming voice; the row speaks for the unread received letter. */
import { foldOhboxRows } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { groupPeople, groupSenders } from "../../src/ohbox/people.js";

/** One letter with only the fields the row functions read. */
function letter(id: string, folder: string, date: string): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "t",
    subject: "Plan",
    from: { name: id, address: `${id.toLowerCase()}@example.test` },
    to: [],
    date,
    folder,
    unread: true,
  } as unknown as EngineMessage;
}

describe("a sent copy flagged unread", () => {
  test("does not speak for the row while a received letter waits", () => {
    const ada = letter("Ada", "INBOX", "2026-12-10T10:00:00Z");
    const me = letter("Me", "Sent", "2026-12-10T11:00:00Z");
    const rows = foldOhboxRows({ resurfaced: [], new: [ada], earlier: [me] }, []);
    const row = rows.new[0]!;
    expect(groupSenders(row, (m) => m.id)).toBe("Ada");
    expect(groupPeople(row, undefined).map((p) => [p.letter.id, p.you])).toEqual([
      ["Ada", false],
      ["Me", true],
    ]);
  });

  test("two received letters keep descending arrival order", () => {
    const ada = letter("Ada", "INBOX", "2026-12-10T10:00:00Z");
    const me = letter("Me", "INBOX", "2026-12-10T11:00:00Z");
    const rows = foldOhboxRows({ resurfaced: [], new: [ada, me], earlier: [] }, []);
    const row = rows.new[0]!;
    expect(groupSenders(row, (m) => m.id)).toBe("Me, Ada");
  });
});
