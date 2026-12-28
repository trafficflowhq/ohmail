import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { threadParticipants, threadParticipantsIndex } from "../src/selectors.js";
import type { EntityReader } from "../src/store.js";

/** The conversation row must list every distinct voice — including joint authors on one letter. */

/** A hand-built reader over a flat entity list — a WHOLE {@link EntityReader}, all four members. */
function readerOf(byType: Record<string, unknown[]>): EntityReader {
  return {
    list: <T,>(type: string) => (byType[type] ?? []) as T[],
    get: <T,>(type: string, id: string) =>
      (byType[type] ?? []).find((e) => (e as { id?: string }).id === id) as T | undefined,
    // `entries` and `version` are not optional members of the interface, and a partial fake is
    // not a reader: `winningStates` caches on the stamp, and these fixtures are frozen.
    entries: <T,>(type: string) => (byType[type] ?? []).map((entity, i) => ({
      id: (entity as { id?: string }).id ?? String(i), entity: entity as T, seq: i,
    })),
    version: () => 1,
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

describe("participants of a conversation with joint authors", () => {
  it("lists each voice of a joint letter once, beside the other members", () => {
    const older = mkMsg({
      id: "1", threadId: "T", folder: "INBOX",
      date: "2026-12-01T12:00:00.000Z", from: ADA,
    });
    const newer = mkMsg({
      id: "2", threadId: "T", folder: "INBOX",
      date: "2026-12-02T12:00:00.000Z", from: ADA, authors: [ADA, BEN],
    });
    const r = readerOf({ message: [older, newer] });

    expect(threadParticipants(r, "T")).toEqual([ADA, BEN]);
    expect(threadParticipantsIndex(r).get("T")).toEqual([ADA, BEN]);
  });

  it("a lone joint letter is still no conversation of people", () => {
    const only = mkMsg({
      id: "1", threadId: "T", folder: "INBOX",
      date: "2026-12-02T12:00:00.000Z", from: ADA, authors: [ADA, BEN],
    });
    const r = readerOf({ message: [only] });

    expect(threadParticipants(r, "T")).toEqual([]);
    expect(threadParticipantsIndex(r).get("T")).toBeUndefined();
  });
});