/** @vitest-environment jsdom */
import type { EngineMessage, EngineMutation, Folder } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { TextProvider } from "@ohmail/app/text";
import { useScreenerWords } from "../../../packages/app/src/screener/words.js";
import {
  OhmailEngine, MemoryMirrorStore, MutationRejectedError, mutationEffects,
  type MirrorStore, type SyncChange,
} from "@ohmail/client-engine";
import en from "../messages/en.json";
import { screenerIntentsKey } from "@ohmail/app-logic/screener/screener-intents";
import { pressesOf } from "../../../packages/app-logic/src/screener/screener-presses.js";
import { createIntentWindows, intentWindowsChannel } from "@ohmail/app-logic/press/intent-windows";
import { resetDurabilityForTest } from "@ohmail/client-engine/durable";
import { settleFirstPaint } from "./_first-paint.js";
import { tabWorlds, type TabWorld } from "../../../test/support/screener-tabs.js";

/**
 * ONE TAB OWNS AN OPEN UNDO WINDOW, and the measured sequence it is for: tab A presses `n` on a stranger, nothing is on
 * the wire yet; tab B opens inside those seconds, finds the press on disk and sends it; tab A presses Undo and is told
 * "Undone — 1 waiting again." over an act that has already happened. A lock says whose the press is: B waits for A's,
 * and gets it when A is gone, not when a clock says it should be.
 */

(globalThis as unknown as { React: unknown }).React = React;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2026-08-10T12:00:00.000Z");
let seq = 0;
let sent: EngineMutation[] = [];

function msg(id: string, from: string, folder: Folder): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `Subject ${id}`, from: { name: null, address: from }, to: [], cc: [],
    date: "2026-08-10T09:00:00.000Z", folder, snippet: `snippet ${id}`, unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: "2026-08-10T09:00:00.000Z",
  };
}
const HELD = msg("h1", "news@bulk.example", "ohmail/Screener");

async function freshStore(): Promise<MirrorStore> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([{
    type: "message", op: "create", id: HELD.id, seq: ++seq, updatedAt: HELD.updatedAt, entity: HELD,
  }]);
  return store;
}

/** The answer the server owes, held back until let go. */
let hold: Promise<void> | null = null;
/** What the server has had under each key, as its middleware keeps it. */
let had = new Map<string, string>();

function engineOver(store: MirrorStore): OhmailEngine {
  return new OhmailEngine({
    store, now: () => NOW,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: store.getCursor(), hasMore: false, serverTime: NOW.toISOString(),
      }),
      mutate: async (m, opts) => {
        const key = opts?.idempotencyKey ?? "";
        const { unsubscribeIds: _live, ...words } = m as unknown as Record<string, unknown>;
        const before = had.get(key);
        if (before !== undefined && before !== JSON.stringify(words)) {
          throw new MutationRejectedError("this key was used with another request", { status: 409, code: "idempotency_replay" });
        }
        had.set(key, JSON.stringify(words));
        if (before === undefined) sent.push(m);
        await hold;
        const changes: SyncChange[] = mutationEffects(store, m, { now: () => NOW, uuid: () => `id-${++seq}` })
          .map((e) => ({
            type: e.type, op: e.move ? "move" : "update", id: e.id, seq: ++seq,
            updatedAt: NOW.toISOString(), entity: e.entity, ...(e.move ? { move: e.move } : {}),
          }));
        await store.applyChanges(changes);
        return { changes, seq: changes[changes.length - 1]?.seq ?? null };
      },
      withdrawSend: async () => ({ outcome: "unsupported" as const }),
      fetchBody: async () => ({
        text: "b", html: null, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null,
      }),
    },
  });
}

interface StateLike {
  waiting: Array<{ id: string; from: { address: string } }>;
  decide: (sender: unknown, dest: string, opts: { read: boolean; scope: string }) => void;
  markAllSpam: (scopeOf: () => string) => void;
  spamAllCount: number;
  refused: (id: string) => boolean;
  flush: () => void;
}

interface Tab {
  world: TabWorld;
  /** Do something in this tab. */
  run: (fn: () => void) => Promise<void>;
  /** The Screener leaves the page, its session over, and the tab stays. */
  leave: () => Promise<void>;
  /** The tab is gone, without a word: nothing of it runs any more. */
  kill: () => Promise<void>;
  get: () => StateLike;
  said: string[];
  undo: () => Promise<void>;
  settle: () => Promise<void>;
  microtasks: () => Promise<void>;
}

