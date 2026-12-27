import type { EngineMessage } from "@ohmail/wire";
import type { EntityReader } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { conversationReadSet } from "../../src/reading/conversation-on-screen.js";

/**
 * THE MARK READ SET FOLLOWS THE READER SQUARES' OWNERSHIP RULE: a Sent copy the account wrote is
 * "mine", never a member of the read set even while its stored copy carries the unread flag. Only
 * the unread letters others wrote are marked read with the conversation.
 */
function letter(id: string, folder: string, unread: boolean): EngineMessage {
  return {
    id,
    threadId: "t",
    mailboxId: "mb",
    messageIdHeader: `<${id}@example.invalid>`,
    date: "2026-12-01T09:00:00.000Z",
    folder,
    unread,
    triage: null,
  } as unknown as EngineMessage;
}

function readerFor(rows: EngineMessage[]): EntityReader {
  return {
    list: <T>(type: string): T[] => (type === "message" ? (rows as T[]) : []),
    get: <T>(type: string, id: string): T | undefined =>
      type === "message" ? (rows.find((m) => m.id === id) as T | undefined) : undefined,
  } as unknown as EntityReader;
}

describe("the read set keeps the unread Sent copy out", () => {
  it("marks only the unread letter others wrote, never the account's own Sent copy", () => {
    const reader = readerFor([
      letter("m0", "INBOX", false),
      letter("m1", "Sent", true),
      letter("m2", "INBOX", true),
    ]);
    expect(conversationReadSet(reader, reader, "m0")).toEqual(["m2"]);
  });

  it("is empty when only the Sent copy is unread", () => {
    const reader = readerFor([letter("m0", "INBOX", false), letter("m1", "Sent", true)]);
    expect(conversationReadSet(reader, reader, "m0")).toEqual([]);
  });

  it("still opens on the letter itself when it stands alone", () => {
    const reader = readerFor([letter("m2", "INBOX", true)]);
    expect(conversationReadSet(reader, reader, "m2")).toEqual(["m2"]);
  });
});
