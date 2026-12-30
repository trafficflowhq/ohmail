import type { EngineMessage } from "@ohmail/wire";
import { expect, it } from "vitest";
import { runBulkAction } from "../../src/press/selection-verbs.js";
import type { VerbContext } from "../../src/press/verb-context.js";

/** A pile press over a set outside the Ohbox says the letters it filed, not the rows the person picked. */
const AT = "2026-12-30T09:00:00.000Z";

const row = (id: string, folder: EngineMessage["folder"], threadId: string): EngineMessage => ({
  id,
  accountId: "account",
  mailboxId: "mailbox",
  threadId,
  messageIdHeader: null,
  subject: `Letter ${id}`,
  from: { name: null, address: `${id}@post.example` },
  to: [],
  cc: [],
  date: AT,
  sortAt: AT,
  folder,
  snippet: "",
  unread: true,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false,
    category: null,
    no_ai: false,
    no_forward: false,
    no_kb: false,
    priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: AT,
});

/** A seat over those rows in a search list: the letters a press filed, and the counts its sentence said. */
function seat(rows: readonly EngineMessage[]) {
  const filed: string[] = [];
  const counts: number[] = [];
  const cx = {
    engine: { verbRead: () => ({ get: () => undefined }) },
    surfaceById: new Map(rows.map((r) => [r.id, r])),
    offOhbox: true,
    nowAt: () => new Date(AT),
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === "ohbox.toastBulkLater" && typeof values?.count === "number") counts.push(values.count);
      return key;
    },
    press: {
      mutateSetAndReport: (
        mutations: readonly { messageId?: string }[],
        say: (applied: number) => string,
      ) => {
        for (const m of mutations) if (m.messageId !== undefined) filed.push(m.messageId);
        void say(mutations.length);
        return Promise.resolve(mutations.length);
      },
    },
  } as unknown as VerbContext;
  return { cx, filed, counts };
}

it("says the letter it filed when the pick also held the person's own reply", () => {
  // The reply stays in place on purpose; the sentence counts the one letter that moved.
  const letter = row("letter", "INBOX", "thread-one");
  const reply = row("reply", "Sent" as EngineMessage["folder"], "thread-one");
  const { cx, filed, counts } = seat([letter, reply]);
  expect(runBulkAction(cx, "later", [letter.id, reply.id])).toBe(true);
  expect(filed).toEqual(["letter"]);
  expect(counts).toEqual([1]);
});

it("says the one letter when the pick is the letter alone", () => {
  const letter = row("letter", "INBOX", "thread-one");
  const { cx, counts } = seat([letter]);
  expect(runBulkAction(cx, "later", [letter.id])).toBe(true);
  expect(counts).toEqual([1]);
});