const roots: Root[] = [];
const worlds: TabWorld[] = [];
let tabs = tabWorlds();

/** A TAB: its own mount, its own locks and timers, its own toast log, its own Undo button. */
async function mountTab(engine: OhmailEngine, same?: TabWorld): Promise<Tab> {
  const world = same ?? tabs.tab(`tab ${worlds.length}`);
  worlds.push(world);
  const { useScreenerState } = await import("@ohmail/app-logic/screener/screener-state");
  const said: string[] = [];
  const undos: Array<() => void> = [];
  let latest: StateLike | null = null;
  let force: (() => void) | null = null;
  function Probe(): null {
    const [v, setV] = React.useState(0);
    force = () => setV((x) => x + 1);
    React.useEffect(() => engine.subscribe(() => setV((x) => x + 1)), []);
    latest = useScreenerState(engine, null, v, ((m: string, opts?: { onAction?: () => void }) => {
      said.push(m);
      if (opts?.onAction) undos.push(opts.onAction);
    }) as never, useScreenerWords()) as unknown as StateLike;
    return null;
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    tabs.as(world, () => {
      // Synchronously, so that what mounts asks for this tab's locks.
      flushSync(() => root.render(h(TextProvider, {
        locale: "en", messages: en as never, timeZone: "UTC", children: h(Probe),
      })));
    });
  });
  const run = async (fn: () => void): Promise<void> => { await act(async () => { tabs.as(world, fn); }); };
  return {
    world, run,
    leave: async () => {
      roots.splice(roots.indexOf(root), 1);
      await run(() => flushSync(() => root.unmount()));
    },
    kill: async () => {
      tabs.kill(world);
      roots.splice(roots.indexOf(root), 1);
      await act(async () => root.unmount());
    },
    get: () => latest!,
    said,
    undo: () => run(() => { undos[undos.length - 1]?.(); }),
    /* The locks and the other tabs' storage take a moment, plus a render. */
    settle: async () => {
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      await act(async () => { force?.(); });
      await act(async () => { await Promise.resolve(); });
    },
    /**
     * EVERY MICROTASK AND NOT ONE TICK OF THE CLOCK — the ordering the wait exists for.
     *
     * A `BroadcastChannel` message is delivered as a TASK; a promise that resolves without a timer
     * resolves as a MICROTASK, which is sooner. So a replay armed by an `ask()` that does not wait
     * runs before any tab has answered, and this is the only shape that can see it: advancing the
     * clock in one lump flushes the answer first and hides the difference.
     */
    microtasks: async () => {
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
    },
  };
  await settleFirstPaint();
}

const decides = (): EngineMutation[] => sent.filter((m) => m.kind === "screener_decide");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  seq = 0;
  sent = [];
  hold = null;
  had = new Map();
  resetDurabilityForTest();
  window.localStorage.clear();
  tabs = tabWorlds();
  tabs.install();
});
afterEach(async () => {
  for (const w of worlds.splice(0)) tabs.kill(w);
  for (const r of roots.splice(0)) await act(async () => r.unmount());
  tabs.uninstall();
  vi.useRealTimers();
});

/** What stands on disk, by sender row. */
const onDisk = (): string[] => pressesOf(null).flatMap((p) => p.rows.map((r) => r.intent.id));
const decided = (): string[] => decides().map((m) => (m as { senderId: string }).senderId);

/** A queue of `count` senders, the held one among them. */
async function queueOf(count: number): Promise<MirrorStore> {
  const store = await freshStore();
  for (let n = 2; n <= count; n++) {
    const more = msg(`h${n}`, `sender${n}@else.example`, "ohmail/Screener");
    await store.applyChanges([
      { type: "message", op: "create", id: more.id, seq: ++seq, updatedAt: more.updatedAt, entity: more },
    ]);
  }
  return store;
}
const later = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const screenOut = (tab: Tab, id = "h1"): Promise<void> =>
  tab.run(() => {
    tab.get().decide(tab.get().waiting.find((x) => x.id === id), "screened", { read: false, scope: "sender" });
  });
/** Past every row's own leaving and the one Undo of them all, with its commits. */
const SETTLED = 20_000;

