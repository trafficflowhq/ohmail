/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { eq } from "drizzle-orm";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it } from "vitest";
import { drafts, folderState, messages as letters } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { HttpAdapter, MemoryMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import { writeBootCache } from "@ohmail/app-logic/session/boot-cache";
import { createSyncGate, registerSyncGate } from "@ohmail/app-logic/session/sync-scheduler";
import { FIXED_NOW, makeDeps, seedBody, seedMailbox, seedMessage, seedSession, seedThread } from "../../../packages/api/test/helpers.js";
import messages from "../messages/en.json";
import { stubDom } from "./_draft-shell";
import { withNodeBlobs } from "./fixtures/node-blobs";
import { editorOf } from "./fixtures/rich-editor-driver";

/**
 * WHOM A REPLY NAMES IS WHOM IT REACHES: its head, the saved draft and what the mail server is handed are the same
 * people, whatever this browser knows of the account's own addresses. The mailboxes may have answered or not, the
 * browser may remember the addresses, some of them or none, and one can have been removed since. Run through the
 * shipped shell over the real API.
 */
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const OWNER = "acct-own";
const ME = "me@lichtgrat.example", OLD = "old@lichtgrat.example";
const ANNA = "anna@post.example", BEN = "ben@post.example", LENA = "lena@atelier.example";
const NAMES: Record<string, string> = { [ME]: "Mia", [OLD]: "Olga", [ANNA]: "Anna", [BEN]: "Ben", [LENA]: "Lena" };
const person = (address: string) => ({ name: NAMES[address]!, address });
/** The people of a line, by address: a row keeps objects, the port takes either. */
const reached = (...lines: unknown[]): string[] =>
  lines.flat().filter(Boolean).map((p) => (typeof p === "string" ? p : (p as { address: string }).address)).sort();

interface State {
  name: string; from?: string; to: string[]; cc?: string[]; all?: boolean; sent?: boolean;
  /** The mailboxes' answer: absent, this browser still waits for it. */
  answered?: "one" | "one removed" | "second in capitals";
  /** The own addresses this browser remembers from last time. */
  remembers?: string[];
  reaches: string[];
}
const STATES: State[] = [
  { name: "one's own letter, nothing known yet", sent: true, to: [LENA], reaches: [LENA] },
  { name: "one's own letter, the address remembered", sent: true, to: [LENA], remembers: [ME], reaches: [LENA] },
  { name: "one's own letter, only another address remembered", sent: true, to: [LENA], remembers: ["first@lichtgrat.example"], reaches: [LENA] },
  { name: "one's own letter from an address since removed", sent: true, from: OLD, to: [LENA], answered: "one removed", reaches: [LENA] },
  { name: "one's own letter from a mailbox spelled in capitals", sent: true, from: "second@lichtgrat.example", to: [LENA, ME], answered: "second in capitals", reaches: [LENA] },
  { name: "one's own letter to two, all, nothing known yet", sent: true, to: [LENA], cc: [BEN], all: true, reaches: [BEN, LENA] },
  { name: "all, nothing known yet", from: ANNA, to: [ME, BEN], all: true, reaches: [ANNA, BEN, ME] },
  { name: "all, the address remembered", from: ANNA, to: [ME, BEN], all: true, remembers: [ME], reaches: [ANNA, BEN] },
  { name: "all, the mailboxes answered", from: ANNA, to: [ME, BEN], all: true, answered: "one", reaches: [ANNA, BEN] },
  { name: "all, one of the people an address since removed", from: ANNA, to: [ME, OLD, BEN], all: true, answered: "one removed", reaches: [ANNA, BEN, OLD] },
];
let root: Root;
let container: HTMLElement;

async function waitFor(seen: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await seen())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  }
}
const open = () => within(container).queryByRole("region", { name: "Open message" });
const words = () => open() && within(open()!).queryByRole("textbox", { name: "Reply body" });

beforeEach(() => {
  window.localStorage.clear();
  stubDom();
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = "";
});

