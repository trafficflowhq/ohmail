import type { EngineMessage, MutationOutcome } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  MemoryMirrorStore,
  OhmailEngine,
  type EngineAdapter,
  type SyncResponse,
} from "@ohmail/client-engine";
import { CONVERSATION_ROW_MOVE, conversationRowReads } from "../../src/reader/conversation-row.js";

/**
 * A SEARCH ROW STANDS FOR ITS CONVERSATION AS THE OHBOX'S ROW DOES, AND ITS VERBS FOLLOW THAT ROW'S RULE: Move and
 * Delete from its menu act on the row's own letter (the Ohbox row's `actOn(row, action, "letter")`), and reading it
 * reads the conversation's unread letters others wrote (the Ohbox row's Done), never the account's own Sent copies.
 */
const NOW = new Date(Date.UTC(2026, 11, 21, 9));

function letter(id: string, o: Partial<EngineMessage>): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: "thread-a",
    messageIdHeader: `<${id}@x.example>`,
    subject: "R&R: Mails und Fernquell",
    from: { name: null, address: "nora@fernquell.example" },
    to: [],
    cc: [],
    date: NOW.toISOString(),
    folder: "INBOX",
    snippet: "",
    unread: false,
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
    updatedAt: NOW.toISOString(),
    ...o,
  } as EngineMessage;
}

async function mirrorOf(rows: EngineMessage[]): Promise<OhmailEngine> {
  const store = new MemoryMirrorStore();
  await store.load();
  const creates = rows.map((entity, i) => ({
    type: "message",
    op: "create",
    id: entity.id,
    entity,
    seq: i + 1,
    updatedAt: NOW.toISOString(),
  }));
  const adapter = {
    sync: async (): Promise<SyncResponse> => ({
      changes: { creates, updates: [], moves: [], deletes: [] } as unknown as SyncResponse["changes"],
      cursor: String(rows.length),
      hasMore: false,
      serverTime: NOW.toISOString(),
    }),
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    fetchBody: async () => null,
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store, now: () => NOW });
  await engine.start();
  return engine;
}

describe("a conversation row's verbs follow the Ohbox row's rule", () => {
  it("Move and Delete act on the row's own letter", () => {
    expect(CONVERSATION_ROW_MOVE).toBe("letter");
  });

  it("reading the row reads the conversation's unread letters others wrote", async () => {
    const engine = await mirrorOf([
      letter("a-1", { unread: true }),
      letter("a-2", { unread: false }),
      letter("a-3", {
        unread: true,
        folder: "Sent",
        from: { name: null, address: "mila@lichtgrat.example" },
      }),
      letter("a-4", { unread: true }),
      letter("b-1", { unread: true, threadId: "thread-b" }),
    ]);
    const row = engine.read().get<EngineMessage>("message", "a-2")!;
    expect(conversationRowReads(engine.read(), row).sort()).toEqual(["a-1", "a-4"]);
    const alone = engine.read().get<EngineMessage>("message", "b-1")!;
    expect(conversationRowReads(engine.read(), alone)).toEqual(["b-1"]);
  });

  it("a letter held in the Screener that a header threaded into a placed conversation reads only itself", async () => {
    const engine = await mirrorOf([
      letter("a-1", { unread: true }),
      letter("a-2", { unread: true }),
      letter("held", {
        unread: true,
        folder: "ohmail/Screener",
        from: { name: null, address: "stranger@elsewhere.example" },
      }),
    ]);
    const held = engine.read().get<EngineMessage>("message", "held")!;
    expect(conversationRowReads(engine.read(), held)).toEqual(["held"]);
    const placed = engine.read().get<EngineMessage>("message", "a-1")!;
    expect(conversationRowReads(engine.read(), placed)).not.toContain("held");
  });
});
