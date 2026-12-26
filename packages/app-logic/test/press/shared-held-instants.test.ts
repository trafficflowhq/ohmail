import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { heldSortMs } from "@trafficflow/core/consent-placement";
import { senderScreening } from "../../src/press/sender-screening.js";

/**
 * Both sorts of one senderScreening call order the SAME letters (the sender scope's mail is part of
 * the domain scope's). Without a shared cache each comparison asks the queue clock again, so one
 * call asks per comparison instead of once per letter.
 */

vi.mock("@trafficflow/core/consent-placement", async (original) => {
  const core = await original<typeof import("@trafficflow/core/consent-placement")>();
  return { ...core, heldSortMs: vi.fn(core.heldSortMs) };
});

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

describe("the two sorts share each letter's instant", () => {
  it("asks the queue clock once per letter, not once per comparison", async () => {
    const all = letters();
    const store = await mirror(all);
    vi.mocked(heldSortMs).mockClear();
    const s = senderScreening(store, "a", undefined, undefined, undefined, { messages: all })!;
    expect(s.scopes.sender.messages.map((m) => m.id)).toEqual(["b", "d", "a"]);
    expect(s.scopes.domain.messages.map((m) => m.id)).toEqual(["b", "d", "c", "a"]);
    expect(vi.mocked(heldSortMs)).toHaveBeenCalledTimes(4);
  });

  it("keeps the newest tied letter first and the input order inside the tie", async () => {
    const all = letters();
    const store = await mirror(all);
    vi.mocked(heldSortMs).mockClear();
    const s = senderScreening(store, "a", undefined, undefined, undefined, { messages: all })!;
    expect(s.scopes.sender.representativeId).toBe("b");
    expect(s.scopes.domain.representativeId).toBe("b");
  });
});
