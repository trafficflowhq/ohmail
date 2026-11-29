/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  IndexedDbMirrorStore, MutationRejectedError, OhmailEngine, OUTBOX_TYPE, deleteIntentKey,
  type EngineAdapter, type EngineLocks,
} from "@ohmail/client-engine";
import type { EngineDraft, EngineMessage, EngineMutation } from "@ohmail/wire";
import { armDeleteIntent, takeDeleteIntents } from "@ohmail/app-logic/press/delete-intents";
import { useShellDispatch } from "@ohmail/app-logic/press/shell-dispatch";
import { presentedOver } from "../../../packages/app-logic/src/reading/presented-mirror";
import { msg } from "./_view-shell";

const scope = "pending-mail";
const target = { id: "the-letter", mailboxId: "mb1" };
const letter = msg(target.id, { unread: true });
const words = "I can come on Friday.";
const draft: EngineDraft = {
  id: "the-draft", mailboxId: target.mailboxId, threadId: null, inReplyToMessageId: null,
  subject: "The appointment", body: words, to: [letter.from], cc: [], bcc: [],
  status: "draft", rationale: null, createdAt: letter.date!, updatedAt: letter.updatedAt,
};
const inbox = "Inbox";
const receipts = "ohmail/Receipts";

type PendingAct = "trash" | "file" | "park" | "read" | "send";
type Visible = {
  interrupted: string;
  reload: string;
  refused: string;
  reopen: string;
  secondWindow: { original: string; opened: string; requests: number; undo?: boolean };
};

const table: { act: PendingAct; mutation?: EngineMutation; visible: Visible }[] = [
  {
    act: "trash",
    visible: {
      interrupted: "hidden", reload: inbox, refused: inbox, reopen: inbox,
      // The only departure from the upstream control is that opening while Undo is live sends no DELETE.
      secondWindow: { original: "hidden", opened: inbox, requests: 0, undo: true },
    },
  },
  {
    act: "file", mutation: { kind: "move", messageId: target.id, folder: receipts },
    visible: {
      interrupted: receipts, reload: receipts, refused: inbox, reopen: inbox,
      secondWindow: { original: receipts, opened: receipts, requests: 0 },
    },
  },
  {
    act: "park", mutation: { kind: "triage_set", messageId: target.id, state: "set_aside" },
    visible: {
      interrupted: "Parked", reload: "Parked", refused: inbox, reopen: inbox,
      secondWindow: { original: "Parked", opened: "Parked", requests: 0 },
    },
  },
  {
    act: "read", mutation: { kind: "mark_seen", messageIds: [target.id], unread: false },
    visible: {
      interrupted: "read", reload: "read", refused: "unread", reopen: "unread",
      secondWindow: { original: "read", opened: "read", requests: 0 },
    },
  },
  {
    act: "send",
    mutation: {
      kind: "mail_send", inReplyTo: null, draftId: draft.id, mailboxId: target.mailboxId,
      subject: draft.subject, body: words, to: draft.to, cc: [], bcc: [],
    },
    visible: {
      interrupted: "waiting to send", reload: "waiting to send", refused: words, reopen: words,
      secondWindow: { original: "waiting to send", opened: "waiting to send", requests: 0 },
    },
  },
];

const opened: (() => void)[] = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterEach(() => {
  for (const close of opened.splice(0).reverse()) close();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function lockRegistry(): EngineLocks {
  const held = new Set<string>();
  return {
    async request(name, _opts, granted) {
      held.add(name);
      try { return await granted({ name }); }
      finally { held.delete(name); }
    },
    async query() { return { held: [...held].map((name) => ({ name })) }; },
  };
}

const settled = () => act(async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
});

async function scene(locks: EngineLocks | null = null) {
  const factory = new IDBFactory();
  const store = new IndexedDbMirrorStore({ owner: scope, factory, notices: () => null });
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: letter.id, seq: 1, updatedAt: letter.updatedAt, entity: letter },
    { type: "draft", op: "create", id: draft.id, seq: 2, updatedAt: draft.updatedAt, entity: draft },
  ]);
  store.close();
  const calls: string[] = [];
  let now = new Date();
  let refusal = new MutationRejectedError("connection interrupted", { code: "network", retryable: true });
  const adapter: EngineAdapter = {
    async mutate(_mutation, { idempotencyKey }) {
      calls.push(idempotencyKey);
      throw refusal;
    },
    async sync() {
      return { cursor: "2", hasMore: false, serverTime: now.toISOString(), changes: { creates: [], updates: [], moves: [], deletes: [] } };
    },
    async fetchBody() { return null; },
    async withdrawSend() { return { outcome: "unsupported" }; },
  };
  return {
    calls,
    refuse() {
      now = new Date(now.getTime() + 60_000);
      refusal = new MutationRejectedError("mailbox refused this act", { status: 422, code: "validation_failed" });
    },
    async open() {
      const mirror = new IndexedDbMirrorStore({ owner: scope, factory, notices: () => null });
      const engine = new OhmailEngine({ adapter, store: mirror, now: () => now, locks });
      await engine.hydrate();
      const toast = vi.fn();
      const mounted = renderHook(() => useShellDispatch({
        engine, reader: engine.read(), scope, demo: false, toast,
        t: (key) => key, placeLabel: (place) => place, refreshFacts: () => {},
      }));
      mounted.result.current.rosterRef.current = { kind: "absent" };
      let active = true;
      const close = () => {
        if (!active) return;
        active = false;
        mounted.unmount();
        engine.dispose();
        mirror.close();
      };
      opened.push(close);
      return { engine, mirror, mounted, toast, close };
    },
  };
}