describe("the Screener's undo window belongs to one tab", () => {
  it("a second tab does not commit a window the first tab still holds", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    expect(decides(), "nothing may reach the wire inside the window").toHaveLength(0);
    expect(onDisk()).toEqual(["h1"]);

    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    expect(decides(), "the second tab committed a decision the first tab still held").toHaveLength(0);
    expect(onDisk(), "the second tab consumed the first tab's press").toEqual(["h1"]);
    expect(tabB.get().waiting.map((x) => x.id), "the row was offered in the second tab").toEqual([]);

    await tabA.undo();
    await tabB.settle();
    expect(decides(), "the undo was reported over a decision that had been sent").toHaveLength(0);
    expect(tabA.said.at(-1)).toBe("Undone — 1 waiting again.");
    expect(onDisk(), "the undo left the decision on disk").toEqual([]);
    expect(tabB.get().waiting.map((x) => x.id), "a row taken back never came back in the second tab").toEqual(["h1"]);
  });

  it("a press that ends by itself is sent once, by the tab that made it", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await later(SETTLED);
    await tabB.settle();
    expect(decided()).toEqual(["h1"]);
    expect(onDisk()).toEqual([]);
  });

  it("the row comes back to the second tab once the first tab takes it back", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await tabB.settle();
    expect(tabB.get().waiting).toEqual([]);
    await tabA.undo();
    await tabB.settle();
    expect(tabB.get().waiting.map((x) => x.id), "the second tab would withhold the sender for good").toEqual(["h1"]);
    await tabA.kill();
    await later(SETTLED);
    expect(decides(), "a decision taken back was carried out by the second tab").toHaveLength(0);
  });

  it("a STRANDED intent is still replayed — nobody answers for a tab that is gone", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await tabA.kill();
    const tabB = await mountTab(engineOver(store));
    expect(tabB.get().waiting, "a decided sender stood undecided at the boot").toEqual([]);
    await tabB.settle();
    expect(decided()).toEqual(["h1"]);
  });

  it("the replay waits for the answers rather than racing them", async () => {
    // A frozen tab answers nothing for an hour, and keeps its lock.
    const store = await queueOf(3);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(3_000);
    tabs.freeze(tabA.world);
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(60 * 60_000);
    expect(decides(), "a press was taken from a tab that lives").toHaveLength(0);
    await tabA.undo();
    await act(async () => { tabs.thaw(tabA.world); });
    await later(SETTLED);
    expect(decides()).toHaveLength(0);
  });
});

describe("Mark all spam in a second tab", () => {
  it("skips the sender another tab holds, and moves the number it states", async () => {
    const store = await queueOf(2);
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await tabB.settle();
    expect(tabB.get().waiting.map((x) => x.id), "premise: B withholds the row A holds").toEqual(["h2"]);
    expect(tabB.get().spamAllCount).toBe(1);
    await tabB.run(() => tabB.get().markAllSpam(() => "sender"));
    await later(1000);
    await tabB.run(() => tabB.get().flush());
    await tabB.microtasks();
    expect(decided()).toEqual(["h2"]);
  });
});

describe("a bulk decided in steps under one Undo", () => {
  it("is the first tab's for as long as its Undo stands, counted from its last row", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(8_150);
    vi.setSystemTime(Date.now() + 5_000);
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    expect(decides(), "the second tab sent part of a bulk the first tab can still take back").toHaveLength(0);
    await tabA.undo();
    await tabB.settle();
    await later(SETTLED);
    expect(decides()).toHaveLength(0);
    expect(tabA.get().waiting).toHaveLength(7);
    expect(tabB.get().waiting).toHaveLength(7);
  });
});

describe("a tab that is gone leaves its presses to the next", () => {
  it("an already-open tab takes over without another mirror change", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await tabB.settle();
    expect(decides()).toHaveLength(0);
    await tabA.kill();
    await tabB.settle();
    expect(decided(), "the press of a dead tab was not carried out").toEqual(["h1"]);
    await later(SETTLED);
    expect(decided(), "it was carried out twice").toEqual(["h1"]);
    expect(onDisk()).toEqual([]);
  });

  it("two replacement tabs carry each abandoned decision out once", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(4000);
    expect(onDisk()).toHaveLength(7);
    await tabA.kill();
    let answer = (): void => {};
    hold = new Promise((done) => { answer = done; });
    const tabB = await mountTab(engineOver(store));
    const tabC = await mountTab(engineOver(store));
    await tabB.settle();
    await tabC.settle();
    answer();
    await later(SETTLED);
    expect(decided().sort()).toEqual(["h1", "h2", "h3", "h4", "h5", "h6", "h7"]);
    expect(onDisk()).toEqual([]);
  });

  it("a tab killed while it takes over leaves the press to the third", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(store));
    const tabC = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await tabB.settle();
    // B's locks are free with it: it never gets to run what A left.
    tabs.kill(tabB.world);
    await tabA.kill();
    await tabC.settle();
    expect(decided()).toEqual(["h1"]);
  });
});

