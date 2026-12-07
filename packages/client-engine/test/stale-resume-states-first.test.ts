import type { EngineMessage, MessageStateDTO, MutationOutcome, SyncSnapshotPage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  encodeSeqCursor,
  LAST_DRAIN_AT_META,
  MemoryMirrorStore,
  OhmailEngine,
  STALE_RESUME_MS,
  ohboxView,
  type EngineAdapter,
  type SyncChange,
  type SyncResponse,
} from "../src/index.js";

/**
 * A LETTER RESURFACED WHILE A SURFACE WAS AWAY IS UNDER RESURFACED BEFORE THE BACKLOG REPLAYS.
 *
 * A stale resume lands the newest page first and replays the backlog oldest-first. The pin on an
 * OLDER letter — resurfaced on another device while this one was closed — is not on the newest
 * page; it sat in the backlog, so a phone or a tab coming back showed no Resurfaced row while the
 * device beside it did, until the replay ended. The drain now asks for the states alone from its
 * cursor (`types: ["message_state"]`) right after the newest page, rows only.
 *
 * Watched RED: without `drainStatesFirst` in `drain()`, the Ohbox read at the first backlog page
 * holds no Resurfaced row.
 */

const t0 = Date.UTC(2026, 11, 3, 8, 14);
const iso = (ms: number): string => new Date(ms).toISOString();

function msg(id: string, at: number): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, subject: `Subject ${id}`,
    from: { name: null, address: "sender@example.test" }, to: [], cc: [], date: iso(at), folder: "INBOX",
    snippet: "snippet", unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: iso(at),
  };
}

const empty = (cursor: string): SyncResponse => ({
  changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor, hasMore: false, serverTime: iso(t0),
});

