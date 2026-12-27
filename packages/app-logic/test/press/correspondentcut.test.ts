import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { senderScreening } from "../../src/press/sender-screening.js";

/**
 * THE CARD ASKS THE RELAY QUESTION ONLY ABOUT LETTERS THAT CAN JOIN A LIST. A letter on another
 * sender and another domain used to have its snippet read for nothing.
 */

let seq = 0;

function letter(id: string, from: string, day: string, snippet: string): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: `Note ${day}`,
    from: { name: null, address: from },
    to: [],
    cc: [],
    date: new Date(Date.UTC(2026, 5, Number(day), 10)).toISOString(),
    arrivedAt: new Date(Date.UTC(2026, 5, 30, 12)).toISOString(),
    folder: "INBOX",
    snippet,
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

describe("opening the card asks the relay question only about letters that can join a list", () => {
  it("leaves the snippet of a letter on another sender and another domain unread", async () => {
    const seed = letter("letter-seed", "correspondent@google.com", "01", "Hello there");
    const peer = letter("letter-peer", "colleague@google.com", "02", "Hello back");
    const relay = letter("relay-letter", "drive-shares-noreply@google.com", "03", "shared file");
    const stranger = letter("letter-stranger", "someone@example.test", "04", "unrelated words");
    const store = await mirror([seed, peer, relay, stranger]);
    let reads = 0;
    const watched: EngineMessage = {
      ...stranger,
      get snippet(): string {
        reads += 1;
        return "unrelated words";
      },
    };
    const s = senderScreening(store, "letter-seed", undefined, undefined, undefined, {
      messages: [seed, peer, relay, watched],
    })!;
    expect(reads).toBe(0);
    expect(s.messages.map((m) => m.id)).toEqual(["letter-seed"]);
    expect(s.scopes.domain.messages.map((m) => m.id).sort()).toEqual(["letter-peer", "letter-seed"]);
  });

  it("keeps only the seed letter for a relay seed and has no wider domain scope", async () => {
    const seed = letter("relay-seed", "drive-shares-noreply@google.com", "01", "shared file");
    const twin = letter("relay-twin", "drive-shares-noreply@google.com", "02", "another file");
    const store = await mirror([seed, twin]);
    const s = senderScreening(store, "relay-seed", undefined, undefined, undefined, {
      messages: [seed, twin],
    })!;
    expect(s.messages.map((m) => m.id)).toEqual(["relay-seed"]);
    expect(s.scopes.domain).toBe(s.scopes.sender);
  });
});