describe("a bulk is one press", () => {
  it("closing during the first steps keeps the whole press", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(490);
    await tabA.kill();
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(SETTLED);
    expect(decided().sort()).toEqual(["h1", "h2", "h3", "h4", "h5", "h6", "h7"]);
  });

  it("Undo during the steps takes back the rows that have not left yet too", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(490);
    await tabA.undo();
    expect(onDisk()).toEqual([]);
    await tabA.kill();
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(SETTLED);
    expect(decides()).toHaveLength(0);
    expect(tabB.get().waiting).toHaveLength(7);
  });

  it("a sender pressed alone while the bulk is leaving is decided once, as pressed", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(10);
    const last = tabA.get().waiting.at(-1)!;
    await screenOut(tabA, last.id);
    await later(SETTLED);
    expect(decided().filter((id) => id === last.id)).toHaveLength(1);
    expect(decides().find((m) => (m as { senderId: string }).senderId === last.id)).toMatchObject({ dest: "screened" });
    expect(onDisk()).toEqual([]);
  });
});

const ALL = ["h1", "h2", "h3", "h4", "h5", "h6", "h7"];

describe("a storage or a lock that fails", () => {
  it("Undo sends nothing, whatever the storage answers to it", async () => {
    const store = await queueOf(3);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(3_000);
    const refused = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("no", "SecurityError"); });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await tabA.undo();
    await later(SETTLED);
    refused.mockRestore();
    full.mockRestore();
    expect(decides()).toHaveLength(0);
    expect(tabA.get().waiting).toHaveLength(3);
  });

  it("a storage that cannot be read at the Undo leaves nothing for the next tab", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    const unread = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("no", "SecurityError"); });
    await tabA.undo();
    unread.mockRestore();
    await tabA.kill();
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(SETTLED);
    expect(decides()).toHaveLength(0);
    expect(tabB.get().waiting).toHaveLength(1);
  });

  it("a tab that is refused its lock takes nothing from another, and offers no Undo it could not keep", async () => {
    const store = await queueOf(2);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    const without = tabs.tab("refused");
    (without as { locks: unknown }).locks = { request: () => Promise.reject(new DOMException("no", "SecurityError")) };
    const tabB = await mountTab(engineOver(store), without);
    worlds.push(without);
    await tabB.settle();
    await later(2_000);
    expect(decides(), "it carried out a press whose tab lives").toHaveLength(0);
    await screenOut(tabB, "h2");
    await tabB.microtasks();
    expect(decided(), "a press nobody can see the holder of waited for an Undo").toEqual(["h2"]);
    await tabA.undo();
    await later(SETTLED);
    expect(decided()).toEqual(["h2"]);
  });

  it("an Undo whose record will not go empties it, and no later tab carries the press out", async () => {
    const store = await queueOf(3);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(3_000);
    const refused = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("no", "SecurityError"); });
    await tabA.undo();
    refused.mockRestore();
    // Emptied where it stands, before anything is tried again.
    expect(onDisk()).toEqual([]);
    await tabA.kill();
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(SETTLED);
    expect(decides()).toHaveLength(0);
  });

  it("a lock refused after the press ends its Undo: it is sent, and Undo says so", async () => {
    const store = await freshStore();
    let refuse = (): void => {};
    const slow = tabs.tab("slow");
    (slow as { locks: unknown }).locks = {
      request: () => new Promise((_ok, no) => { refuse = () => no(new DOMException("no", "SecurityError")); }),
    };
    worlds.push(slow);
    const tabA = await mountTab(engineOver(store), slow);
    await tabA.settle();
    await screenOut(tabA);
    expect(decides()).toHaveLength(0);
    await act(async () => { refuse(); });
    await tabA.settle();
    expect(decided()).toEqual(["h1"]);
    await tabA.undo();
    expect(tabA.said.at(-1)).toBe(en.screener.toastUndoExpired);
  });

  it("a bulk the disk will not keep goes out at once, whole, though the page goes right after", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await tabA.leave();
    full.mockRestore();
    await later(SETTLED);
    expect(decided().sort()).toEqual(ALL);
  });

  it("where the disk will not name a new owner, one tab still carries the press out", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(store));
    const tabC = await mountTab(engineOver(store));
    await tabA.settle();
    await screenOut(tabA);
    await tabB.settle();
    let answer = (): void => {};
    hold = new Promise((done) => { answer = done; });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    let asked = 0;
    const count = had.set.bind(had);
    had.set = (k, v) => { asked += 1; return count(k, v); };
    await tabA.kill();
    await tabB.settle();
    await tabC.settle();
    full.mockRestore();
    expect(asked).toBe(1);
    answer();
    await later(SETTLED);
    expect(decided()).toEqual(["h1"]);
  });
});

