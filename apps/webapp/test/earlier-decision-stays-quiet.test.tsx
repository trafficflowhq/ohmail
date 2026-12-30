/** @vitest-environment jsdom */
/**
 * WHAT STAYED OF A DECISION IS SAID ONLY WHILE IT IS THE LATEST PRESS. The decision goes out when its Undo window
 * closes; a count of it then would cover the sentence of the decision, or the Undo, that was pressed since. The rule
 * that kept a part of it is named all the same.
 */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MemoryMirrorStore,
  OhmailEngine,
  consentPartition,
  mutationEffects,
  presentationReader,
  type MirrorStore,
  type SyncChange,
} from "@ohmail/client-engine";
import type { ScreenerText } from "@ohmail/app-logic/screener";
import { COMMIT_MS, useScreenerState } from "@ohmail/app-logic/screener/screener-state";
import { tabWorlds } from "../../../test/support/screener-tabs.js";
import { settleFirstPaint } from "./_first-paint.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2026-10-10T09:00:00.000Z");
let seq = 0;

const waiting = (id: string): EngineMessage => ({
  id,
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  subject: `Subject ${id}`,
  from: { name: null, address: `${id}@letters.example` },
  to: [],
  cc: [],
  date: "2026-10-10T08:00:00.000Z",
  folder: "ohmail/Screener",
  snippet: "",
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
  updatedAt: "2026-10-10T08:00:00.000Z",
  senderCheck: null,
});

function engineOver(store: MirrorStore, sent: string[]): OhmailEngine {
  return new OhmailEngine({
    store,
    now: () => new Date(),
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: store.getCursor(),
        hasMore: false,
        serverTime: NOW.toISOString(),
      }),
      mutate: async (m) => {
        sent.push(m.kind);
        const changes: SyncChange[] = mutationEffects(store, m, { now: () => NOW, uuid: () => `id-${++seq}` }).map(
          (e) => ({
            type: e.type,
            op: e.move ? "move" : "update",
            id: e.id,
            seq: ++seq,
            updatedAt: NOW.toISOString(),
            entity: e.entity,
            ...(e.move ? { move: e.move } : {}),
          }),
        );
        await store.applyChanges(changes);
        return { changes, seq: changes.at(-1)?.seq ?? null };
      },
      withdrawSend: async () => ({ outcome: "unsupported" as const }),
      fetchBody: async () => ({
        text: "body",
        html: null,
        loadedRemoteContent: false,
        unsubscribe: "no_header",
        unsubscribeUrl: null,
      }),
    },
  });
}

/** Every sentence is its key, so a test reads which one was said. */
const say = Object.assign((key: string) => key, { has: () => true, rich: (key: string) => key });
const words = {
  screener: say,
  screening: say,
  ohbox: say,
  session: say,
  piles: { ohbox: "Ohbox", reads: "News", receipts: "Receipts", screened: "Screened out", spam: "Spam" },
  places: {},
  locale: "en",
  zone: () => "UTC",
} as unknown as ScreenerText;

let tabs = tabWorlds();
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  tabs = tabWorlds();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const counted = { key: "still", count: 1, still: 65, stillPlace: "ohmail/News", ids: [], movable: true };
const byRules = { key: "keptMany", count: 1, kept: 1, ids: [] };

async function screener(stayed: object = counted) {
  const store = new MemoryMirrorStore();
  await store.applyChanges(
    ["ada", "ben", "cleo"].map((id) => {
      const entity = waiting(id);
      return { type: "message", op: "create", id, seq: ++seq, updatedAt: entity.updatedAt, entity } as SyncChange;
    }),
  );
  const sent: string[] = [];
  const engine = engineOver(store, sent);
  const said: string[] = [];
  let takeBack = () => {};
  const world = tabs.tab("tab");
  const view = tabs.as(world, () =>
    renderHook(() =>
      useScreenerState(
        engine,
        null,
        0,
        ((line: string, how?: { undo?: boolean; onAction?: () => void }) => {
          said.push(line);
          if (how?.onAction) takeBack = how.onAction;
        }) as never,
        words,
        undefined,
        presentationReader(engine.read(), consentPartition(engine.read(), { now: NOW })),
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        (() => stayed) as never,
      ),
    ),
  );
  await settleFirstPaint();
  const decide = (id: string, dest: "reads" | "receipts" | "spam") =>
    act(async () => {
      const row = view.result.current.waiting.find((s) => s.from.address.startsWith(id))!;
      view.result.current.decide(row, dest, { read: false, scope: "sender" });
    });
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const late = (line = "verdictStill") => said.filter((one) => one === line).length;
  const undo = () => act(async () => takeBack());
  const wentOut = () => sent.filter((kind) => kind.startsWith("screener")).length;
  return { late, decide, undo, pass, wentOut };
}

it("says once what stayed of the only decision", async () => {
  const { decide, pass, late } = await screener();
  await decide("ada", "reads");
  await pass(COMMIT_MS + 500);
  expect(late()).toBe(1);
});

it("says it of the last of three decisions only", async () => {
  const { decide, pass, late } = await screener();
  await decide("ada", "reads");
  await pass(900);
  await decide("ben", "receipts");
  await pass(900);
  await decide("cleo", "spam");
  await pass(COMMIT_MS - 200);
  expect(late(), "the first two went out, and the third is still the latest press").toBe(0);
  await pass(1_000);
  expect(late()).toBe(1);
});

it("says it no more once a later decision was taken back", async () => {
  const { decide, undo, pass, late, wentOut } = await screener();
  await decide("ada", "reads");
  await pass(900);
  await decide("ben", "receipts");
  await pass(500);
  await undo();
  await pass(COMMIT_MS + 500);
  expect(wentOut()).toBe(1);
  expect(late()).toBe(0);
});

it("still names the rules that kept a part of it", async () => {
  const { decide, undo, pass, late } = await screener(byRules);
  await decide("ada", "reads");
  await pass(900);
  await decide("ben", "receipts");
  await pass(500);
  await undo();
  await pass(COMMIT_MS + 500);
  expect(late("verdictKeptMany")).toBe(1);
});
