/** @vitest-environment jsdom */
import type { EngineMessage, MutationOutcome } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent, within } from "@testing-library/react";
import { TextProvider } from "@ohmail/app/text";
import {
  MemoryMirrorStore,
  OhmailEngine,
  SERVER_SEARCH_SORTS,
  type EngineAdapter,
  type ServerSearchOpts,
  type SyncChange,
  type SyncResponse,
  STORE_SEARCH_FOLLOWUP_HOLD_MS,
} from "@ohmail/client-engine";
import messages from "../messages/en.json";
import { prepareSearchWindow, SearchSeat } from "./_search-mount";
import { KeymapProvider } from "../../../test/support/keymap-provider";
import { searchSortKey } from "@ohmail/app-logic/storage/persisted-ui";
import type { SearchHit } from "@ohmail/client-engine";

/**
 * THE ORDER CONTROL, AND THE HALF OF IT THAT IS NOT THE PARAMETER.
 *
 * Passing `sort` to `GET /search` is the easy half and the service tests already own it. What
 * this file watches is the thing a server-side test cannot see: this view renders TWO arms
 * merged — the device's own index first, the archive's extras appended — so a build that
 * forwarded the parameter faithfully and left the merge alone would put twelve
 * relevance-ranked local hits above the date-ordered ones. The reader picks "Newest first",
 * the top of the list does not move, and every server assertion is still green.
 *
 * So: the control exists, choosing an order re-asks the archive FOR that order, and the rows
 * on screen come back in it.
 */

// See `sync-liveness-shell.test.ts` for why React is published as a global.
(globalThis as unknown as { React: unknown }).React = React;

const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2026-08-04T12:00:00.000Z");
let seq = 0;

function msg(id: string, subject: string, date: string, from: string): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject, from: { name: null, address: from },
    to: [], cc: [], date, folder: "ohmail/News",
    snippet: "", unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: NOW.toISOString(),
  };
}

/**
 * Three matches, three dates, three senders — and the three orderings are pairwise different,
 * so no assertion below can pass by coincidence.
 *
 *   id  date        sender
 *   old 2026-06-01  zoe@
 *   mid 2026-07-01  anna@
 *   new 2026-08-01  mike@
 */
const ROWS: EngineMessage[] = [
  msg("old", "Heron one", "2026-06-01T09:00:00.000Z", "zoe@late.test"),
  msg("mid", "Heron two", "2026-07-01T09:00:00.000Z", "anna@early.test"),
  msg("new", "Heron three", "2026-08-01T09:00:00.000Z", "mike@mid.test"),
];

function baseAdapter(over: Partial<EngineAdapter> = {}): EngineAdapter {
  return {
    sync: async (): Promise<SyncResponse> => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "0", hasMore: false, serverTime: NOW.toISOString(),
    }),
    mutate: async (): Promise<MutationOutcome> => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    ...over,
  };
}

async function engineWith(over: Partial<EngineAdapter> = {}): Promise<OhmailEngine> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(
    ROWS.map((m): SyncChange => ({
      type: "message", op: "create", id: m.id, seq: ++seq, updatedAt: m.updatedAt, entity: m,
    })),
  );
  return new OhmailEngine({ adapter: baseAdapter(over), store, now: () => NOW });
}

let host: HTMLDivElement;
let root: Root;

/** The scope of the shell Search is drawn in: the order is kept under it. */
const SEARCH_SCOPE = "acct";