describe("the Screener leaves the page with its session", () => {
  for (const [when, ms] of [["before its first row has left", 0], ["after the first rows", 300], ["under the one Undo", 4_000]] as const) {
    it(`a bulk left ${when} is carried out whole by the next, once`, async () => {
      const store = await queueOf(7);
      const tabA = await mountTab(engineOver(store));
      await tabA.settle();
      await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
      if (ms > 0) await later(ms);
      await tabA.leave();
      await later(SETTLED);
      expect(decides(), "a Screener that is gone sent something").toHaveLength(0);
      const again = await mountTab(engineOver(store), tabA.world);
      await again.settle();
      await later(SETTLED);
      expect(decided().sort()).toEqual(ALL);
      expect(onDisk()).toEqual([]);
    });
  }
});

describe("a decision on its way", () => {
  it("the later word about a sender stands, also when the tab dies before the bulk reaches them", async () => {
    const store = await queueOf(7);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(10);
    const last = tabA.get().waiting.at(-1)!;
    await screenOut(tabA, last.id);
    await tabA.kill();
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(SETTLED);
    expect(decided().sort()).toEqual(ALL);
    expect(decides().find((m) => (m as { senderId: string }).senderId === last.id)).toMatchObject({ dest: "screened" });
  });

  it("the other tab does not offer the sender while the answer is awaited", async () => {
    const store = await freshStore();
    const tabA = await mountTab(engineOver(store));
    const tabB = await mountTab(engineOver(await freshStore()));
    await tabA.settle();
    let answer = (): void => {};
    hold = new Promise((done) => { answer = done; });
    await screenOut(tabA);
    await later(SETTLED);
    expect(decided()).toEqual(["h1"]);
    expect(tabB.get().waiting, "a sender whose decision is on the wire was offered again").toEqual([]);
    answer();
    await later(1_000);
    expect(onDisk()).toEqual([]);
  });

  it("one the server had before the tab died stands, though fewer letters wait by then", async () => {
    const store = await freshStore();
    const second = { ...msg("h1b", "news@bulk.example", "ohmail/Screener"), date: "2026-08-10T08:00:00.000Z" };
    await store.applyChanges([{ type: "message", op: "create", id: second.id, seq: ++seq, updatedAt: second.updatedAt, entity: second }]);
    const tabA = await mountTab(engineOver(store));
    await tabA.settle();
    hold = new Promise(() => {});
    await tabA.run(() => tabA.get().markAllSpam(() => "sender"));
    await later(SETTLED);
    expect(decided()).toEqual(["h1"]);
    await tabA.kill();
    hold = null;
    // One of the two letters was filed by hand elsewhere meanwhile.
    await store.applyChanges([{ type: "message", op: "move", id: second.id, seq: ++seq, updatedAt: NOW.toISOString(), entity: { ...second, folder: "INBOX", placeDecided: true } } as SyncChange]);
    const tabB = await mountTab(engineOver(store));
    await tabB.settle();
    await later(1_000);
    expect(decided(), "the decision was made a second time").toEqual(["h1"]);
    expect(tabB.get().refused("h1"), "a decision that stands was called refused").toBe(false);
    expect(onDisk()).toEqual([]);
  });
});

describe("the journal of the version before", () => {
  const entry = (age: number) => [{
    v: 1, id: "h1", dest: "screened", read: false, scope: "sender", quiet: false,
    at: NOW.getTime() - age, derived: true, heldIds: ["h1"],
    from: { name: null, address: "news@bulk.example" },
  }];

  it("a stranded entry is carried out, once, whichever of two tabs reads it", async () => {
    const store = await freshStore();
    window.localStorage.setItem(screenerIntentsKey(null), JSON.stringify(entry(10 * 60_000)));
    const tabA = await mountTab(engineOver(store));
    await mountTab(engineOver(store));
    await tabA.settle();
    await later(SETTLED);
    expect(decided()).toEqual(["h1"]);
    expect(window.localStorage.getItem(screenerIntentsKey(null))).toBeNull();
  });

  it("one an open tab of that version may still take back waits, and its sender with it", async () => {
    const store = await freshStore();
    window.localStorage.setItem(screenerIntentsKey(null), JSON.stringify(entry(1_000)));
    const tab = await mountTab(engineOver(store));
    await tab.settle();
    await later(30_000);
    expect(decides()).toHaveLength(0);
    expect(tab.get().waiting).toEqual([]);
    await later(2 * 60_000);
    expect(decided()).toEqual(["h1"]);
  });
});

