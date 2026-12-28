/** Two undated letters from one sender: the larger id keeps the newer name in voices and people alike. */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { groupPeople, groupVoices } from "../../src/ohbox/people.js";

interface Spec {
  id: string;
  name: string;
  date: string | null;
  unread: boolean;
}

/** One inbound letter; the undated pair shares an address, the dated one has its own. */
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

/** The undated same-address pair (Old and New) plus a newer face from another sender. */
function makePair(a: EngineMessage, z: EngineMessage, unreadCount: number) {
  const f = letter({
    id: "f",
    name: "Third",
    address: "third@ex.example",
    date: "2026-10-04T12:01:00Z",
    unread: true,
  });
  return { members: [f, a, z], row: rowWith([f, a, z], unreadCount) };
}

describe("undated letters in a grouped row", () => {
  test("all unread: the undated pair keeps the larger id in voices and people alike", () => {
    const a = letter({ id: "a", name: "Old", date: null, unread: true });
    const z = letter({ id: "z", name: "New", date: null, unread: true });
    const { members, row } = makePair(a, z, 3);
    expect(groupVoices(row).map((m) => m.id)).toEqual(["f", "z"]);
    const people = groupPeople(row, () => [a, z, members[0]!]);
    expect(people.map((p) => p.letter.id)).toEqual(["f", "z"]);
    expect(people[1]!.letter.from.name).toBe("New");
    expect(members.map((m) => m.id)).toEqual(["f", "a", "z"]);
  });

  test("with only the dated face unread, the undated pair still leads with the larger id", () => {
    const a = letter({ id: "a", name: "Old", date: null, unread: false });
    const z = letter({ id: "z", name: "New", date: null, unread: false });
    const { row } = makePair(a, z, 1);
    const people = groupPeople(row, () => [a, z, row.members[0]!]);
    expect(people.map((p) => p.letter.id)).toEqual(["f", "z"]);
  });

  test("a dated older letter still sorts by its date, before the undated one", () => {
    const a = letter({ id: "a", name: "Old", date: "2026-10-04T12:00:00Z", unread: false });
    const z = letter({ id: "z", name: "New", date: null, unread: false });
    const { row } = makePair(a, z, 1);
    expect(groupPeople(row, () => [a, z, row.members[0]!]).map((p) => p.letter.id)).toEqual(["f", "a"]);
  });
});
