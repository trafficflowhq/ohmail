import { describe, expect, it, vi } from "vitest";
import type { Folder, MessageDTO, MessageStateDTO } from "@ohmail/wire";
import { mailboxes, messages } from "@trafficflow/db";
import { heldOutByFolds } from "@trafficflow/core/conversation-fold";
import type { Db } from "../src/context.js";
import { FOLD_MEMBERS_MAX, foldMemberOf, heldOutByResurfacedFolds } from "../src/resurfaced-fold.js";

/**
 * A NEW-FOR-YOU PAGE MUST NOT PAY FOR FOLDER READS IT DOES NOT NEED. The fold holds out only the
 * conversations carrying a resurfaced or bubbled-up pin; a page whose members carry no pin holds out
 * nothing, so the read of the account's recorded Sent folders is skipped and the page costs one
 * select. The materializer is the only mocked piece; the select chain is counted here.
 */

const holder = vi.hoisted(() => ({ members: [] as MessageDTO[] }));

vi.mock("../src/dto/materialize.js", () => ({
  materializeMessagesInOrder: async (_db: unknown, _accountId: string, ids: readonly string[]) => {
    const wanted = new Set(ids);
    return holder.members.filter((m) => wanted.has(m.id));
  },
}));

const RECORD_SENT: string = "Envoyés";
const NOON = "2026-12-01T12:00:00.000Z";
const HOUR_BEFORE = "2026-12-01T11:00:00.000Z";
const HOUR_AFTER = "2026-12-01T13:00:00.000Z";

const MAILBOX_FOLDERS: readonly { id: string; sentFolder: string | null }[] = [
  { id: "box-one", sentFolder: null },
  { id: "box-two", sentFolder: RECORD_SENT },
];

const FLAGS = {
  sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
};

function letter(over: Partial<MessageDTO> & { id: string }): MessageDTO {
  return {
    accountId: "acct-one",
    mailboxId: "box-one",
    threadId: null,
    messageIdHeader: null,
    subject: "plans",
    from: { name: null, address: "correspondent@example.com" },
    to: [],
    cc: [],
    date: NOON,
    arrivedAt: NOON,
    folder: "INBOX",
    snippet: "",
    unread: true,
    lastReadAt: null,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: FLAGS,
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: NOON,
    ...over,
  };
}

function pin(state: "resurfaced" | "bubbled_up", messageId: string): MessageStateDTO {
  return { messageId, state, bubbleUpAt: null, setAt: NOON, updatedAt: NOON };
}

/** The fake database: one fluent select per statement, each one counted. */
function fakeDb(selects: string[]): Db {
  return {
    select: () => {
      selects.push("select");
      return {
        from: (table: unknown) => ({
          where: () => {
            if (table === messages) {
              return { orderBy: () => ({ limit: async () => holder.members.map((m) => ({ id: m.id })) }) };
            }
            if (table === mailboxes) return Promise.resolve(MAILBOX_FOLDERS);
            throw new Error("a table the fold does not read");
          },
        }),
      };
    },
  } as unknown as Db;
}

/** What the fold itself answers over the same members and the fixture folders. */
function foldAnswer(members: readonly MessageDTO[]): Set<string> {
  const sent = new Map(MAILBOX_FOLDERS.map((r) => [r.id, r.sentFolder]));
  return heldOutByFolds(members.map((m) => foldMemberOf(m, sent.get(m.mailboxId) ?? null)));
}

const isPinned = (m: MessageDTO): boolean => m.triage?.state === "resurfaced" || m.triage?.state === "bubbled_up";