beforeEach(() => {
  // The order lands under the key of the scope the shell hands the view (`SEARCH_SCOPE`). Cleared per test so
  // persistence is proven by a WRITE, never inherited.
  window.localStorage.clear();
  prepareSearchWindow();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(engine: OhmailEngine, query: string, onOpen?: (hit: SearchHit) => void): Promise<void> {
  await act(async () => {
    root.render(
      <TextProvider locale="en" messages={messages} timeZone="UTC" now={NOW}>
        <KeymapProvider>
          <SearchSeat key={query} engine={engine} initialQuery={query} onOpen={onOpen} />
        </KeymapProvider>
      </TextProvider>,
    );
  });
}

/** Past the 250 ms archive debounce, plus the microtasks its promise resolves through. */
async function settleArchive(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
}

type Sort = typeof SERVER_SEARCH_SORTS[number];

const control = () => within(host).queryByRole("button", { name: /^Sorted by / });
const sortMenu = () => within(host).getByRole("menu", { name: messages.search.sortLabel });
const resultRows = () => within(host).queryAllByRole("listitem");
const hits = () => resultRows().map((row) =>
  within(row).getByRole("button", { name: /Heron / }).textContent?.match(/Heron (?:one|two|three)/)?.[0],
);
const orderLabel = (value: Sort) => messages.search[`sort_${value}`];
const announcedOrder = (value: Sort) => messages.search.sortedBy.replace("{order}", orderLabel(value));

async function choose(value: Sort): Promise<void> {
  await act(async () => { fireEvent.click(control()!); });
  await act(async () => {
    fireEvent.click(within(sortMenu()).getByRole("menuitemradio", { name: orderLabel(value) }));
  });
}

/* A store that has not answered yet: the device's first paint is what is on screen, and the
   local comparator is what orders it. Once a store answers, its page is in ITS order. */
const pendingStore = { searchServer: () => new Promise(() => {}) } as unknown as Partial<EngineAdapter>;
const pages = (asked: ServerSearchOpts[]) => asked.filter((o) => o.parts === "page");

describe("the search header offers an order", () => {
  it("renders exactly the five options, and only once there is a query", async () => {
    // The empty archive answer removes the device results and their heading.
    // Deliver it only after checking the menu on those results.
    let answer!: () => void;
    const ready = new Promise<void>((resolve) => { answer = resolve; });
    const engine = await engineWith({
      searchServer: async () => {
        await ready;
        return { items: [], total: 0 };
      },
    } as unknown as Partial<EngineAdapter>);

    // Nothing to order when nothing has been asked.
    await render(engine, "");
    expect(control()).toBeNull();

    await render(engine, "heron");
    expect(hits()).toHaveLength(3);
    expect(control()?.getAttribute("aria-label")).toBe(announcedOrder("relevance"));
    await act(async () => { fireEvent.click(control()!); });
    expect(within(sortMenu()).getAllByRole("menuitemradio").map((item) => item.textContent))
      .toEqual(SERVER_SEARCH_SORTS.map(orderLabel));
    expect(within(sortMenu()).getByRole("menuitemradio", { name: orderLabel("relevance"), checked: true })).toBeTruthy();

    await act(async () => { answer(); });
    await settleArchive();
    expect(resultRows()).toHaveLength(0);
    expect(control()).toBeNull();
    expect(within(host).queryByRole("menu", { name: messages.search.sortLabel })).toBeNull();
  });

  it("choosing an order RE-ASKS the archive for it", async () => {
    const asked: ServerSearchOpts[] = [];
    const engine = await engineWith({
      searchServer: async (_q: string, opts: ServerSearchOpts) => {
        asked.push(opts);
        return { items: ROWS, total: ROWS.length, totalExact: true, nextCursor: null };
      },
    } as unknown as Partial<EngineAdapter>);

    await render(engine, "heron");
    await settleArchive();
    // The first pass carries the default explicitly; the HTTP adapter is what decides not to
    // put `relevance` on the wire, and that is asserted in the client-engine suite.
    expect(pages(asked).map((o) => o.sort)).toEqual(["relevance"]);

    await choose("date_desc");
    await settleArchive();

    // THE GUARD against a control that only re-sorts what is already in hand: the server holds
    // the whole corpus and decides WHICH rows come back for an order, so a new order is a new
    // question. Red if `sort` is missing from the archive effect's dependencies.
    expect(pages(asked).map((o) => o.sort)).toEqual(["relevance", "date_desc"]);
  });

  it("the ROWS come back in the chosen order — not just the request", async () => {
    const engine = await engineWith(pendingStore);
    await render(engine, "heron");
    await settleArchive();
    expect(hits().length).toBe(3);

    // THE GUARD this file exists for. These rows are the device's first paint — the store has
    // not answered — so a build that forwards `sort` to the server and leaves the paint in
    // relevance order passes every server-side test and fails here.
    await choose("date_desc");
    expect(hits()).toEqual(["Heron three", "Heron two", "Heron one"]);

    await choose("date_asc");
    expect(hits()).toEqual(["Heron one", "Heron two", "Heron three"]);

    // anna@ · mike@ · zoe@ — a third order, different from both date directions.
    await choose("sender");
    expect(hits()).toEqual(["Heron two", "Heron three", "Heron one"]);
  });

  it("relevance is the identity case — the merged order, untouched", async () => {
    const engine = await engineWith(pendingStore);
    await render(engine, "heron");
    await settleArchive();
    const before = hits();

    await choose("date_asc");
    await choose("relevance");
    // Back to exactly what the engine ranked, with no re-derivation of it.
    expect(hits()).toEqual(before);
  });

  it("the choice survives a reload", async () => {
    const engine = await engineWith(pendingStore);
    await render(engine, "heron");
    await choose("date_desc");

    // Written under the account-scoped key, so two people on one browser cannot inherit it.
    expect(window.localStorage.getItem(searchSortKey(SEARCH_SCOPE))).toBe("date_desc");

    // A reload: the whole tree goes away and comes back.
    await act(async () => root.unmount());
    root = createRoot(host);
    const fresh = await engineWith(pendingStore);
    await render(fresh, "heron");
    await settleArchive();

    expect(control()?.getAttribute("aria-label")).toBe(announcedOrder("date_desc"));
    expect(hits()).toEqual(["Heron three", "Heron two", "Heron one"]);
  });

  it("a stored value this build no longer offers is DISCARDED, not sent", async () => {
    // The upgrade case. A stale key naming a sort the server would refuse with a 400 must read
    // as "no preference" — otherwise every search a returning user runs fails, with nothing on
    // screen to say why and no way to clear it but wiping site data.
    window.localStorage.setItem(searchSortKey(SEARCH_SCOPE), "by_size");

    const asked: ServerSearchOpts[] = [];
    const engine = await engineWith({
      searchServer: async (_q: string, opts: ServerSearchOpts) => {
        asked.push(opts);
        return { items: ROWS, total: ROWS.length, totalExact: true, nextCursor: null };
      },
    } as unknown as Partial<EngineAdapter>);

    await render(engine, "heron");
    await settleArchive();

    expect(control()?.getAttribute("aria-label")).toBe(announcedOrder("relevance"));
    expect(pages(asked).map((o) => o.sort)).toEqual(["relevance"]);
  });

  /**
   * The tester's shape: 28 'Berth plan' letters in the store, the newest `onDevice` of them on the
   * device, the store answering each order and the odd-numbered letters' sender facet.
   */
  async function berthRig(onDevice: number) {
    const berth = Array.from({ length: 28 }, (_, i) =>
      msg(`b${i}`, `Berth plan ${i}`, new Date(Date.UTC(2026, 5, 1 + i, 9)).toISOString(), i % 2 ? "odd@quay.test" : `crew${i}@quay.test`));
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges(berth.slice(28 - onDevice).map((m): SyncChange => ({ type: "message", op: "create", id: m.id, seq: ++seq, updatedAt: m.updatedAt, entity: m })));
    const byDate = [...berth].sort((a, b) => a.date!.localeCompare(b.date!));
    const facets = {
      folder: {}, sender: [{ address: "odd@quay.test", count: 14 }],
      unread: { true: 0, false: 0 }, hasAttachments: { true: 0, false: 0 }, date: { today: 0, last7: 0, last30: 0, older: 0 },
    };
    const engine = new OhmailEngine({ adapter: baseAdapter({
      searchServer: async (_q: string, o: ServerSearchOpts & { filters?: { sender?: string } }) => {
        const all = o.sort === "date_asc" ? byDate : o.sort === "date_desc" ? [...byDate].reverse() : berth;
        const items = o.filters?.sender ? all.filter((m) => m.from.address === o.filters!.sender) : all;
        return { items, total: items.length, totalExact: true, nextCursor: null, ms: 3, facets };
      },
    } as unknown as Partial<EngineAdapter>), store, now: () => NOW });
    const opened: string[] = [];
    await render(engine, "berth plan", (hit) => { opened.push(hit.message.id); });
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, STORE_SEARCH_FOLLOWUP_HOLD_MS + 70)); });
    const press = (k: string) => act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    });
    const rows = () => resultRows().map((row) => row.getAttribute("data-hit"));
    const cursorRow = () => resultRows().findIndex((row) => row.getAttribute("aria-current") === "true");
    const scrollTop = () => host.querySelector<HTMLElement>(".sr-scroll")!.scrollTop;
    await settle();
    return { opened, settle, press, rows, cursorRow, scrollTop };
  }

  it("a new order starts the cursor at the top, also once the store answers it", async () => {
    const { opened, settle, press, rows, cursorRow, scrollTop } = await berthRig(28);
    const relTop = rows()[0];
    for (let i = 0; i < 3; i++) await press("ArrowDown");
    expect(cursorRow()).toBe(3);

    await choose("date_asc");
    await settle();
    expect(rows()[0], "the orders must differ at the top").not.toBe(relTop);
    expect(cursorRow(), `oldest first: ${rows().join(",")}`).toBe(0);

    await choose("relevance");
    await settle();
    expect(cursorRow(), `relevance: ${rows().join(",")}`).toBe(0);
    expect(scrollTop()).toBe(0);
    await press("Enter");
    expect(opened).toEqual([relTop]);
  });

  it("a new order starts at the top when the store holds letters the device does not", async () => {
    // The device's oldest match is not the store's: the cursor must not follow the device's top hit.
    const { opened, settle, press, rows, cursorRow, scrollTop } = await berthRig(10);
    for (let i = 0; i < 3; i++) await press("ArrowDown");

    await choose("date_asc");
    await settle();
    expect(rows()[0]).toBe("b0");
    expect(cursorRow(), `oldest first: ${rows().join(",")}`).toBe(0);
    expect(scrollTop()).toBe(0);
    await press("Enter");
    expect(opened).toEqual(["b0"]);
  });

  it("a question asked with a saved order starts at the top when the store holds more", async () => {
    window.localStorage.setItem(searchSortKey(SEARCH_SCOPE), "date_asc");
    const { opened, press, rows, cursorRow } = await berthRig(10);
    expect(rows()[0]).toBe("b0");
    expect(cursorRow(), `oldest first: ${rows().join(",")}`).toBe(0);
    await press("Enter");
    expect(opened).toEqual(["b0"]);
  });

  it("a pressed facet starts the cursor at the top", async () => {
    const { opened, settle, press, rows, cursorRow } = await berthRig(28);
    for (let i = 0; i < 4; i++) await press("ArrowDown");
    const held = rows()[cursorRow()];
    expect(held, "the cursor's letter must survive the filter").toBe("b23");

    await act(async () => { fireEvent.click(within(host).getByRole("button", { name: messages.search.facetFrom })); });
    const from = within(host).getByRole("menu", { name: messages.search.facetFrom });
    await act(async () => { fireEvent.click(within(from).getByRole("menuitem", { name: /odd@/ })); });
    await settle();
    const top = rows()[0];
    expect(rows()).toContain(held);
    expect(top).not.toBe(held);
    expect(cursorRow(), `odd@: ${rows().join(",")}`).toBe(0);
    await press("Enter");
    expect(opened).toEqual([top]);
  });
});
