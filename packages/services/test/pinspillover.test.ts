import { describe, expect, it, vi } from "vitest";
import type { MessageDTO, MessageStateDTO } from "@ohmail/wire";
import { mailboxes, messages } from "@trafficflow/db";
import type { Db } from "../src/context.js";
import { FOLD_MEMBERS_MAX, heldOutByResurfacedFolds } from "../src/resurfaced-fold.js";

/**
 * A capped fold read must not lose the page's own letters: an older unread letter on the page
 * belongs to the pinned conversation and is held out too, while an unpinned thread is untouched.
 */

const holder = vi.hoisted(() => ({ members: [] as MessageDTO[] }));

vi.mock("../src/dto/materialize.js", () => ({
  materializeMessagesInOrder: async (_db: unknown, _accountId: string, ids: readonly string[]) => {
    const wanted = new Set(ids);
    return holder.members.filter((m) => wanted.has(m.id));
  },
}));

const NOON = "2026-12-01T12:00:00.000Z";
const HOUR_BEFORE = "2026-12-01T11:00:00.000Z";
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

function pin(messageId: string): MessageStateDTO {
  return { messageId, state: "resurfaced", bubbleUpAt: null, setAt: NOON, updatedAt: NOON };
}

/** One pinned conversation past the read's limit: many members, the first carrying the pin. */
function cappedPinnedThread(): void {
  holder.members = Array.from({ length: FOLD_MEMBERS_MAX }, (_, i) =>
    letter({ id: `member-${i}`, threadId: "thread-a", triage: i === 0 ? pin("member-0") : null }));
}

/** The fake database: the messages select returns the member ids, the mailboxes read is empty. */
function fakeDb(): Db {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          if (table === messages) {
            return { orderBy: () => ({ limit: async () => holder.members.map((m) => ({ id: m.id })) }) };
          }
          if (table === mailboxes) return Promise.resolve([]);
          throw new Error("a table the fold does not read");
        },
      }),
    }),
  } as unknown as Db;
}

describe("a capped fold read keeps the page's own letters of the pinned conversation", () => {
  it("holds out an older unread letter on the page when the select hit the limit", async () => {
    cappedPinnedThread();
    const page = [letter({ id: "older", threadId: "thread-a", date: HOUR_BEFORE, arrivedAt: HOUR_BEFORE })];
    const result = await heldOutByResurfacedFolds(fakeDb(), "acct-one", page);
    expect(result.has("older")).toBe(true);
    expect(result.size).toBe(FOLD_MEMBERS_MAX + 1);
  });

  it("holds out nothing extra when the page's letters are already among the read members", async () => {
    cappedPinnedThread();
    const page = [
      holder.members[1]!,
      letter({ id: "older-b", threadId: "thread-b", date: HOUR_BEFORE, arrivedAt: HOUR_BEFORE }),
    ];
    const result = await heldOutByResurfacedFolds(fakeDb(), "acct-one", page);
    expect(result.has("older-b")).toBe(false);
    expect([...result].sort()).toEqual(holder.members.map((m) => m.id).sort());
  });
});