type Tab = Awaited<ReturnType<Awaited<ReturnType<typeof scene>>["open"]>>;
function visible(tab: Tab, action: PendingAct) {
  const seam = tab.mounted.result.current;
  const view = presentedOver(tab.engine.read(), null, seam.deleting.held, seam.routing.places);
  if (action === "send") {
    return tab.engine.waitingSends().length > 0
      ? "waiting to send"
      : view.get<EngineDraft>("draft", draft.id)?.body ?? "no draft";
  }
  const row = view.get<EngineMessage>("message", letter.id);
  if (!row) return "hidden";
  if (action === "read") return row.unread ? "unread" : "read";
  if (row.triage?.state === "set_aside") return "Parked";
  return row.folder === "INBOX" ? inbox : row.folder;
}

const journal = () => takeDeleteIntents(Date.now(), scope);

it.each(table)("keeps the upstream visible outcome for $act", async ({ act: action, mutation, visible: expected }) => {
  const browser = await scene();
  const first = await browser.open();
  let key: string;
  let secondWindow: Visible["secondWindow"];
  const actual = {} as Visible;
  if (mutation) {
    const receipt = await first.engine.mutate(mutation);
    expect(receipt.status).toBe("queued");
    key = receipt.key;
    expect(first.mirror.entries(OUTBOX_TYPE)).toHaveLength(1);
    actual.interrupted = visible(first, action);
    const before = browser.calls.length;
    const another = await browser.open();
    await settled();
    secondWindow = { original: visible(first, action), opened: visible(another, action), requests: browser.calls.length - before };
    another.close();
  } else {
    // This interruption leaves the journal but takes down the renderer before its outbox write.
    await act(async () => { expect(first.mounted.result.current.deleting.remove(target)).toBe(true); });
    actual.interrupted = visible(first, action);
    const [press] = journal();
    expect(press?.messageIds).toEqual([letter.id]);
    // Retire the live test hook without flushing. Reconstruct the journal-only disk at the cut.
    await act(async () => { expect(first.mounted.result.current.runArmedUndo()).toBe(true); });
    first.close();
    expect(armDeleteIntent({ id: press!.id, messageIds: [letter.id], at: Date.now() }, scope)).toBe("stored");
    key = deleteIntentKey(press!.id, letter.id);
  }
  first.close();
  browser.refuse();
  const reloaded = await browser.open();
  actual.reload = visible(reloaded, action);
  if (mutation) {
    await act(async () => { await reloaded.engine.syncOnce(); });
    expect(reloaded.mirror.entries(OUTBOX_TYPE)).toHaveLength(0);
  } else {
    await waitFor(() => expect(reloaded.toast).toHaveBeenCalledWith("ohbox.deleteReplayFailed", undefined), { timeout: 6_000 });
    expect(journal().map((row) => deleteIntentKey(row.id, letter.id))).toEqual([key]);
  }
  expect(browser.calls.at(-1)).toBe(key);
  actual.refused = visible(reloaded, action);
  reloaded.close();
  const returned = await browser.open();
  if (!mutation) {
    await waitFor(() => expect(returned.toast).toHaveBeenCalledWith("ohbox.deleteReplayFailed", undefined), { timeout: 6_000 });
    expect(journal().map((row) => deleteIntentKey(row.id, letter.id))).toEqual([key]);
  }
  actual.reopen = visible(returned, action);
  returned.close();

  if (action === "trash") {
    window.localStorage.clear();
    const live = await scene(lockRegistry());
    const owner = await live.open();
    await act(async () => { expect(owner.mounted.result.current.deleting.remove(target)).toBe(true); });
    const sibling = await live.open();
    await settled();
    const original = visible(owner, action);
    const other = visible(sibling, action);
    let undo = false;
    await act(async () => { undo = owner.mounted.result.current.runArmedUndo(); });
    secondWindow = {
      original, opened: other, requests: live.calls.length, undo,
    };
    expect(visible(owner, action)).toBe(inbox);
    sibling.close();
  }

  actual.secondWindow = secondWindow!;
  expect(actual).toEqual(expected);
}, 20_000);