it.each(STATES)("the head, the draft and the letter sent name the same people: $name", async (state) => {
  const { from = ME, to, cc = [], reaches } = state;
  const handed: OutboundMessage[] = [];
  const sendAdapter: OpenSendAdapter = async () => ({
    async send(m: OutboundMessage) { handed.push(m); return { providerMessageId: m.messageId ?? "<none>" }; },
    async messageInSent() { return false; },
    async close() { /* nothing */ },
  });
  const { db, deps } = await withNodeBlobs(() => makeDeps(FIXED_NOW, {}, { sendAdapter }));
  const session = await seedSession(db, { now: FIXED_NOW });
  const { accountId } = session;
  const mailboxId = await seedMailbox(db, { accountId, address: ME });
  const threadId = await seedThread(db, { accountId, subject: "Plans", lastMessageAt: FIXED_NOW });
  const { id } = await seedMessage(db, { accountId, mailboxId, threadId, subject: "Plans", fromAddress: from, date: FIXED_NOW, unread: false, folder: "INBOX" });
  await seedBody(db, { messageId: id, text: "Shall we meet?" });
  const folder = state.sent ? "Sent" : "INBOX";
  await db.update(letters).set({ toAddresses: to.map(person), ccAddresses: cc.map(person), nativeLocator: { folder, ref: "1:1" } }).where(eq(letters.id, id));
  await db.update(folderState).set({ desiredFolder: folder, observedFolder: folder }).where(eq(folderState.messageId, id));

  const app = createApp(apiRoutes);
  const fetch: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${session.token}`);
    return app.handle(new Request(url, { ...init, headers }), { ...(deps as ApiDeps), session: null, idempotency: null });
  };
  const store = new MemoryMirrorStore();
  await store.load();
  const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch }), store });
  // The account this browser is signed in to, whose addresses it may remember.
  const gate = createSyncGate(OWNER);
  registerSyncGate(engine, new Proxy(gate, { get: (g, k) => (k === "owner" ? OWNER : k === "identity" ? () => "holds" : Reflect.get(g, k)) }));
  if (state.remembers) writeBootCache("own-addresses", OWNER, state.remembers);
  const mine = {
    id: mailboxId, address: ME, status: "connected", errorCode: null, disabledReason: null,
    syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: FIXED_NOW.toISOString(), createdAt: FIXED_NOW.toISOString(),
    organizerRole: "organizer", organizedBy: null, organizeConsentedAt: FIXED_NOW.toISOString(),
  } as MailboxFacts;
  const facts = [mine];
  if (state.answered === "one removed") facts.push({ ...mine, id: "00000000-0000-4000-8000-0000000000aa", address: OLD, status: "disabled", disabledReason: "removed", addressIsOwn: false } as MailboxFacts);
  if (state.answered === "second in capitals") facts.push({ ...mine, id: "00000000-0000-4000-8000-0000000000bb", address: "Second@Lichtgrat.example" });
  const mailboxFacts = () => (state.answered ? Promise.resolve(facts) : new Promise<never>(() => {}));
  const { MailShell } = await import("./_mail-shell.js");
  const { ThemeProvider, ToastHost } = await import("@ohmail/ui");
  window.location.hash = state.sent ? `#/history/m/${id}` : `#/address/${encodeURIComponent(from)}/m/${id}`;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale: "en", messages, timeZone: "UTC", children:
      h(ThemeProvider, { storageKey: null, children: h(ToastHost, { children: h(MailShell as never, { demo: false, engine, mailboxFacts } as never) }) }) }));
  });

  await waitFor(() => (open()?.textContent ?? "").includes("Shall we meet?"), "the letter");
  if (state.all) {
    const more = () => within(open()!).queryAllByRole("button", { name: /more/i }).at(-1);
    await waitFor(() => more() !== undefined, "the letter's menu");
    await act(async () => { more()!.click(); });
    await act(async () => { within(document.body).getByRole("menuitem", { name: /^Reply all/ }).click(); });
  } else await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true })); });
  await waitFor(() => words() !== null, "the reply");
  await act(async () => { editorOf(words()!).commands.setContent("<p>Or on Friday?</p>"); });
  await waitFor(async () => (await db.select().from(drafts)).length === 1, "the saved draft");
  const head = open()!.querySelector("[data-line='folded']")?.textContent ?? "";
  const named = Object.keys(NAMES).filter((a) => head.includes(NAMES[a]!) || head.includes(a));
  const [draft] = await db.select().from(drafts);
  await act(async () => { within(open()!).getByRole("button", { name: "Send" }).click(); });
  await waitFor(() => handed.length === 1, "the letter handed to the mail server");
  expect({ head: named.sort(), draft: reached(draft!.to, draft!.cc), sent: reached(handed[0]!.to, handed[0]!.cc) })
    .toEqual({ head: reaches, draft: reaches, sent: reaches });
}, 120_000);

