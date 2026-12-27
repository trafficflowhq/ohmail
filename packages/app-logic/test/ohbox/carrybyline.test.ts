/** A drag carries the recipient of a read conversation, and the sender of one with a letter waiting. */
import { foldOhboxRows, type OhboxRow } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { groupSenders } from "../../src/ohbox/people.js";
import { ohboxDrag } from "../../src/ohbox/row-press.js";

/** One letter with only the fields the row and drag functions read. */
function letter(
  id: string,
  folder: string,
  date: string,
  unread: boolean,
  to: readonly { name: string; address: string }[],
): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "t",
    subject: "Plan",
    from: { name: id, address: `${id.toLowerCase()}@example.test` },
    to,
    date,
    folder,
    unread,
  } as unknown as EngineMessage;
}

/** Ada's letter, and our Sent copy of the thread answering it. */
function thread(adaUnread: boolean): [EngineMessage, EngineMessage] {
  const ada = letter("Ada", "INBOX", "2026-12-15T10:00:00Z", adaUnread, []);
  const me = letter("Me", "Sent", "2026-12-15T11:00:00Z", false, [
    ada.from as { name: string; address: string },
  ]);
  return [ada, me];
}

/** The sender line a drag of this row would carry, read through the row list's own functions. */
function dragFrom(row: OhboxRow, letters: EngineMessage[]): string {
  const byId = new Map(letters.map((m) => [m.id, m]));
  const input = {
    senderName: (m: EngineMessage) => m.id,
    sentLabelOf: (m: EngineMessage) => (m.id === "Me" ? { label: "Me → Ada" } : null),
  };
  const drag = ohboxDrag(
    input as never,
    byId,
    { model: { navRows: [row] }, rowIndexOf: () => 0 } as never,
    { picked: new Set<string>() } as never,
    {} as never,
    (g) => groupSenders(g, (m: EngineMessage) => m.id),
  );
  return drag.sourceFor("Ada")!.label.from;
}

describe("a folded thread's drag byline", () => {
  test("a read conversation keeps the recipient the row shows", () => {
    const [ada, me] = thread(false);
    const rows = foldOhboxRows({ resurfaced: [], new: [], earlier: [ada, me] }, []);
    expect(dragFrom(rows.earlier[0]!, [ada, me])).toBe("Me → Ada");
  });

  test("a waiting letter keeps its sender, even with our copy as the face", () => {
    const [ada, me] = thread(true);
    const rows = foldOhboxRows({ resurfaced: [], new: [ada, me], earlier: [] }, []);
    expect(dragFrom(rows.new[0]!, [ada, me])).toBe("Ada");
  });
});