describe("the mailbox-list read on a new-for-you page", () => {
  it("a page of many letters with no pin reads the members once and the folders never", async () => {
    holder.members = Array.from({ length: FOLD_MEMBERS_MAX }, (_, i) =>
      letter({ id: `letter-${i}`, threadId: "thread-one" }));
    const selects: string[] = [];
    const result = await heldOutByResurfacedFolds(fakeDb(selects), "acct-one", [holder.members[0]!]);
    expect([...result]).toEqual([]);
    expect(selects).toHaveLength(1);
  });

  it("a page with no threads reads nothing at all", async () => {
    holder.members = [];
    const selects: string[] = [];
    const result = await heldOutByResurfacedFolds(fakeDb(selects), "acct-one", []);
    expect([...result]).toEqual([]);
    expect(selects).toHaveLength(0);
  });

  it("a pin past the page still costs both reads", async () => {
    holder.members = Array.from({ length: FOLD_MEMBERS_MAX }, (_, i) => {
      const id = `letter-${i}`;
      const last = i === FOLD_MEMBERS_MAX - 1;
      return letter({ id, threadId: last ? "thread-two" : "thread-one", triage: last ? pin("resurfaced", id) : null });
    });
    const selects: string[] = [];
    const result = await heldOutByResurfacedFolds(fakeDb(selects), "acct-one", [holder.members[0]!]);
    expect(selects).toHaveLength(2);
    expect([...result].sort()).toEqual([...foldAnswer(holder.members)].sort());
    expect([...result]).toEqual([`letter-${FOLD_MEMBERS_MAX - 1}`]);
  });

  it("a resurfaced pin alone holds its conversation out", async () => {
    holder.members = [
      letter({ id: "older", threadId: "thread-one", date: HOUR_BEFORE, arrivedAt: HOUR_BEFORE }),
      letter({ id: "pinned", threadId: "thread-one", triage: pin("resurfaced", "pinned") }),
    ];
    const selects: string[] = [];
    const result = await heldOutByResurfacedFolds(fakeDb(selects), "acct-one", holder.members);
    expect([...result].sort()).toEqual(["older", "pinned"]);
    expect(selects).toHaveLength(2);
  });

  it("a bubbled-up pin with a later letter holds the conversation out", async () => {
    holder.members = [
      letter({ id: "pinned", threadId: "thread-two", mailboxId: "box-two", triage: pin("bubbled_up", "pinned") }),
      letter({
        id: "reply", threadId: "thread-two", mailboxId: "box-two",
        date: HOUR_AFTER, arrivedAt: HOUR_AFTER, unread: false,
      }),
    ];
    const selects: string[] = [];
    const result = await heldOutByResurfacedFolds(fakeDb(selects), "acct-one", holder.members);
    expect([...result].sort()).toEqual(["pinned", "reply"]);
    expect(selects).toHaveLength(2);
  });

  it("drawn worlds from seed 127 agree with the fold and spend only the reads they owe", async () => {
    let s = 127;
    const next = (n: number): number => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return Math.floor((s / 4294967296) * n);
    };
    const wrong: string[] = [];
    const wrongWork: string[] = [];
    for (let step = 0; step < 24; step++) {
      const members: MessageDTO[] = [];
      for (let i = 0; i < 12; i++) {
        const id = `drawn-${step}-${i}`;
        const state = next(3);
        const at = next(2) === 0 ? HOUR_BEFORE : HOUR_AFTER;
        members.push(letter({
          id,
          threadId: next(2) === 0 ? "thread-one" : "thread-two",
          mailboxId: next(2) === 0 ? "box-one" : "box-two",
          triage: state === 1 ? pin("resurfaced", id) : state === 2 ? pin("bubbled_up", id) : null,
          date: at,
          arrivedAt: at,
          unread: next(2) === 1,
          folder: next(2) === 0 ? "INBOX" : (RECORD_SENT as Folder),
        }));
      }
      holder.members = members;
      const selects: string[] = [];
      const got = await heldOutByResurfacedFolds(fakeDb(selects), "acct-one", members);
      const want = foldAnswer(members);
      if ([...got].sort().join("|") !== [...want].sort().join("|")) {
        wrong.push(
          `seed 127 step ${step}: held out ${JSON.stringify([...got].sort())}, the fold says ${JSON.stringify([...want].sort())}`,
        );
      }
      const owed = members.some(isPinned) ? 2 : 1;
      if (selects.length !== owed) {
        wrongWork.push(`seed 127 step ${step}: spent ${selects.length} reads, owed ${owed}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(wrongWork).toEqual([]);
  });
});