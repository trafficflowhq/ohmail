import type { EngineMessage } from "@ohmail/wire";
import { type EntityReader } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { conversationRowReads } from "../../src/reader/conversation-row.js";

/**
 * A SEARCH HIT THAT THE MIRROR'S MESSAGE LIST DOES NOT HOLD — an archive letter the page reader still has, while the
 * placed list holds the conversation's other letters. Reading the hit must read the hit too, not only the letters
 * the list happens to carry: the row stands for the whole conversation.
 */
const START = Date.UTC(2026, 11, 21, 9);

function letter(id: string, minutesAfter: number, o: Partial<EngineMessage> = {}): EngineMessage {
  const at = new Date(START + minutesAfter * 60_000).toISOString();
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "one-conversation",
    messageIdHeader: `<${id}@x.example>`,
    subject: "Mails und Fernquell",
    from: { name: null, address: "briefe@fernquell.example" },
    to: [],
    cc: [],
    date: at,
    folder: "INBOX",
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
    updatedAt: at,
    ...o,
  } as EngineMessage;
}

/** The page's view: `local` in the message list, `held` answerable by id alone, every other list empty. */
function readerOver(local: readonly EngineMessage[], known: readonly EngineMessage[]): EntityReader {
  const all = new Map(known.map((m) => [m.id, m]));
  const reader = {
    version: () => 1,
    list: (type: string): EngineMessage[] => (type === "message" ? [...local] : []),
    get: (type: string, id: string): EngineMessage | undefined =>
      type === "message" ? all.get(id) : undefined,
  };
  return reader as unknown as EntityReader;
}

const elder = letter("elder", 0);
const younger = letter("younger", 1);
const archive = letter("archive", 2);
const local = [elder, younger];

describe("reading a search hit the local list does not hold", () => {
  it("reads the conversation's letters plus the hit itself", () => {
    const reader = readerOver(local, [elder, younger, archive]);
    expect(conversationRowReads(reader, archive)).toEqual(["elder", "younger", "archive"]);
  });

  it("names each letter once when the hit is one of them, and drops a hit the reader has read", () => {
    const reader = readerOver(local, [elder, younger, archive]);
    expect(conversationRowReads(reader, elder)).toEqual(["elder", "younger"]);

    const readState = readerOver(local, [elder, younger, { ...archive, unread: false }]);
    expect(conversationRowReads(readState, { ...archive, unread: false })).toEqual(["elder", "younger"]);
  });
});
