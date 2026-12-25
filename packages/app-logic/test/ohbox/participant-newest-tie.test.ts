/** A participant whose letters arrived at the same instant: the row's people must keep the newest name. */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { groupPeople } from "../../src/ohbox/people.js";

interface Spec {
  id: string;
  name: string;
  date: string;
  unread: boolean;
}

/** One inbound letter; only the tied pair shares an address. */
function letter(m: Spec & { address?: string }): EngineMessage {
  return {
    id: m.id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "t",
    subject: m.id,
    from: { name: m.name, address: m.address ?? "shared@ex.example" },
    to: [],
    date: m.date,
    folder: "INBOX",
    snippet: "s",
    unread: m.unread,
  } as unknown as EngineMessage;
}

/** A row with a single unread face a minute after the tied pair. */
function rowWith(face: EngineMessage): Parameters<typeof groupPeople>[0] {
  return {
    key: "k",
    section: "new",
    members: [face],
    placing: [face],
    face,
    openTarget: face,
    unreadCount: 1,
  } as unknown as Parameters<typeof groupPeople>[0];
}

describe("groupPeople with letters arrived together", () => {
  test("a tie on arrival keeps the larger id, matching the list sort", () => {
    const a = letter({ id: "a", name: "Old", date: "2026-10-04T12:00:00Z", unread: false });
    const z = letter({ id: "z", name: "New", date: "2026-10-04T12:00:00Z", unread: false });
    const f = letter({
      id: "f",
      name: "Third",
      address: "third@ex.example",
      date: "2026-10-04T12:01:00Z",
      unread: true,
    });
    const ids = groupPeople(rowWith(f), () => [a, z, f]).map((p) => p.letter.id);
    expect(ids).toEqual(["f", "z"]);
  });

  test("one second apart keeps the newer letter, whatever the conversation order", () => {
    const a = letter({ id: "a", name: "Old", date: "2026-10-04T12:00:01Z", unread: false });
    const z = letter({ id: "z", name: "New", date: "2026-10-04T12:00:00Z", unread: false });
    const f = letter({
      id: "f",
      name: "Third",
      address: "third@ex.example",
      date: "2026-10-04T12:01:00Z",
      unread: true,
    });
    const ids = groupPeople(rowWith(f), () => [z, a, f]).map((p) => p.letter.id);
    expect(ids).toEqual(["f", "a"]);
  });
});
