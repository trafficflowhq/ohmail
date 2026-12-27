/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useEffect, useReducer } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryMirrorStore, mutationEffects, OhmailEngine, type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { INTENT_ASK_MS } from "@ohmail/app-logic/press/intent-windows";
import { journalled, tabWorlds } from "../../../test/support/screener-tabs.js";
import { COMMIT_MS, useScreenerState, type ScreenerText } from "@ohmail/app-logic/screener/screener-state";
import { createSyncGate, registerSyncGate } from "@ohmail/app-logic/session/sync-scheduler";
import { phoneHost, type PhoneSupplies } from "../web/src/host";

const accountId = "acct-1";
const phoneScope = `p${"a".repeat(32)}`;
const translate = (name: string) => name;
const words: ScreenerText = {
  screener: translate, screening: translate, ohbox: translate, session: translate,
  piles: { ohbox: "ohbox", reads: "reads", receipts: "receipts", screened: "screened", spam: "spam" },
  places: {}, locale: "en", zone: () => "UTC",
};
const now = new Date().toISOString();
const held: EngineMessage = {
  id: "held", accountId, mailboxId: "mailbox", threadId: null, messageIdHeader: null,
  subject: "A letter", from: { name: "Lina", address: "lina@example.test" }, to: [], cc: [],
  date: now, folder: "ohmail/Screener", snippet: "Hello", unread: true,
  hasAttachments: false, attachmentCount: 0, triage: null, labels: [], remoteContent: "none", updatedAt: now,
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
};

let store: MemoryMirrorStore;
let seq: number;
const decisions: EngineMutation[] = [];
beforeEach(async () => {
  vi.useFakeTimers();
  pages = tabWorlds();
  pages.install();
  decisions.length = 0;
  seq = 0;
  store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([{ type: "message", id: held.id, op: "create", seq: ++seq, updatedAt: now, entity: held }]);
});

afterEach(() => {
  cleanup();
  pages.uninstall();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

/** The app's one page, and the next after it. */
let pages = tabWorlds();

function open(scope = phoneScope, account?: string) {
  const page = pages.tab("the app");
  const engine = new OhmailEngine({
    store,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: store.getCursor(), hasMore: false, serverTime: now,
      }),
      mutate: async (m) => {
        if (m.kind === "screener_decide") decisions.push(m);
        const changes: SyncChange[] = mutationEffects(store, m, {
          now: () => new Date(), uuid: () => crypto.randomUUID(),
        }).map((e) => ({
          type: e.type, op: e.move ? "move" : "update", id: e.id, seq: ++seq,
          updatedAt: now, entity: e.entity, ...(e.move ? { move: e.move } : {}),
        }));
        await store.applyChanges(changes);
        return { changes, seq };
      },
      withdrawSend: async () => ({ outcome: "unsupported" as const }),
      fetchBody: async () => ({ text: "", html: null, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null }),
    },
  });
  const session = scope === phoneScope ? phoneHost(engine, {
    setting: "managed", scope, accountId, build: { version: null, commit: null },
  }, { frame: {}, signals: {} } as PhoneSupplies).session : { scope, mirrorAccount: account };
  const { result, unmount } = pages.as(page, () => renderHook(() => {
    const [version, bump] = useReducer((v: number) => v + 1, 0);
    useEffect(() => engine.subscribe(bump), []);
    return useScreenerState(
      engine, session.scope, version, () => {}, words,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      session.mirrorAccount ?? undefined,
    );
  }));
  act(() => { vi.advanceTimersByTime(0); });
  const spam = () => act(() => {
    result.current.decide(result.current.waiting[0]!, "spam", { read: false, scope: "sender" });
  });
  return { engine, result, spam, quit() { pages.kill(page); unmount(); vi.clearAllTimers(); } };
}

const wait = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each(["Spam", "Apply All", "restart"])("the phone sends %s once under its synced account", async (action) => {
  const first = open();
  expect(first.result.current.waiting[0]?.derived).toBe(true);
  if (action === "Apply All") {
    act(() => first.result.current.applyAll(() => "sender", new Map([[held.from.address, {
      scope: "sender", dest: "screened", ids: [held.id], unsubscribeIds: [],
    }]])));
  } else first.spam();
  if (action === "restart") {
    expect(decisions).toHaveLength(0);
    expect(journalled(phoneScope)).toContain(held.id);
  } else {
    await wait(COMMIT_MS + 2000);
    expect(decisions).toHaveLength(1);
  }
  first.quit();
  const again = open();
  await wait(INTENT_ASK_MS + 10);
  expect(decisions).toHaveLength(1);
  expect(decisions[0]).toMatchObject({ dest: action === "Apply All" ? "screened" : "spam", confirmedIds: [held.id] });
  expect(again.result.current.waitingCount).toBe(0);
  expect(journalled(phoneScope)).toBeNull();
  again.quit();
  const last = open();
  await wait(INTENT_ASK_MS + 10);
  expect(last.result.current.waitingCount).toBe(0);
  expect(decisions).toHaveLength(1);
});

it.each(["desktop", "paired"])("replays with only the %s storage scope before the account arrives", async (scope) => {
  const first = open(scope, accountId);
  first.spam();
  first.quit();
  const again = open(scope);
  await wait(INTENT_ASK_MS + 10);
  expect(decisions).toHaveLength(1);
  expect(again.result.current.waitingCount).toBe(0);
});

it.each(["different account", "unconfirmed", "empty replay"])("reports a skipped decision once for %s", async (reason) => {
  const scope = "mailbox";
  const first = open(scope, reason === "unconfirmed" ? accountId : "other");
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  first.spam();
  if (reason === "unconfirmed") registerSyncGate(first.engine, createSyncGate(accountId));
  if (reason === "empty replay") first.quit();
  const live = reason === "empty replay" ? open(scope) : first;
  await wait(COMMIT_MS + 100);
  expect(decisions).toHaveLength(0);
  expect(live.result.current.refused(held.id)).toBe(true);
  expect(live.result.current.waitingCount).toBe(1);
  expect(journalled(scope)).toBeNull();
  expect(warned.mock.calls.filter(([line]) => line === "ohmail: screener decision not applied")).toHaveLength(1);
});