describe("a stale resume lands the triage states before the backlog", () => {
  it("shows a letter resurfaced meanwhile under Resurfaced when the first backlog page is served", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyResponse({
      changes: { creates: [{ type: "message", op: "create", id: "older", seq: 90, updatedAt: iso(t0), entity: msg("older", t0) }], updates: [], moves: [], deletes: [] },
      cursor: encodeSeqCursor(100), hasMore: false, serverTime: iso(t0),
    });
    await store.setMeta(LAST_DRAIN_AT_META, iso(t0));
    const later = t0 + 4 * 24 * 3600_000;
    expect(later - t0).toBeGreaterThan(STALE_RESUME_MS);

    const back: MessageStateDTO = {
      messageId: "older", state: "resurfaced", bubbleUpAt: null, setAt: iso(t0 + 3600_000), updatedAt: iso(t0 + 3600_000),
    };
    const stateChange: SyncChange = { type: "message_state", op: "update", id: "state-older", seq: 500, updatedAt: back.updatedAt, entity: back };
    const asks: string[] = [];
    const peeks: boolean[] = [];
    let engine: OhmailEngine | null = null;
    const atBacklog: string[][] = [];

    const adapter = {
      sync: async (p: { since: string; types?: string[]; peek?: boolean }): Promise<SyncResponse> => {
        const types = p.types?.join(",") ?? "";
        asks.push(`sync:${types}:${p.since}`);
        if (types === "message_state") peeks.push(p.peek === true);
        if (types === "rule") return empty(p.since);
        if (types === "message_state") {
          return { changes: { creates: [], updates: [stateChange], moves: [], deletes: [] }, cursor: encodeSeqCursor(500), hasMore: false, serverTime: iso(later) };
        }
        atBacklog.push(ohboxView(engine!.read()).resurfaced.map((m) => m.id));
        return {
          changes: { creates: [{ type: "message", op: "create", id: "newer", seq: 900, updatedAt: iso(later), entity: msg("newer", later) }], updates: [stateChange], moves: [], deletes: [] },
          cursor: encodeSeqCursor(900), hasMore: false, serverTime: iso(later),
        };
      },
      snapshot: async (): Promise<SyncSnapshotPage> => {
        asks.push("snapshot");
        return {
          asOfSeq: 900,
          changes: [{ type: "message", op: "create", id: "newer", seq: 900, updatedAt: iso(later), entity: msg("newer", later) }],
          nextCursor: null, window: { days: 90, minRows: 5000 },
        };
      },
      mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
      fetchBody: async () => null,
    } as unknown as EngineAdapter;

    engine = new OhmailEngine({ adapter, store, now: () => new Date(later), storePolicy: { mode: "full" } });
    await engine.syncOnce();

    expect(atBacklog[0], "the resurfaced letter waited for the oldest-first replay").toEqual(["older"]);
    expect(asks, "the states were never asked for from the resume's cursor").toContain(`sync:message_state:${encodeSeqCursor(100)}`);
    // A side read: the door is told so, and never takes it for this device having caught up.
    expect(peeks, "the states ask did not say it was a peek").toEqual([true]);
    // The replay still runs from the old cursor and converges.
    expect(atBacklog).toHaveLength(1);
    expect(store.getCursor()).toBe(encodeSeqCursor(900));
    expect(ohboxView(engine.read()).resurfaced.map((m) => m.id)).toEqual(["older"]);
  });

  /**
   * A STATE WHOSE LETTER THIS MIRROR DOES NOT HOLD LIVE IS LEFT TO THE REPLAY. The letter was deleted
   * here (a tombstone at 100) and comes back in the backlog (102) with its state (103). Applied ahead
   * of the replay, that state met the tombstoned letter and was turned into a tombstone at 103, and
   * the replay's own copy at 103 was then rejected as already applied: the state was lost. Watched
   * RED with the live-letter filter in `drainStatesFirst` removed.
   */
  it("never turns a state into a tombstone the replay's restored letter then cannot undo", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyResponse({
      changes: {
        creates: [], updates: [], moves: [],
        deletes: [{ type: "message", op: "delete", id: "gone", seq: 100, updatedAt: iso(t0) }],
      },
      cursor: encodeSeqCursor(100), hasMore: false, serverTime: iso(t0),
    });
    await store.setMeta(LAST_DRAIN_AT_META, iso(t0));
    const later = t0 + 4 * 24 * 3600_000;
    const back: MessageStateDTO = {
      messageId: "gone", state: "resurfaced", bubbleUpAt: null, setAt: iso(t0 + 3600_000), updatedAt: iso(t0 + 3600_000),
    };
    const stateChange: SyncChange = { type: "message_state", op: "update", id: "state-gone", seq: 103, updatedAt: back.updatedAt, entity: back };
    const adapter = {
      sync: async (p: { since: string; types?: string[] }): Promise<SyncResponse> => {
        const types = p.types?.join(",") ?? "";
        if (types === "rule") return empty(p.since);
        if (types === "message_state") {
          return { changes: { creates: [], updates: [stateChange], moves: [], deletes: [] }, cursor: encodeSeqCursor(103), hasMore: false, serverTime: iso(later) };
        }
        return {
          changes: {
            creates: [{ type: "message", op: "create", id: "gone", seq: 102, updatedAt: iso(later), entity: msg("gone", t0) }],
            updates: [stateChange], moves: [], deletes: [],
          },
          cursor: encodeSeqCursor(103), hasMore: false, serverTime: iso(later),
        };
      },
      snapshot: async (): Promise<SyncSnapshotPage> => ({ asOfSeq: 103, changes: [], nextCursor: null, window: { days: 90, minRows: 5000 } }),
      mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
      fetchBody: async () => null,
    } as unknown as EngineAdapter;
    const engine = new OhmailEngine({ adapter, store, now: () => new Date(later), storePolicy: { mode: "full" } });
    await engine.syncOnce();

    expect(store.getCursor()).toBe(encodeSeqCursor(103));
    expect(store.isTombstoned("message_state", "state-gone"), "the state was lost as a tombstone").toBe(false);
    expect(store.get<MessageStateDTO>("message_state", "state-gone")?.state).toBe("resurfaced");
  });

  it("asks nothing extra on a resume that is not stale", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyResponse({ ...empty(encodeSeqCursor(100)) });
    await store.setMeta(LAST_DRAIN_AT_META, iso(t0));
    const asks: string[] = [];
    const adapter = {
      sync: async (p: { since: string; types?: string[] }): Promise<SyncResponse> => {
        asks.push(`sync:${p.types?.join(",") ?? ""}`);
        return empty(p.since);
      },
      snapshot: async (): Promise<SyncSnapshotPage> => ({ asOfSeq: 100, changes: [], nextCursor: null, window: { days: 90, minRows: 5000 } }),
      mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
      fetchBody: async () => null,
    } as unknown as EngineAdapter;
    const engine = new OhmailEngine({ adapter, store, now: () => new Date(t0 + 60_000), storePolicy: { mode: "full" } });
    await engine.syncOnce();
    expect(asks).not.toContain("sync:message_state");
  });
});
