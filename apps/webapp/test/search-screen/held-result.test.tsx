/** @vitest-environment jsdom */
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  OhmailEngine, SCREENER_WAITING_PAGE_ID, SCREENER_WAITING_TYPE, type EngineAdapter, type SyncChange,
} from "@ohmail/client-engine";
import type { EngineMessage, ScreenerWaitingPageDTO } from "@ohmail/wire";
import { act, message, mountShell, NOW, press, storeWith, stubDom, unmountAll, waitFor } from "../_draft-shell.js";
import { mountSeat, unmountSeat } from "../_ohbox-1-seat.js";
import { typeInto } from "../fixtures/rich-editor-driver";

/** While the writer has a card it says Sent; after reload the reader still reports the held copy. */
const saysCopyIsPending = (pane: HTMLElement): boolean =>
  [...pane.querySelectorAll('[role="status"]')].some((status) =>
    status.textContent?.trim() === "Sending…" ||
    (status.closest('[data-outgoing="sent"]') !== null && /^Your message was sent at \d/.test(status.textContent?.trim() ?? "")),
  );

async function filingControls(pane: ReturnType<typeof within>) {
  await press(pane.getByRole("button", { name: "Later, Park, Resurface" }), "open Later");
  const menu = within(screen.getByRole("menu", { name: "Later" }));
  return {
    park: menu.getByRole<HTMLButtonElement>("menuitemradio", { name: "Park" }),
    later: menu.getByRole<HTMLButtonElement>("menuitemradio", { name: "Later" }),
  };
}