describe("the coordinator itself", () => {
  /* A `BroadcastChannel` message is delivered as a TASK, not a microtask, so under this file's
     fake clock it arrives only when the clock is turned. Measured: `await Promise.resolve()` sees
     nothing at all. */
  const delivered = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(1); };

  it("answers only for windows that are still inside their own length", async () => {
    const a = createIntentWindows({ askMs: 1, channel: "unit-1" });
    const b = createIntentWindows({ askMs: 1, channel: "unit-1" });
    try {
      a.claim([{ id: "old", at: 1_000 }, { id: "fresh", at: 9_000 }]);
      await delivered();
      expect([...b.elsewhere(10_000, 5_000)]).toEqual(["fresh"]);
    } finally {
      a.close(); b.close();
    }
  });

  /**
   * `ask()` DOES NOT SETTLE UNTIL THE ANSWERS HAVE HAD THEIR MOMENT — the property the replay
   * gate rests on, asserted from both sides of the wait.
   *
   * A tab that opened after the claim has heard nothing, which is the whole reason there is an ask
   * at all; and a caller that treated `ask()` as instant would read that same emptiness and
   * replay. Removing the wait leaves the second assertion below red.
   */
  it("answers an ASK from a tab that opened after the claim, and only by then", async () => {
    const a = createIntentWindows({ askMs: 1, channel: "unit-3" });
    a.serve(() => [{ id: "held", at: 1_000 }]);
    a.claim([{ id: "held", at: 1_000 }]);
    await delivered();
    /* The tab that missed the claim: a `BroadcastChannel` reaches only the channels open when the
       message was posted, and this one did not exist. */
    const late = createIntentWindows({ askMs: 150, channel: "unit-3" });
    try {
      const settled = late.ask();
      expect([...late.elsewhere(1_000, 5_000)], "an answer arrived before it could have")
        .toEqual([]);
      await vi.advanceTimersByTimeAsync(400);
      await settled;
      expect([...late.elsewhere(1_000, 5_000)], "the ask settled before the answer was in")
        .toEqual(["held"]);
    } finally {
      a.close(); late.close();
    }
  });

  it("two accounts on one browser do not trade claims", async () => {
    /* A `BroadcastChannel` is per ORIGIN, like the jar this guards — and the jar is owner-keyed
       precisely so one account's pending decision is never offered to the next. The channel takes
       the same partition, or a row id would be withheld across a sign-out. */
    const { setStorageOwner, resetStorageOwnerForTest } =
      await import("@ohmail/app-logic/storage/storage-owner");
    try {
      setStorageOwner("acct-a");
      const a = createIntentWindows({ askMs: 1, channel: intentWindowsChannel("acct-a") });
      a.serve(() => [{ id: "shared-id", at: 1_000 }]);
      a.claim([{ id: "shared-id", at: 1_000 }]);
      setStorageOwner("acct-b");
      const b = createIntentWindows({ askMs: 1, channel: intentWindowsChannel("acct-b") });
      try {
        const settled = b.ask();
        await vi.advanceTimersByTimeAsync(400);
        await settled;
        expect([...b.elsewhere(1_000, 5_000)], "the other account's claim was heard").toEqual([]);
        expect(intentWindowsChannel("acct-a")).not.toBe(intentWindowsChannel("acct-b"));
      } finally {
        a.close(); b.close();
      }
    } finally {
      resetStorageOwnerForTest();
    }
  });

  it("a released id is remembered as resolved, not merely as closed", async () => {
    const a = createIntentWindows({ askMs: 1, channel: "unit-2" });
    const b = createIntentWindows({ askMs: 1, channel: "unit-2" });
    try {
      a.claim([{ id: "x", at: 1_000 }]);
      await delivered();
      expect([...b.elsewhere(1_000, 5_000)]).toEqual(["x"]);
      a.release(["x"]);
      await delivered();
      expect([...b.elsewhere(1_000, 5_000)]).toEqual([]);
      expect([...b.resolved()]).toEqual(["x"]);
    } finally {
      a.close(); b.close();
    }
  });
});
