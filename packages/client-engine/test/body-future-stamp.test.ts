import type { EngineMessage, MessageBodyRecord, MutationOutcome } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type SyncChange, type SyncResponse } from "../src/index.js";

/**
 * A failure stamped AFTER the device clock — an outage during which the clock moved back. The
 * age against `now` is negative, and the hold comparison alone reads that as "younger than the
 * hold", so the body stayed unreachable for as long as the clock was wrong.
 */

const NOW = new Date("2026-08-08T12:00:00.000Z");
let seq = 0;

function msg(over: Partial<EngineMessage> & { id: string }): EngineMessage {
  return {
    accountId: "acct", mailboxId: "mb", threadId: "t1", messageIdHeader: null,
    subject: `Subject ${over.id}`, from: { name: null, address: "sender@example.test" },
    to: [], cc: [], date: "2026-08-08T09:00:00.000Z", folder: "ohmail/News",
    snippet: `snippet of ${over.id}`, unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: NOW.toISOString(),
    ...over,
  };
}

async function seeded(ids: string[]): Promise<MemoryMirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(
    ids.map((id): SyncChange => ({
      type: "message", op: "create", id, seq: ++seq, updatedAt: NOW.toISOString(), entity: msg({ id }),
    })),
  );
  return store;
}

/** A `/sync` that says nothing — every test here drives bodies only. */
const QUIET = {
  sync: async (): Promise<SyncResponse> => ({
    changes: { creates: [], updates: [], moves: [], deletes: [] },
    cursor: "0", hasMore: false, serverTime: NOW.toISOString(),
  }),
  mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
  withdrawSend: async () => ({ outcome: "unsupported" as const }),
};

const failedAt = (at: number): MessageBodyRecord => ({
  messageId: "m1", state: "failed", text: "", html: null, loadedRemoteContent: false,
  error: "HTTP 500", failedAt: at,
});

describe("a failure stamped after the clock — the device clock moved back during an outage", () => {
  it("is not re-asked in the background, and the first open heals it exactly once", async () => {
    const store = await seeded(["m1"]);
    await store.putLocal("message_body", "m1", failedAt(NOW.getTime() + 3_600_000));
    (store as unknown as { putLocal: () => Promise<void> }).putLocal = async () => {
      throw new Error("QuotaExceededError");
    };
    const calls: string[] = [];
    const engine = new OhmailEngine({
      adapter: { ...QUIET, fetchBody: async (id) => { calls.push(id); throw new Error("boom"); } },
      store, now: () => NOW,
    });

    await engine.bodiesAhead(["m1"]);
    expect(calls, "the background pass keeps the session rule whatever the stamp").toEqual([]);

    await engine.hydrateBody("m1");
    expect(calls, "the first open heals a failure stamped in the future").toEqual(["m1"]);
    // The mirror refused to record the new failure, so the future stamp is still the stored one:
    // the latch is what makes the second open stop.
    await engine.hydrateBody("m1");
    expect(calls, "the heal happens once per engine").toEqual(["m1"]);
  });

  it("a record stamped exactly now still waits out the hold", async () => {
    // The 30-second threshold is unchanged: zero age is still within the hold for an open.
    const store = await seeded(["m1"]);
    await store.putLocal("message_body", "m1", failedAt(NOW.getTime()));
    const calls: string[] = [];
    const engine = new OhmailEngine({
      adapter: { ...QUIET, fetchBody: async (id) => { calls.push(id); throw new Error("boom"); } },
      store, now: () => NOW,
    });

    await engine.hydrateBody("m1");
    expect(calls, "the hold is unchanged at zero age").toEqual([]);
  });
});