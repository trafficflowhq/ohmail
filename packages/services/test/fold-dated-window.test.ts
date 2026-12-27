import { describe, expect, it, vi } from "vitest";
import type { MessageDTO } from "@ohmail/wire";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Db } from "../src/context.js";
import { FOLD_MEMBERS_MAX, heldOutByResurfacedFolds } from "../src/resurfaced-fold.js";

// The bounded fold read must order undated members last: a plain descending date puts nulls first.

const holder = vi.hoisted(() => ({
  members: [] as MessageDTO[],
  orderBy: [] as unknown[],
  limitArg: null as unknown,
  selects: 0,
}));

vi.mock("../src/dto/materialize.js", () => ({
  materializeMessagesInOrder: async (_db: unknown, _accountId: string, ids: readonly string[]) => {
    const wanted = new Set(ids);
    return holder.members.filter((m) => wanted.has(m.id));
  },
}));

const NOON = "2026-12-01T12:00:00.000Z";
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

/** The fake database: records the orderBy fragments, the limit and every select; resets counters. */
function fakeDb(): Db {
  holder.members = [];
  holder.orderBy = [];
  holder.limitArg = null;
  holder.selects = 0;
  return {
    select: () => {
      holder.selects += 1;
      return {
        from: () => ({
          where: () => ({
            orderBy: (...frags: unknown[]) => {
              holder.orderBy.push(...frags);
              return {
                limit: (n: unknown) => {
                  holder.limitArg = n;
                  return Promise.resolve(holder.members.map((m) => ({ id: m.id })));
                },
              };
            },
          }),
        }),
      };
    },
  } as unknown as Db;
}
const rendered = (fragment: unknown): string => new PgDialect().sqlToQuery(fragment as never).sql.replace(/"/g, "");

describe("the bounded fold read orders undated members last", () => {
  it("orders date descending with nulls last, then id descending, at the fold bound", async () => {
    const db = fakeDb();
    holder.members = [letter({ id: "letter-one", threadId: "thread-a" })];
    const result = await heldOutByResurfacedFolds(db, "acct-one", [holder.members[0]!]);
    expect(rendered(holder.orderBy[0])).toBe("messages.date desc nulls last");
    expect(rendered(holder.orderBy[1])).toBe("messages.id desc");
    expect(holder.limitArg).toBe(FOLD_MEMBERS_MAX);
    expect(holder.selects).toBe(1); // unpinned member: no folder read
    expect(result.size).toBe(0);
  });
  it("reads nothing at all for a page whose letters carry no thread", async () => {
    const result = await heldOutByResurfacedFolds(fakeDb(), "acct-one", [letter({ id: "no-thread" })]);
    expect(holder.selects).toBe(0);
    expect(result.size).toBe(0);
  });
});