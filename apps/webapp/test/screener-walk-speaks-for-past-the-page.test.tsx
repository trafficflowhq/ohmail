/** @vitest-environment jsdom */
import { writePress } from "../../../packages/app-logic/src/screener/screener-presses.js";
import { tabWorlds } from "../../../test/support/screener-tabs.js";
import type { EngineMessage } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { TextProvider } from "@ohmail/app/text";
import { useScreenerWords } from "../../../packages/app/src/screener/words";
import {
  consentPartition, HttpAdapter, MemoryMirrorStore, OhmailEngine, presentationReader, screenerSegments,
} from "@ohmail/client-engine";
import messages from "../messages/en.json";
import { settleFirstPaint } from "./_first-paint.js";

/**
 * A SENDER THE STORE DOES NOT LIST LEAVES THE SCREENER ONCE THE QUEUE'S PAGES HAVE PASSED THEM.
 *
 * The first page speaks only for senders newer than its last row, so an unlisted sender whose
 * held mail is older may be on a later page. The app reads those pages by itself, without anybody
 * asking the Screener for more: they speak for every sender newer than their last row, and for the
 * whole queue once they reach its end; the sender's mail then presents in the Ohbox, as it does for
 * a sender the first page speaks for.
 */

(globalThis as unknown as { React: unknown }).React = React;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollTo ??= function scrollTo() {};
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
(window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia ??= ((query: string) =>
  ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } })) as never;

const NOW = new Date("2026-09-28T09:00:00.000Z");
const AT = "2026-09-28T08:00:00.000Z";

function held(id: string, from: string, date: string): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `Subject ${id}`, from: { name: null, address: from }, to: [], cc: [],
    date, folder: "ohmail/Screener", snippet: `snippet ${id}`, unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date,
  } as EngineMessage;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Page one lists `a`; the next page lists `far` and ends the queue. `c`, held older than both, is on neither. */
const FIRST = { messageId: "m0", sender: { address: "a@one.test", name: null }, receivedAt: AT, subject: "Subject m0", snippet: "s", mailboxId: "mb" };
const ONWARD = { messageId: "far", sender: { address: "far@away.test", name: "Far" }, receivedAt: "2026-07-01T08:00:00.000Z", subject: "Old", snippet: "o", mailboxId: "mb" };
let onwardCursor: string | null = null;
let onward: object[] = [ONWARD];
/** Mirror rows beyond the two every case holds. */
let extra: EngineMessage[] = [];

const originalFetch = globalThis.fetch;
beforeEach(() => {
  localStorage.clear();
  onwardCursor = null;
  onward = [ONWARD];
  extra = [];
  globalThis.fetch = ((url: string) => {
    if (url.startsWith("/api/sync/snapshot")) {
      return Promise.resolve(json(200, {
        asOfSeq: 1, nextCursor: null, window: { days: 0, minRows: 0 },
        changes: [held("m0", "a@one.test", AT), held("mc", "c@old.test", "2026-06-01T08:00:00.000Z"), ...extra].map((m) => ({
          type: "message", op: "create", id: m.id, seq: 1, updatedAt: m.updatedAt, entity: m,
        })),
      }));
    }
    if (url.startsWith("/api/sync?")) {
      return Promise.resolve(json(200, {
        changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "1", hasMore: false, serverTime: AT,
      }));
    }
    if (url.startsWith("/api/screener?")) {
      if (url.includes("cursor=n")) {
        return Promise.resolve(json(200, { items: onward, nextCursor: onwardCursor, pendingDecisions: [] }));
      }
      return Promise.resolve(json(200, { items: [FIRST], nextCursor: "n", total: 2, pendingDecisions: [] }));
    }
    return Promise.resolve(json(404, { error: { code: "not_found", message: "no stub for this route" } }));
  }) as unknown as typeof fetch;
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const state: { current: import("@ohmail/app-logic/screener/screener-state").ScreenerState | null } = { current: null };
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = originalFetch;
});
async function flush(n = 30): Promise<void> {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

/** The Screener's queue reads the same mailbox partition as the Ohbox. */
const presented = (engine: OhmailEngine) => presentationReader(engine.read(), consentPartition(engine.read(), { now: NOW }));

async function mount(engine: OhmailEngine): Promise<void> {
  const { useScreenerState } = await import("@ohmail/app-logic/screener/screener-state");
  function Probe(): React.ReactElement {
    const [v, setV] = React.useState(0);
    React.useEffect(() => engine.subscribe(() => setV((x) => x + 1)), []);
    const view = React.useMemo(() => presented(engine), [v]);
    const s = useScreenerState(engine, null, v, (() => {}) as never, useScreenerWords(), undefined, view);
    state.current = s;
    return h(React.Fragment);
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(TextProvider, {
      locale: "en", messages, timeZone: "UTC", now: NOW,
      children: h(Probe),
    }));
  });
  await flush();
  await settleFirstPaint();
  await flush();
}

const waitingAddresses = (): string[] => state.current!.waiting.map((x) => x.from.address);

