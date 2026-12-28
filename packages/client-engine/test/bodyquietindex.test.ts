import type { EngineMessage, MessageBodyWire, MutationOutcome } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { SearchIndex } from "../src/search.js";
import { OhmailEngine } from "../src/engine.js";
import { MemoryMirrorStore } from "../src/store.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import type { SyncChange, SyncResponse } from "../src/types.js";

/** The index follows the message rows: a body publish must rebuild nothing. */

const NOW = new Date("2026-09-13T12:00:00.000Z");

function letter(over: Partial<EngineMessage> & { id: string; subject: string }): EngineMessage {
  return {
    accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    from: { name: "Cedar Studio", address: "desk@cedar.example" },
    to: [], cc: [], date: NOW.toISOString(), folder: "ohmail/News", snippet: "",
    unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: {
      sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
    },
    triage: null, labels: [], remoteContent: "none", updatedAt: NOW.toISOString(),
    ...over,
  };
}

function adapterOf(): EngineAdapter {
  return {
    sync: async (): Promise<SyncResponse> => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0", hasMore: false, serverTime: NOW.toISOString(),
    }),
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async (): Promise<MessageBodyWire | null> => null,
  };
}

const first = letter({ id: "m-1", subject: "Workshop invoice" });
const second = letter({
  id: "m-2", subject: "Workshop notes",
  from: { name: "Birch Loft", address: "hello@birch.example" },
});

async function worldOn(): Promise<{ engine: OhmailEngine; store: MemoryMirrorStore }> {
  const store = new MemoryMirrorStore();
  await store.load();
  const rows: SyncChange[] = [first, second].map((m, i) => ({
    type: "message", op: "create", id: m.id, seq: i + 1, updatedAt: m.updatedAt, entity: m,
  }));
  await store.applyChanges(rows);
  const engine = new OhmailEngine({ adapter: adapterOf(), store, now: () => NOW });
  return { engine, store };
}

describe("the search index follows the message stamp", () => {
  it("a body-only write rebuilds nothing, refreshes nothing and moves no revision", async () => {
    const { engine, store } = await worldOn();
    await engine.warmSearchIndex();
    const build = vi.spyOn(SearchIndex, "buildSliced");
    const refresh = vi.spyOn(SearchIndex.prototype, "refresh");
    try {
      const answers = () => ({
        hits: engine.search("workshop"),
        sender: engine.messagesWith(first.from.address),
        revision: engine.searchIndexRevision(),
      });
      const before = answers();
      await store.putLocal("message_body", first.id, { messageId: first.id, state: "ready", text: "Receipt" });
      await engine.warmSearchIndex();
      expect(build, "a body publish rebuilt the whole index").not.toHaveBeenCalled();
      expect(refresh, "a body publish refreshed the index").not.toHaveBeenCalled();
      expect(answers()).toEqual(before);
    } finally {
      build.mockRestore();
      refresh.mockRestore();
    }
  });

  it("a message write refreshes once and the new subject answers", async () => {
    const { engine, store } = await worldOn();
    await engine.warmSearchIndex();
    const refresh = vi.spyOn(SearchIndex.prototype, "refresh");
    try {
      await store.putLocal("message", first.id, { ...first, subject: "Kingfisher" });
      const hits = engine.search("kingfisher");
      expect(hits.items.map((h) => h.message.id)).toEqual([first.id]);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      refresh.mockRestore();
    }
  });
});