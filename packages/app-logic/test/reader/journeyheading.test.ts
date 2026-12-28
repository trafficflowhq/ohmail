import type { EngineMessage } from "@ohmail/wire";
import type { EntityReader } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { conversationShown } from "../../src/reader/open-conversation.js";

/**
 * A thread whose stored title draws no words (a zero-width space only) must not name the conversation:
 * the panel falls back to the opened letter's own subject. A thread with a real stored title keeps it.
 */

function letter(id: string, subject: string, date: string): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "t",
    messageIdHeader: `<${id}@x.example>`,
    subject,
    from: { name: null, address: "x@example.invalid" },
    to: [],
    cc: [],
    date,
    folder: "INBOX",
    snippet: "",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    updatedAt: date,
  } as EngineMessage;
}

const ROWS = [
  letter("m0", "\u200b", "2026-12-01T12:00:00.000Z"),
  letter("m1", "Train to Vienna", "2026-12-02T12:00:00.000Z"),
];

function readerOf(threadSubjectText: string): EntityReader {
  const byId = new Map(ROWS.map((row) => [row.id, row]));
  return {
    version: () => 1,
    list: (kind: string) => (kind === "message" ? ROWS : []),
    get: (kind: string, id: string) =>
      kind === "message" ? byId.get(id) : kind === "thread" ? { subject: threadSubjectText } : undefined,
  } as unknown as EntityReader;
}

describe("the conversation's title skips a thread name of no words", () => {
  it("a zero-width thread title falls back to the opened letter's subject", () => {
    const reader = readerOf("\u200b");
    const shown = conversationShown(reader, reader, "m1", () => false);
    expect(shown.messages).toHaveLength(2);
    expect(shown.subject).toBe("Train to Vienna");
  });

  it("a stored thread title still names the conversation", () => {
    const reader = readerOf("Travel");
    const shown = conversationShown(reader, reader, "m1", () => false);
    expect(shown.messages).toHaveLength(2);
    expect(shown.subject).toBe("Travel");
  });
});