beforeEach(() => {
  stubDom();
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(async () => {
  unmountSeat();
  await unmountAll();
  vi.restoreAllMocks();
});

it("an older Screener hit opens that held letter within Search", async () => {
  const common = {folder:"ohmail/Screener", unread:true} as const;
  const before = message("found-earlier", {...common, subject:"Unique ceramic invoice", date:"2026-09-25T08:00:00Z"});
  const after = message("newest", {...common,subject:"A different newer subject", date:"2026-09-27T08:00:00Z"});
  await mountShell("#/search",[before,after]);
  const field = await screen.findByRole("textbox", { name: "Search" });
  await act(async () => { fireEvent.change(field, {target: {value:"ceramic"}}); });
  const row = () => document.querySelector<HTMLElement>('[data-hit="found-earlier"]');
  await waitFor(() => row() !== null, "the older held letter in Search");
  await act(async () => { within(row()!).getAllByRole("button")[0]!.click(); });
  await waitFor(() => window.location.hash === "#/search/m/found-earlier?q=ceramic", "the held result in Search");
  const reading = screen.getByRole("region", { name: "Reading" });
  expect(reading.querySelector('[data-conv-id="found-earlier"]')).not.toBeNull();
  expect(reading.querySelector('[data-conv-id="newest"]')).toBeNull();
  expect(row()?.querySelector(".oh-row[data-open]")).not.toBeNull();
}, 60_000);

it("labels an older search result with the Place filter that finds it", async () => {
  const held = message("held-invoice", {
    folder: "ohmail/Screener",
    subject: "Ceramic invoice",
    from: { name: "Potter", address: "potter@example.invalid" },
    // A month old whenever this runs: a letter that waits longer than the Screener's ninety days is in History.
    date: new Date(Date.now() - 30 * 86_400_000).toISOString(),
  });
  const inbox = message("inbox-invoice", { subject: "Ceramic delivery" });
  const store = await storeWith([held, inbox], []);
  const page: ScreenerWaitingPageDTO = {
    id: SCREENER_WAITING_PAGE_ID, kind: "page", total: 0, nextCursor: null, inFlight: [], ask: 1, rows: 0,
  };
  await store.commitLocal([{ type: SCREENER_WAITING_TYPE, id: page.id, entity: page }], []);
  const shell = await mountShell("#/search?q=ceramic", [held, inbox], [], { store });

  const ui = within(shell.el);
  const row = (id: string) => shell.el.querySelector(`[data-hit="${id}"]`);
  const place = (id: string) => row(id)?.querySelector(".oh-where")?.textContent;
  await waitFor(() => !!row(held.id) && !!row(inbox.id), "both invoices in Search");
  const initialPlace = place(held.id);
  expect(place(inbox.id)).toBe("Ohbox");

  const pick = async (label: string) => {
    await press(ui.getByRole("button", { name: "Place" }), "Place");
    const menu = within(ui.getByRole("menu", { name: "Place" }));
    await press(menu.getByRole("menuitem", { name: label }), label);
  };
  await pick("Ohbox 1");
  await waitFor(() => !row(held.id) && !!row(inbox.id), "only the Ohbox result");
  await press(ui.getByRole("button", { name: "Place: Ohbox", pressed: true }), "clear Ohbox");
  await pick("Screener 1");
  await waitFor(() => !!row(held.id) && !row(inbox.id), "only the Screener result");

  expect({ initial: initialPlace, filtered: place(held.id) }).toEqual({
    initial: "Screener", filtered: "Screener",
  });
}, 20_000);

it("holds the Search reader filing controls after the reply it sent is confirmed", async () => {
  const source = message("source", { subject: "Kiln delivery", threadId: "shared", unread: false });
  const s = await mountShell("#/search/m/source?q=kiln", [source]);
  const reading = await within(s.el).findByRole("region", { name: "Open message" });
  const pane = within(reading);
  await press(pane.getByRole("button", { name: "Reply" }), "Reply");
  const editor = await pane.findByRole("textbox", { name: "Reply body" });
  await act(async () => {
    typeInto(editor, "The clay is ready.");
  });
  const send = pane.getByRole("button", { name: "Send" });
  await waitFor(() => send.getAttribute("aria-disabled") !== "true", "Send is ready");
  Object.assign(s.sentCopy, { providerMessageId: "<confirmed-copy>" });
  await press(send, "Send");
  await waitFor(
    () =>
      s.engine
        .read()
        .list<{ local?: boolean }>("message")
        .some((m) => m.local === true),
    "the confirmed provisional Sent row",
  );
  await waitFor(
    () => pane.queryByRole("textbox", { name: "Reply body" }) === null,
    "the reply editor closes",
  );
  const { park, later } = await filingControls(pane);
  const snapshot = {
    parkDisabled: park.disabled,
    laterDisabled: later.disabled,
    sending: saysCopyIsPending(reading),
  };
  await press(park, "Park");
  expect({
    ...snapshot,
    writes: s.sent.flatMap((m) => (m.kind === "triage_set" ? [m.messageId] : [])),
  }).toEqual({ parkDisabled: true, laterDisabled: true, sending: true, writes: [] });
}, 20_000);

it.each([false, true])("restores Park and Later on the selected Search reply after sync (restart: %s)", async (restart) => {
  const source = message("source", { subject: "Kiln delivery", threadId: "shared", unread: false });
  const header = "<confirmed-copy>";
  const store = await storeWith([source], []);
  const remote: SyncChange[] = [];
  const adapter = {
    mutate: async () => ({ changes: [], seq: null, providerMessageId: header }),
    sync: async () => ({
      changes: { creates: remote.splice(0), updates: [], moves: [], deletes: [] },
      cursor: "mailbox-cursor", hasMore: false, serverTime: NOW.toISOString(),
    }),
  } as unknown as EngineAdapter;
  const before = new OhmailEngine({ adapter, store, now: () => NOW });
  const after = restart ? new OhmailEngine({ adapter, store, now: () => NOW }) : before;
  try {
    await before.start();
    expect((await before.mutate({ kind: "mail_send", inReplyTo: source.id, body: "The clay is ready." })).status)
      .toBe("confirmed");
    const provisional = before.read().list<EngineMessage>("message").find((m) => m.local === true)!;
    const address = `#/search/m/${provisional.id}?q=kiln`;
    const park = (root: HTMLElement) => within(root).queryByRole<HTMLButtonElement>("button", { name: "Park" });
    let view = mountSeat(before, { first: address });
    await waitFor(() => park(view.container)?.disabled === true, "Park held before sync", 32);
    // Finish the send's background drain before offering the mailbox copy on the next one.
    await act(async () => { await before.syncOnce(); });
    if (restart) {
      unmountSeat();
      before.dispose();
      await after.hydrate();
      view = mountSeat(after, { first: address });
      await waitFor(() => park(view.container)?.disabled === true, "Park held after reload", 32);
    }
    expect(within(view.container).getByText("Sending…")).toBeTruthy();
    const stored = message("mailbox-copy", {
      subject: "Re: Kiln delivery", threadId: "shared", folder: "Sent" as EngineMessage["folder"], messageIdHeader: header,
    });
    remote.push({
      type: "message", op: "create", id: stored.id, entity: stored, seq: store.maxSeq() + 1, updatedAt: stored.updatedAt,
    });
    await act(async () => { await after.syncOnce(); });
    expect(after.read().get<EngineMessage>("message", stored.id)?.id).toBe(stored.id);
    await waitFor(() => park(view.container)?.disabled === false, "Park released on the mailbox copy", 32);
    expect(within(view.container).getByRole<HTMLButtonElement>("button", { name: "Later" }).disabled).toBe(false);
    expect(view.address.read()).toBe("#/search/m/mailbox-copy?q=kiln");
  } finally {
    unmountSeat();
    before.dispose();
    after.dispose();
  }
}, 8_000);

it("holds filing after replying from a News item with no conversation ID", async () => {
  const source = message("workshop", { folder: "ohmail/News", subject: "Workshop notes", threadId: null, unread: false });
  const s = await mountShell("#/reads", [source]);
  const news = within(s.el).getByRole("region", { name: "News stream" });
  const reading = news;
  const pane = within(reading);
  await press(pane.getByRole("heading", { name: "Workshop notes" }), "the News letter");
  await press(pane.getByRole("button", { name: "Reply" }), "Reply to the News letter");
  const editor = await pane.findByRole("textbox", { name: "Reply body" });
  await act(async () => { typeInto(editor, "This is my reply."); });
  await waitFor(() => pane.getByRole("button", { name: "Send" }).getAttribute("aria-disabled") !== "true", "Send is ready", 32);
  const send = pane.getByRole("button", { name: "Send" });
  Object.assign(s.sentCopy, { providerMessageId: "<confirmed-copy>" });
  await press(send, "Send");
  await waitFor(
    () => s.engine.read().list<{ local?: boolean }>("message").some((m) => m.local === true),
    "the confirmed provisional Sent row", 32,
  );
  await waitFor(() => pane.queryByRole("textbox", { name: "Reply body" }) === null, "the reply editor closes", 32);
  expect({
    laterDisabled: (await filingControls(pane)).later.disabled,
    sending: saysCopyIsPending(reading),
  }).toEqual({ laterDisabled: true, sending: true });
}, 20_000);

it("keeps the sending Search reader held when it reloads before the mailbox copy", async () => {
  const source = message("source", { subject: "Kiln delivery", threadId: "shared", unread: false });
  const address = "#/search/m/source?q=kiln";
  const before = await mountShell(address, [source]);
  const reading = await within(before.el).findByRole("region", { name: "Open message" });
  const pane = within(reading);
  await press(pane.getByRole("button", { name: "Reply" }), "Reply");
  const editor = await pane.findByRole("textbox", { name: "Reply body" });
  await act(async () => { typeInto(editor, "The clay is ready."); });
  const send = pane.getByRole("button", { name: "Send" });
  await waitFor(() => send.getAttribute("aria-disabled") !== "true", "Send is ready", 32);
  Object.assign(before.sentCopy, { providerMessageId: "<confirmed-copy>" });
  await press(send, "Send");
  await waitFor(() => pane.queryByRole("textbox", { name: "Reply body" }) === null, "the editor closes", 32);
  await waitFor(() => saysCopyIsPending(reading), "the sending reader is held", 32);
  expect((await filingControls(pane)).park.disabled).toBe(true);
  await act(async () => { await before.engine.syncOnce(); });
  const remote: SyncChange[] = [];
  const after = new OhmailEngine({
    store: before.store,
    now: () => NOW,
    adapter: {
      sync: async () => ({
        changes: { creates: remote.splice(0), updates: [], moves: [], deletes: [] },
        cursor: "after-reload", hasMore: false, serverTime: NOW.toISOString(),
      }),
      mutate: async () => ({ changes: [], seq: null }),
      fetchBody: async () => null,
      withdrawSend: async () => ({ outcome: "unsupported" }),
    },
  });
  try {
    await unmountAll();
    before.engine.dispose();
    stubDom();
    await after.hydrate();
    const view = mountSeat(after, { first: address });
    const next = within(await within(view.container).findByRole("region", { name: "Open message" }));
    const pending = await filingControls(next);
    expect({
      parkDisabled: pending.park.disabled,
      laterDisabled: pending.later.disabled,
      sending: next.queryByText("Sending…") !== null,
    }).toEqual({ parkDisabled: true, laterDisabled: true, sending: true });
    await press(next.getByRole("button", { name: "Later, Park, Resurface" }), "close Later");
    const copy = message("mailbox-copy", {
      folder: "Sent" as EngineMessage["folder"],
      messageIdHeader: "<confirmed-copy>",
      subject: "Re: Kiln delivery",
    });
    remote.push({
      type: "message", op: "create", id: copy.id, entity: copy, seq: before.store.maxSeq() + 1, updatedAt: copy.updatedAt,
    });
    await act(async () => { await after.syncOnce(); });
    const ready = await filingControls(next);
    await waitFor(() => !ready.park.disabled, "Park restored on the original", 32);
    expect(ready.later.disabled).toBe(false);
    expect(next.queryByText("Sending…")).toBeNull();
    expect(view.address.read()).toBe(address);
    expect(next.getByRole("heading", { name: source.subject })).toBeTruthy();
  } finally {
    before.engine.dispose();
    after.dispose();
  }
}, 20_000);

it.each(["t", "m"])("holds Park and Later when a conversation reply targets another member (%s)", async (scope) => {
  const source = message("source", { subject: "Kiln delivery", threadId: "shared", unread: false });
  const latest = message("latest", {
    subject: "Re: Kiln delivery", threadId: "shared", unread: false,
    date: new Date(Date.parse(source.date!) + 1000).toISOString(),
  });
  const s = await mountShell(`#/ohbox/${scope}/source`, [source, latest]);
  const reading = await within(s.el).findByRole("region", { name: "Open message" });
  const pane = within(reading);
  await press(pane.getByRole("button", { name: "Reply" }), "Reply");
  const editor = await pane.findByRole("textbox", { name: "Reply body" });
  await act(async () => {
    typeInto(editor, "The clay is ready.");
  });
  const send = pane.getByRole("button", { name: "Send" });
  await waitFor(() => send.getAttribute("aria-disabled") !== "true", "Send is ready");
  Object.assign(s.sentCopy, { providerMessageId: "<confirmed-copy>" });
  await press(send, "Send");
  await waitFor(
    () =>
      s.engine
        .read()
        .list<{ local?: boolean }>("message")
        .some((m) => m.local === true),
    "the confirmed provisional Sent row",
  );
  await waitFor(
    () => pane.queryByRole("textbox", { name: "Reply body" }) === null,
    "the reply editor closes",
  );
  const { park, later } = await filingControls(pane);
  const snapshot = {
    parkDisabled: park.disabled,
    laterDisabled: later.disabled,
    sending: saysCopyIsPending(reading),
  };
  expect(s.sent.find((m) => m.kind === "mail_send")).toMatchObject({ inReplyTo: latest.id });
  await press(park, "Park");
  expect({
    ...snapshot,
    writes: s.sent.flatMap((m) => (m.kind === "triage_set" ? [m.messageId] : [])),
  }).toEqual({ parkDisabled: true, laterDisabled: true, sending: true, writes: [] });
}, 20_000);

it("windows device results and announces the size of the matching group", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  const letters = Array.from({ length: 100 }, (_, i) =>
    message("ceramic-" + i, { subject: "Ceramic vessel " + i, threadId: null }),
  );
  await mountShell("#/search", letters);
  const field = await screen.findByRole("textbox", { name: "Search" });
  await act(async () => { fireEvent.change(field, { target: { value: "ceramic" } }); });
  await waitFor(() => document.querySelector("[data-hit]") !== null, "the device results");
  const rows = document.querySelectorAll("[data-hit]");
  expect(rows.length).toBeLessThan(40);
  expect(Number(rows[0]?.getAttribute("aria-setsize"))).toBeGreaterThan(rows.length);
  expect(rows[0]?.getAttribute("aria-posinset")).toBe("1");
});
