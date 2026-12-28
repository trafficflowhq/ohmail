import { describe, expect, it, vi } from "vitest";
import {
  MemoryMirrorStore,
  OhmailEngine,
  mirrorCoverage,
  type EngineAdapter,
  type EngineMessage,
  type StoreTimeline,
  type SyncChange,
} from "../src/index.js";

/** ONE ANSWER OF THE STORE MUST READ THE MAILBOX'S LIST ONCE — not once to judge and once to answer. */

const NOW = new Date("2026-09-27T09:00:00.000Z");
const ROW: EngineMessage = {
  id: "00000000-0000-4000-8000-000000000009", accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
  subject: "Subject nine", from: { name: null, address: "sender@example.test" }, to: [], cc: [],
  date: "2026-09-20T09:00:00.000Z", folder: "INBOX", snippet: "", unread: false, hasAttachments: false,
  attachmentCount: 0,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
  triage: null, labels: [], remoteContent: "none", updatedAt: NOW.toISOString(),
};
const SECOND: EngineMessage = { ...ROW, id: "00000000-0000-4000-8000-000000000008", date: "2026-09-02T09:00:00.000Z", subject: "Subject eight" };

const create = (m: EngineMessage, seq: number): SyncChange =>
  ({ type: "message", op: "create", id: m.id, seq, updatedAt: NOW.toISOString(), entity: m });

const timelineOf = (count: number, first: { date: string | null; id: string }): StoreTimeline => ({
  total: count, months: [{ month: "2026-09", count, first }], undated: 0,
});

function engineFor(store: MemoryMirrorStore, timeline: StoreTimeline): OhmailEngine {
  const adapter = {
    listMessages: async () => ({ items: [], nextCursor: null }),
    timeline: async () => timeline,
  } as unknown as EngineAdapter;
  return new OhmailEngine({ adapter, store, now: () => NOW });
}

describe("the mailbox is counted once when checking for older mail", () => {
  it("a ready answer reads the list once — the whole month", async () => {
    const store = new MemoryMirrorStore();
    await store.applyChanges([create(ROW, 1)]);
    const timeline = timelineOf(1, { date: ROW.date, id: ROW.id });
    const engine = engineFor(store, timeline);
    const spy = vi.spyOn(store, "list");
    const direct = mirrorCoverage(timeline, [ROW]);
    expect(direct.whole).toBe(true);
    expect(await engine.readStoreCoverage()).toEqual({ state: "whole" });
    expect(engine.storeCoverage()).toEqual({ state: "whole" });
    expect(spy.mock.calls.filter((call) => call[0] === "message")).toHaveLength(1);
    spy.mockRestore();
  });

  it("a ready answer reads the list once — the short month", async () => {
    const store = new MemoryMirrorStore();
    await store.applyChanges([create(ROW, 1)]);
    const timeline = timelineOf(2, { date: ROW.date, id: ROW.id });
    const engine = engineFor(store, timeline);
    const spy = vi.spyOn(store, "list");
    const direct = mirrorCoverage(timeline, [ROW]);
    expect(direct.whole).toBe(false);
    expect(await engine.readStoreCoverage()).toEqual({ state: "partial", below: direct.below });
    expect(engine.storeCoverage()).toEqual({ state: "partial", below: direct.below });
    expect(spy.mock.calls.filter((call) => call[0] === "message")).toHaveLength(1);
    spy.mockRestore();
  });

  it("the stamp moving re-counts the months, and the answer becomes whole", async () => {
    const store = new MemoryMirrorStore();
    await store.applyChanges([create(ROW, 1)]);
    const timeline = timelineOf(2, { date: ROW.date, id: ROW.id });
    const engine = engineFor(store, timeline);
    const direct = mirrorCoverage(timeline, [ROW]);
    expect(await engine.readStoreCoverage()).toEqual({ state: "partial", below: direct.below });
    await store.applyChanges([create(SECOND, 2)]);
    expect(engine.storeCoverage()).toEqual({ state: "whole" });
  });
});