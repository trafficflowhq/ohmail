/** Two senders sharing an address and one arrival instant: the row's voices and people keep the newest name. */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { groupPeople, groupVoices } from "../../src/ohbox/people.js";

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

/** A row holding the whole group, opening on its first member. */
function rowWith(members: EngineMessage[], unreadCount: number): Parameters<typeof groupPeople>[0] {
  return {
    key: "k",
    section: "new",
    members,
    placing: members,
    face: members[0],
    openTarget: members[0],
    unreadCount,
  } as unknown as Parameters<typeof groupPeople>[0];
}

/** The shared-address pair (Old and New) plus a newer face from another sender. */
function makeRow(unreadPair: boolean, unreadCount: number) {
  const a = letter({ id: "a", name: "Old", date: "2026-10-04T12:00:00Z", unread: unreadPair });
  const z = letter({ id: "z", name: "New", date: "2026-10-04T12:00:00Z", unread: unreadPair });
  const f = letter({
    id: "f",
    name: "Third",
    address: "third@ex.example",
    date: "2026-10-04T12:01:00Z",
    unread: true,
  });
  return { members: [f, a, z], row: rowWith([f, a, z], unreadCount) };
}

describe("letters arrived together in a grouped row", () => {
  test("the unread pair keeps the larger id, in voices and people alike", () => {
    const { members, row } = makeRow(true, 3);
    expect(groupVoices(row).map((m) => m.id)).toEqual(["f", "z"]);
    expect(groupPeople(row, () => members).map((p) => p.letter.id)).toEqual(["f", "z"]);
  });

  test("with only the face unread the people still keep the larger id, input order intact", () => {
    const { members, row } = makeRow(false, 1);
    expect(groupPeople(row, () => members).map((p) => p.letter.id)).toEqual(["f", "z"]);
    expect(members.map((m) => m.id)).toEqual(["f", "a", "z"]);
  });
});
