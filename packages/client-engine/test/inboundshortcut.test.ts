import type { EngineMessage, Folder } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { threadOf, weAnswered } from "../src/selectors.js";
import type { EntityReader } from "../src/store.js";

/**
 * An incoming-only conversation must not be sorted at all when the reply check asks
 * whether we answered: no own outbound member means the answer is false whatever the
 * order is, so the dates stay unread. A thread WITH an outbound reply still answers.
 */

const now = new Date(Date.UTC(2026, 7, 1, 9));

const msg = (id: string, over: Partial<EngineMessage> = {}): EngineMessage => ({
  id,
  accountId: "acc",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: `<${id}@x.invalid>`,
  subject: id,
  from: { name: null, address: `${id}@x.invalid` },
  to: [],
  cc: [],
  date: now.toISOString(),
  folder: "INBOX" as Folder,
  snippet: id,
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: now.toISOString(),
  ...over,
});

/** The row again, but its `date` counts every read instead of being plain data. */
function countingDate(m: EngineMessage, reads: number[]): EngineMessage {
  const at = m.date;
  return { ...m, get date() { reads.push(1); return at; } };
}

/** A minimal mirror over a message list, with the invalidation key the selectors read. */
function readerOf(messages: EngineMessage[]): EntityReader {
  return {
    get: <T,>(type: string, id: string) =>
      (type === "message" ? messages.find((m) => m.id === id) : undefined) as T | undefined,
    list: <T,>(type: string) => (type === "message" ? [...messages] : []) as T[],
    entries: <T,>(type: string) => (type === "message"
      ? messages.map((m) => ({ id: m.id, entity: m, seq: 0 }))
      : []) as Array<{ id: string; entity: T; seq: number }>,
    version: () => 1,
  };
}

describe("weAnswered on an incoming-only thread", () => {
  it("touches no date when no member is our own outbound, and threadOf still orders", () => {
    const reads: number[] = [];
    const b = countingDate(msg("b", { threadId: "t", date: "2026-08-01T10:00:00.000Z" }), reads);
    const a = countingDate(msg("a", { threadId: "t", date: "2026-08-01T09:00:00.000Z" }), reads);
    const r = readerOf([b, a]);
    expect(weAnswered(r, a)).toBe(false);
    expect(reads).toHaveLength(0);
    expect(threadOf(r, a.id).map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("answers true when a Sent reply in the thread names the sender", () => {
    const a = msg("a", { threadId: "t", date: "2026-08-01T09:00:00.000Z" });
    const sent = msg("r", {
      threadId: "t",
      date: "2026-08-01T11:00:00.000Z",
      folder: "Sent" as Folder,
      to: [{ name: null, address: a.from.address }],
    });
    const r = readerOf([a, sent]);
    expect(weAnswered(r, a)).toBe(true);
  });
});