it.each([ME, ANNA])("keeps the local reply audience across a rule change for %s", async (from) => {
  const { vi } = await import("vitest");
  const rules = await import("@ohmail/app-logic/writing/compose-from");
  const { readReplyMeta, replyDraftKey, replyMetaKey } = await import("@ohmail/app-logic/writing/mail-send");
  const desk = "desk@post.example", visitor = "visitor@post.example";
  const writes: Parameters<HttpAdapter["mutate"]>[0][] = [];
  const handed: OutboundMessage[] = [];
  const sendAdapter: OpenSendAdapter = async () => ({
    async send(m: OutboundMessage) { handed.push(m); return { providerMessageId: m.messageId ?? "<none>" }; },
    async messageInSent() { return false; },
    async close() { /* nothing */ },
  });
  const { db, deps } = await withNodeBlobs(() => makeDeps(FIXED_NOW, {}, { sendAdapter }));
  const session = await seedSession(db, { now: FIXED_NOW });
  const { accountId } = session;
  const mailboxId = await seedMailbox(db, { accountId, address: ME });
  const threadId = await seedThread(db, { accountId, subject: "Plans", lastMessageAt: FIXED_NOW });
  const { id } = await seedMessage(db, { accountId, mailboxId, threadId, subject: "Plans", fromAddress: from, date: FIXED_NOW, unread: false, folder: "INBOX" });
  await seedBody(db, { messageId: id, text: "Shall we meet?", headers: { from: [from], "reply-to": [visitor] } });
  await db.update(letters).set({ toAddresses: [person(ME), { name: null, address: desk }], authVerdict: "pass" }).where(eq(letters.id, id));
  const app = createApp(apiRoutes);
  const fetch: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${session.token}`);
    return app.handle(new Request(url, { ...init, headers }), { ...(deps as ApiDeps), session: null, idempotency: null });
  };
  const mount = async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const adapter = new HttpAdapter({ baseUrl: "http://localhost", fetch });
    const mutate = adapter.mutate.bind(adapter);
    adapter.mutate = (m, opts) => {
      if (m.kind === "draft_save" || m.kind === "mail_send") writes.push(m);
      return mutate(m, opts);
    };
    const engine = new OhmailEngine({ adapter, store });
    // The account this browser is signed in to, whose addresses it may remember.
    const gate = createSyncGate(OWNER);
    registerSyncGate(engine, new Proxy(gate, { get: (g, k) => (k === "owner" ? OWNER : k === "identity" ? () => "holds" : Reflect.get(g, k)) }));
    const mine = {
      id: mailboxId, address: ME, status: "connected", errorCode: null, disabledReason: null,
      syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: FIXED_NOW.toISOString(), createdAt: FIXED_NOW.toISOString(),
      organizerRole: "organizer", organizedBy: null, organizeConsentedAt: FIXED_NOW.toISOString(),
    } as MailboxFacts;
    const mailboxFacts = async () => [mine];
    const { MailShell } = await import("./_mail-shell.js");
    const { ThemeProvider, ToastHost } = await import("@ohmail/ui");
    window.location.hash = `#/address/${encodeURIComponent(from)}/m/${id}`;
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: "en", messages, timeZone: "UTC", children:
        h(ThemeProvider, { storageKey: null, children: h(ToastHost, { children: h(MailShell as never, { demo: false, scope: OWNER, engine, mailboxFacts } as never) }) }) }));
    });

    await waitFor(() => (open()?.textContent ?? "").includes("Shall we meet?"), "the letter");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true })); });
    await waitFor(() => words() !== null, "the reply");
    return engine;
  };
  // Only the first session uses the old choice. Both sessions store and read through the shipped shell.
  const oldTo = [{ name: null, address: desk }];
  const oldPlain = vi.spyOn(rules, "replyRecipients").mockReturnValue(oldTo);
  const oldPlan = vi.spyOn(rules, "replyEnvelopePlan").mockReturnValue({
    to: oldTo, cc: null, bcc: null, invalid: { to: [], cc: [], bcc: [] },
  });
  const note = "For Desk alone.";
  const keys = [replyDraftKey(id, OWNER), replyMetaKey(id, OWNER)];
  const folded = () => open()!.querySelector("[data-line='folded']")?.textContent ?? "";
  const lines = (m: { to?: unknown; cc?: unknown; bcc?: unknown }) => [reached(m.to), reached(m.cc), reached(m.bcc)];
  const expected = [[desk], [], []];
  let writtenHead = "";
  try {
    await mount();
    writtenHead = folded();
    expect(writtenHead).toContain(desk);
    expect(writtenHead).not.toContain(visitor);
    await act(async () => { editorOf(words()!).commands.setContent("<p>" + note + "</p>"); });
    expect(lines(readReplyMeta(id, OWNER).envelope!)).toEqual(expected);
    expect(await db.select().from(drafts)).toHaveLength(0);
    expect(writes).toEqual([]);
  } finally {
    oldPlain.mockRestore();
    oldPlan.mockRestore();
  }
  const saved = keys.map((k) => localStorage.getItem(k)!);
  expect(saved[0]).toContain(note);
  await act(async () => { root.unmount(); });
  container.remove();
  localStorage.clear();
  keys.forEach((k, i) => localStorage.setItem(k, saved[i]!));
  const engine = await mount();
  const parent = engine.read().get<import("@ohmail/wire").EngineMessage>("message", id)!;
  expect(parent.authVerdict).toBe("pass");
  expect(reached(parent.replyTo)).toEqual([visitor]);
  expect(words()!.textContent).toContain(note);
  const head = folded();
  const local = lines(readReplyMeta(id, OWNER).envelope!);
  await act(async () => { within(open()!).getByRole("button", { name: "Send" }).click(); });
  await waitFor(() => handed.length === 1, "the captured submission");
  const press = writes.find((m) => m.kind === "mail_send")!;
  expect(press.body).toContain(note);
  expect(handed[0]!.text).toContain(note);
  expect({ head, local, press: lines(press), sent: lines(handed[0]!) })
    .toEqual({ head: writtenHead, local: expected, press: expected, sent: expected });
}, 120_000);
