import type { EngineMessage, MutationOutcome } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type SyncChange, type SyncResponse } from "../src/index.js";

/**
 * A BURST OF CHANGES REPAINTS IN STEPS, NOT ONCE PER CHANGE.
 *
 * Every notify makes the window re-derive over the whole mirror. Two hundred Screener decisions
 * are two hundred changes through the one outbox, each painted and then settled, and on a large
 * mailbox each of those repaints is a long task: the app stuttered for a minute. While more than
 * a few changes are in flight the notifies are gathered, and the last one is always told.
 */

const NOW = new Date("2026-09-11T12:00:00.000Z");
let seq = 0;

function msg(id: string, i: number): EngineMessage {
  const date = new Date(NOW.getTime() - i * 60_000).toISOString();
  return {
    id,
    accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `Subject ${id}`, from: { name: null, address: "sender@example.test" },
    to: [], cc: [], date, folder: "INBOX", snippet: `snippet ${id}`, unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date,
  };
}

async function engineOf(n: number, waitForMutation = () => new Promise<void>((resolve) => setTimeout(resolve, 3))) {
  const messages = Array.from({ length: n }, (_, i) => msg(`m${i}`, i));
  let served = false;
  const adapter = {
    sync: async (): Promise<SyncResponse> => {
      const creates: SyncChange[] = served ? [] : messages.map((m, i) => ({
        type: "message", op: "create", id: `m${i}`, seq: ++seq, updatedAt: m.updatedAt, entity: m,
      }));
      served = true;
      return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: `c${seq}`, hasMore: false, serverTime: NOW.toISOString() };
    },
    mutate: async (): Promise<MutationOutcome> => {
      await waitForMutation();
      return { changes: [], seq: null };
    },
  } as never;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore(), now: () => NOW });
  await engine.start();
  await engine.syncOnce();
  return engine;
}

describe("a burst of changes repaints in steps", () => {
  it("gathers the notifies of sixty changes in flight, and tells the last state", async () => {
    const engine = await engineOf(60);
    let notifies = 0;
    let told = -1;
    engine.subscribe(() => {
      notifies += 1;
      told = engine.read().version();
    });
    await Promise.all(Array.from({ length: 60 }, (_, i) =>
      engine.mutate({ kind: "mark_seen", messageIds: [`m${i}`], unread: false })));
    expect(notifies).toBeLessThan(20);
    // The mirror as it stands after the last answer is what the window was last told.
    expect(told).toBe(engine.read().version());
  });

  it("cancels a gathered repaint when the engine is disposed", async () => {
    let releaseMutation = () => {};
    const blocked = new Promise<void>((resolve) => { releaseMutation = resolve; });
    const engine = await engineOf(6, () => blocked);
    let notifies = 0;
    engine.subscribe(() => { notifies += 1; });

    vi.useFakeTimers();
    const mutations = Promise.all(Array.from({ length: 6 }, (_, i) =>
      engine.mutate({ kind: "mark_seen", messageIds: [`m${i}`], unread: false })));
    try {
      await vi.advanceTimersByTimeAsync(0);
      const beforeDispose = notifies;
      const timersBeforeDispose = vi.getTimerCount();
      engine.dispose();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(notifies).toBe(beforeDispose);
      expect(vi.getTimerCount()).toBe(timersBeforeDispose - 1);
    } finally {
      releaseMutation();
      await mutations;
      vi.useRealTimers();
    }
  });

  it("still tells one change at once", async () => {
    const engine = await engineOf(3);
    let notifies = 0;
    engine.subscribe(() => { notifies += 1; });
    const done = engine.mutate({ kind: "mark_seen", messageIds: ["m0"], unread: false });
    expect(notifies).toBe(1);
    await done;
  });
});
