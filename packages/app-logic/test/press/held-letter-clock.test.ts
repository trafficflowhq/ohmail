import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { senderScreening } from "../../src/press/sender-screening.js";

/**
 * THE SHEET AND THE QUEUE AGREE ON WHAT IS NEWEST. With two waiting letters the sender and
 * domain sheets used to order by the date STRING, so a letter without a header date or with a
 * different UTC offset could read older than the queue's own clock picked. Same sender, same
 * mailbox, both at the gate; only the dates differ.
 */

let seq = 0;

function waitingLetter(id: string, date: string | null): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: `Subject ${id}`,
    from: { name: null, address: "waiting@example.test" },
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

describe("the newest waiting letter leads on the sender and domain sheets", () => {
  it("a letter recorded by the store leads one whose header date is older", async () => {
    const store = await mirror([
      waitingLetter("old", "2026-05-01T12:00:00.000Z"),
      waitingLetter("new", null),
    ]);
    const s = senderScreening(store, "old")!;
    expect(s.messages.map((m) => m.id)).toEqual(["new", "old"]);
    expect(s.representativeId).toBe("new");
    expect(s.scopes.domain.representativeId).toBe("new");
  });

  it("reads a different UTC offset as an instant, not as a string", async () => {
    // old reads "13:00" but is 11:00 UTC; new is 12:00 UTC and is the newer letter.
    const store = await mirror([
      waitingLetter("old", "2026-05-01T13:00:00+02:00"),
      waitingLetter("new", "2026-05-01T12:00:00.000Z"),
    ]);
    const s = senderScreening(store, "old")!;
    expect(s.messages.map((m) => m.id)).toEqual(["new", "old"]);
    expect(s.representativeId).toBe("new");
    expect(s.scopes.domain.representativeId).toBe("new");
  });

  it("keeps the input order when the two times tie", async () => {
    const store = await mirror([
      waitingLetter("old", "2026-05-01T12:00:00.000Z"),
      waitingLetter("new", "2026-05-01T12:00:00.000Z"),
    ]);
    const s = senderScreening(store, "old")!;
    expect(s.messages.map((m) => m.id)).toEqual(["old", "new"]);
    expect(s.representativeId).toBe("old");
    expect(s.scopes.domain.representativeId).toBe("old");
  });
});
