import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { senderScreening } from "../../src/press/sender-screening.js";

// Both scopes are filled from ONE ordering pass: a single sort of one merged array.

let seq = 0;

function waitingLetter(id: string, date: string, from = "waiting@example.test"): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: `Subject ${id}`,
    from: { name: null, address: from },
    to: [],
    cc: [],
    date,
    arrivedAt: "2026-05-02T12:00:00.000Z",
    folder: "ohmail/Screener",
    snippet: `snippet ${id}`,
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
    updatedAt: "2026-08-02T09:00:00.000Z",
  };
}

async function mirror(messages: EngineMessage[]): Promise<MemoryMirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(
    messages.map((m): SyncChange => ({
      type: "message",
      op: "create",
      id: m.id,
      seq: ++seq,
      updatedAt: m.updatedAt,
      entity: m,
    })),
  );
  return store;
}

const letters = () => [
  waitingLetter("a", "2026-05-01T12:00:00.000Z"),
  waitingLetter("b", "2026-05-03T12:00:00.000Z"),
  waitingLetter("c", "2026-05-02T12:00:00.000Z", "peer@example.test"),
  waitingLetter("d", "2026-05-03T12:00:00.000Z"),
];

describe("one ordering pass fills both scopes", () => {
  it("sorts once for the sender and domain scope alike", async () => {
    const all = letters();
    const store = await mirror(all);
    const sort = vi.spyOn(Array.prototype, "sort");
    let matches: number;
    try {
      senderScreening(store, "a", undefined, undefined, undefined, { messages: all });
      const rows = sort.mock.contexts.filter(Array.isArray);
      matches = rows.filter((r) => r.length === 3 || r.length === 4).length;
    } finally {
      sort.mockRestore();
    }
    expect(matches).toBe(1);
    const s = senderScreening(store, "a", undefined, undefined, undefined, { messages: all })!;
    expect(s.scopes.sender.messages.map((m) => m.id)).toEqual(["b", "d", "a"]);
    expect(s.scopes.domain.messages.map((m) => m.id)).toEqual(["b", "d", "c", "a"]);
    expect(s.scopes.sender.representativeId).toBe("b");
    expect(s.scopes.domain.representativeId).toBe("b");
    expect(all.map((m) => m.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps own-address exclusion inside the shared pass", async () => {
    const all = letters();
    const store = await mirror(all);
    const s = senderScreening(store, "a", undefined, undefined, undefined, {
      messages: all,
      ownAddresses: ["peer@example.test"],
    })!;
    expect(s.scopes.sender.messages.map((m) => m.id)).toEqual(["b", "d", "a"]);
    expect(s.scopes.domain.messages.map((m) => m.id)).toEqual(["b", "d", "a"]);
  });
});
