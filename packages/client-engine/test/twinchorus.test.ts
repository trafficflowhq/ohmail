import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { placedThreadMembers, threadParticipants, threadParticipantsIndex } from "../src/selectors.js";
import type { EntityReader } from "../src/store.js";

/** Sent copies and twins must not give the participant selectors a voice of their own. */

/** A hand-built reader over a flat entity list — a WHOLE {@link EntityReader}, every member. */
function readerOf(byType: Record<string, unknown[]>): EntityReader {
  return {
    list: <T,>(type: string) => (byType[type] ?? []) as T[],
    get: <T,>(type: string, id: string) =>
      (byType[type] ?? []).find((e) => (e as { id?: string }).id === id) as T | undefined,
    entries: <T,>(type: string) => (byType[type] ?? []).map((entity, i) => ({
      id: (entity as { id?: string }).id ?? String(i), entity: entity as T, seq: i,
    })),
    version: () => 1,
    stampOf: () => 1,
    stampExcept: () => 1,
  };
}

function mkMsg(p: Partial<EngineMessage> & { id: string }): EngineMessage {
  return {
    accountId: "a", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: p.id, from: { name: p.id, address: `${p.id}@ex.example` }, to: [], cc: [],
    date: "2026-08-02T09:00:00.000Z", folder: "INBOX", snippet: "s", unread: false,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: "2026-08-02T09:00:00.000Z",
    ...p,
  };
}

const ADA = { name: "Ada", address: "ada@example.org" };
const BEN = { name: "Ben", address: "ben@example.org" };

function row(id: string, folder: EngineMessage["folder"], from: typeof ADA, authors?: [typeof ADA, typeof BEN]) {
  return mkMsg({
    id, threadId: "T", messageIdHeader: "same", date: "2026-12-01T12:00:00Z", folder, from,
    ...(authors ? { authors } : {}),
  });
}

describe("participant selectors count the same letters as the reading panel", () => {
  it("two Sent copies of one joint letter are one message, not a conversation", () => {
    const r = readerOf({ message: [row("1", "Sent", ADA, [ADA, BEN]), row("2", "Sent", ADA, [ADA, BEN])] });
    expect(threadParticipants(r, "T")).toEqual([]);
    expect(threadParticipantsIndex(r).get("T")).toBeUndefined();
  });

  it("a collapsed twin leaves the survivor order, oldest first, newest voice first", () => {
    const r = readerOf({
      message: [
        row("1", "Sent", ADA),
        row("2", "INBOX", BEN),
        row("3", "Sent", ADA),
      ],
    });
    expect(threadParticipants(r, "T")).toEqual([BEN, ADA]);
    expect(threadParticipantsIndex(r).get("T")).toEqual([BEN, ADA]);
    expect(placedThreadMembers(r).get("T")?.map((m) => m.id)).toEqual(["1", "2"]);
  });

  it("two received letters keep the same answer in both selectors", () => {
    const r = readerOf({ message: [row("1", "INBOX", ADA), row("2", "INBOX", BEN)] });
    expect(threadParticipants(r, "T")).toEqual([BEN, ADA]);
    expect(threadParticipantsIndex(r).get("T")).toEqual([BEN, ADA]);
  });
});