describe("an unlisted sender older than the first page", () => {
  it("leaves once the pages reach the queue's end, before anybody asks for more", async () => {
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });
    await engine.start();
    await mount(engine);
    expect(waitingAddresses(), "the pages ended the queue without c, and c is still a waiting row").not.toContain("c@old.test");
    expect(presented(engine).get<EngineMessage>("message", "mc")?.folder, "c's mail is in no pile").toBe("INBOX");

    await act(async () => { state.current!.waitingMore.load(); });
    await flush();
    expect(waitingAddresses()).toContain("far@away.test");
  });

  it("a page that has not reached them yet leaves them waiting", async () => {
    onwardCursor = "more";
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });
    await engine.start();
    await mount(engine);
    await act(async () => { state.current!.waitingMore.load(); });
    await flush();
    // The next page's last row is newer than c's mail, and the queue goes on past it.
    expect(waitingAddresses()).toContain("c@old.test");
    expect(presented(engine).get<EngineMessage>("message", "mc")?.folder).toBe("ohmail/Screener");
  });

  it("a page that has passed them speaks for them while the queue goes on", async () => {
    onwardCursor = "more";
    // The next page's last row is older than c's mail, and it lists d, whose mail the mirror holds.
    onward = [{ messageId: "md", sender: { address: "d@mid.test", name: null }, receivedAt: "2026-07-01T08:00:00.000Z", subject: "Subject md", snippet: "d", mailboxId: "mb" },
      { ...ONWARD, receivedAt: "2026-05-01T08:00:00.000Z" }];
    extra = [held("md", "d@mid.test", "2026-07-01T08:00:00.000Z")];
    const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });
    await engine.start();
    await mount(engine);
    await act(async () => { state.current!.waitingMore.load(); });
    await flush();
    expect(waitingAddresses(), "a page past c's mail did not list c, and c is still a waiting row").not.toContain("c@old.test");
    expect(presented(engine).get<EngineMessage>("message", "mc")?.folder).toBe("INBOX");
    // A sender a later page listed keeps their row where the segments place it.
    expect(screenerSegments(presented(engine), NOW).waiting.map((x) => x.from.address)).toContain("d@mid.test");
    expect(waitingAddresses().filter((a) => a === "d@mid.test")).toHaveLength(1);
  });
});

it("an unread change keeps the pages already loaded", async () => {
  const store = new MemoryMirrorStore();
  const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }), store });
  await engine.start();
  await mount(engine);
  await act(async () => { state.current!.waitingMore.load(); });
  await flush();
  const ids = () => state.current!.waiting.map((row) => row.id);
  expect(ids()).toContain(ONWARD.messageId);
  expect(presented(engine).get<EngineMessage>("message", "mc")?.folder).toBe("INBOX");

  const initial = store.get<EngineMessage>("message", FIRST.messageId)!;
  await act(async () => {
    await store.applyChanges([{
      type: "message", op: "update", id: initial.id, seq: 2, updatedAt: initial.updatedAt,
      entity: { ...initial, unread: false },
    }]);
    await engine.refreshScreenerWaiting();
  });
  await flush();
  expect({
    loadedPageVisible: ids().includes(ONWARD.messageId),
    releasedFolder: presented(engine).get<EngineMessage>("message", "mc")?.folder,
  }).toEqual({ loadedPageVisible: true, releasedFolder: "INBOX" });

  // A new hold past the first page's last row: the pages past it are read again, and list its sender.
  const arrival = held("new", "new@sender.test", new Date(Date.parse(AT) - 3_600_000).toISOString());
  onward = [{ ...ONWARD, messageId: arrival.id, sender: { address: "new@sender.test", name: null }, receivedAt: arrival.date }, ONWARD];
  await act(async () => {
    await store.applyChanges([{
      type: "message", op: "create", id: arrival.id, seq: 3, updatedAt: arrival.updatedAt, entity: arrival,
    }]);
    await engine.refreshScreenerWaiting();
  });
  await flush();
  expect(ids()).toContain(ONWARD.messageId);
  expect(presented(engine).get<EngineMessage>("message", arrival.id)?.folder).toBe("ohmail/Screener");
});

describe("a decision a tab that is gone left on a sender past the first page", () => {
  it("goes out when the page that lists the sender is there", async () => {
    // A press nobody holds any more: its owner's lock is free.
    Object.defineProperty(navigator, "locks", { configurable: true, value: tabWorlds().tab("the tab").locks });
    const asked: string[] = [];
    const serve = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      if (init?.method === "POST") asked.push(url);
      return serve(url, init);
    }) as typeof fetch;
    try {
      writePress({
        v: 2, press: "left", owner: "a tab that is gone", at: Date.now(),
        rows: [{ key: "key-1", intent: {
          v: 1, id: ONWARD.messageId, dest: "screened", read: false, scope: "sender", quiet: false, at: Date.now(),
          derived: true, heldIds: [], from: ONWARD.sender,
        } }],
      }, null);
      const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });
      await engine.start();
      await mount(engine);
      expect(asked.filter((u) => u.includes("/screener/")), "sent before anything named the sender").toEqual([]);
      await act(async () => { state.current!.waitingMore.load(); });
      await flush();
      expect(asked.filter((u) => u.includes(`/screener/${ONWARD.messageId}`))).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });
});
