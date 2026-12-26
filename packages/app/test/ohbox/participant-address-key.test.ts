/** One sender written two ways stays one person, and leads a reply addressed to that spelling. */
import { groupPeople, groupVoices } from "@ohmail/app-logic/ohbox/people";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test } from "vitest";
import { rowPeople } from "../../src/ohbox/row-words.js";

/** One inbound letter with only the fields the row functions read. */
function letter(id: string, name: string, address: string, date: string, unread: boolean): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "t",
    subject: id,
    from: { name, address },
    to: [],
    date,
    folder: "INBOX",
    unread,
  } as unknown as EngineMessage;
}

/** A row holding the members; the newest letter is its face. */
function rowFor(members: EngineMessage[], unreadCount: number): Parameters<typeof groupPeople>[0] {
  const face = members[0]!;
  return {
    key: "k",
    section: "new",
    members,
    placing: members,
    face,
    openTarget: face,
    unreadCount,
  } as unknown as Parameters<typeof groupPeople>[0];
}

describe("one sender spelled two ways", () => {
  test("a padded variant of the same address counts once in voices and people", () => {
    const padded = letter("a", "Pat", "  P@example.test ", "2026-10-04T12:02:00Z", true);
    const plain = letter("b", "Pat", "p@example.test", "2026-10-04T12:01:00Z", true);
    const kim = letter("c", "Kim", "k@example.test", "2026-10-04T12:00:00Z", true);
    const members = [padded, plain, kim];
    const waiting = rowFor(members, 3);
    expect(groupVoices(waiting).map((m) => m.id)).toEqual(["a", "c"]);
    expect(groupPeople(waiting, () => members).map((p) => p.letter.id)).toEqual(["a", "c"]);
    plain.unread = false;
    kim.unread = false;
    const later = rowFor(members, 1);
    expect(groupVoices(later).map((m) => m.id)).toEqual(["a"]);
    expect(groupPeople(later, () => members).map((p) => p.letter.id)).toEqual(["a", "c"]);
  });

  test("a reply addressed to the plain spelling leads with that person", () => {
    const kim = letter("k", "Kim", "kim@example.test", "2026-10-04T12:00:00Z", false);
    const padded = letter("p", "Pat", "  P@example.test ", "2026-10-04T12:01:00Z", false);
    const plain = letter("q", "Pat", "p@example.test", "2026-10-04T12:01:00Z", false);
    const people = [
      { letter: kim, you: false },
      { letter: padded, you: false },
    ];
    const fixture = [
      [],
      people,
      { face: { to: [{ address: plain.from.address }] } },
      { name: (m: EngineMessage) => m.from.name, address: () => undefined },
      { label: "To Pat" },
      "You",
      "en",
    ] as unknown as Parameters<typeof rowPeople>;
    expect(rowPeople(...fixture).people.map((p) => p.name)).toEqual(["Pat", "Kim"]);
    people[1]!.you = true;
    expect(rowPeople(...fixture).people.map((p) => p.name)).toEqual(["Kim", "Pat"]);
  });
});
