/**
 * ONE ROW PER CONVERSATION ON THE PHONE (owner, 7 Dec 2026): the waiting shelf draws waiting people
 * answering one conversation as one row, named by its participants, keyed by the conversation, and
 * carrying each member's own letters of it: what one decision per member files. A person's other mail
 * stays out of it.
 */
import type { EngineMessage, ScreenerSenderDTO } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { foldConversations, MemoryMirrorStore, rowDecisions, screenerSegments, type SyncChange } from "@ohmail/client-engine";

const now = new Date(Date.UTC(2026, 11, 7, 12));
const at = (hour: number) => new Date(Date.UTC(2026, 11, 7, hour)).toISOString();

const letter = (id: string, address: string, name: string, hour: number, threadId: string, subject: string): EngineMessage => ({
  id, accountId: "acct", mailboxId: "mb", threadId, messageIdHeader: null,
  subject, from: { name, address }, to: [], cc: [], date: at(hour), folder: "ohmail/Screener", snippet: "s", unread: true,
  hasAttachments: false, attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: at(hour),
} as EngineMessage);

async function shelf(...ms: EngineMessage[]) {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(ms.map((m, i) => ({ type: "message", op: "create", id: m.id, seq: i + 1, updatedAt: m.updatedAt, entity: m }) as SyncChange));
  return foldConversations(screenerSegments(store, now).waiting);
}

function members(row: ScreenerSenderDTO) {
  return rowDecisions(row).map(({ sender, representative, ids }) => ({
    id: representative, address: sender.from.address, ids,
  }));
}

describe("a conversation on the phone's waiting shelf", () => {
  it("is one row, named by its participants, keyed by the conversation, holding each member's letters of it", async () => {
    const rows = await shelf(
      letter("g0", "gerrit@achermann.example", "Gerrit", 6, "t-lunch", "Lunch"),
      letter("d1", "diana@achermann.example", "Diana", 8, "t-cosmiq", "Re: Cosmiq Universe"),
      letter("m1", "martina@franck.example", "Martina", 9, "t-cosmiq", "Re: Cosmiq Universe"),
      letter("g1", "gerrit@achermann.example", "Gerrit", 10, "t-cosmiq", "Re: Cosmiq Universe"),
      letter("k1", "kai@elsewhere.example", "Kai", 7, "t-kai", "Hello"),
    );
    // Gerrit's lunch letter stays on a row of its own beside the conversation.
    expect(rows.map((r) => r.conversation?.members.map((m) => m.from.name).join(", ") ?? r.from.name)).toEqual(["Gerrit, Martina, Diana", "Gerrit", "Kai"]);
    const [conversation, rest] = rows;
    expect(members(rest!)).toEqual([{ id: "g0", address: "gerrit@achermann.example", ids: ["g0"] }]);
    expect(conversation!.conversation?.key).toBe("thread:t-cosmiq");
    expect(conversation!.held.at(-1)?.subject).toBe("Re: Cosmiq Universe");
    expect(members(conversation!)).toEqual([
      { id: "g1", address: "gerrit@achermann.example", ids: ["g1"] },
      { id: "m1", address: "martina@franck.example", ids: ["m1"] },
      { id: "d1", address: "diana@achermann.example", ids: ["d1"] },
    ]);
    expect(conversation!.held.map((h) => h.id).sort()).toEqual(["d1", "g1", "m1"]);
  });

  it("CONTROL: one waiting person in a conversation keeps their own row", async () => {
    const rows = await shelf(letter("d1", "diana@achermann.example", "Diana", 8, "t-cosmiq", "Re: Cosmiq Universe"));
    expect(rows.map((r) => [r.from.name, r.from.address, r.conversation])).toEqual([["Diana", "diana@achermann.example", undefined]]);
  });
});
