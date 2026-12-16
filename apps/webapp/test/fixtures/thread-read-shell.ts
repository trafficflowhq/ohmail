/**
 * A CONVERSATION IN THE SHIPPED SHELL, with the read wire recorded — the harness the thread-read
 * guards share (`conversation-read-slot`, `conversation-seen-on-scroll-runaway`). One page of mail
 * is served until the first read is written (later drains are empty, so a stale echo cannot undo it),
 * every `PATCH /messages` body is kept, and the server refuses what a real one refuses: more than
 * 200 ids (413) and an id it does not hold (404). `arriveLater` hands one later drain a reply.
 */
import { expect, vi } from "vitest";
import { flushSync } from "react-dom";
import { ISO, act, answerStoreWith, answerSyncWith, liveAccountResponse, mailbox, mountShell, tick } from "./live-walk-shell.js";
import { resetResumeLaneForTests } from "@ohmail/app-logic/session/resume-lane";
import { readSlot as seatedReadSlot, reportPress, reportSays } from "../ohbox/_finders.js";

export const ME = "walker@example.invalid";
export const LENA = { name: "Lena", address: "lena@example.invalid" };
let seq = 0;

const create = (type: string, id: string, entity: Record<string, unknown>) => ({
  type, op: "create", id, seq: ++seq, updatedAt: ISO, entity,
});
/** A message of thread T (or `over.threadId`), minute `n` after 08:00 on 2026-08-03. */
export const msg = (id: string, n: number, over: Record<string, unknown> = {}) => {
  const at = new Date(Date.UTC(2026, 7, 3, 8, n)).toISOString();
  return create("message", id, {
    id, accountId: "acct_live_1", mailboxId: "mb_1", threadId: "T", messageIdHeader: null,
    subject: "Q3 plan", from: LENA, to: [{ name: null, address: ME }], cc: [], date: at, arrivedAt: at, sortAt: at,
    folder: "INBOX", snippet: `the words of ${id}`, unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: {}, triage: null, labels: [], remoteContent: "none", updatedAt: ISO, ...over,
  });
};
export const pinOf = (id: string) => {
  const pin = { id: `ms_${id}`, messageId: id, state: "resurfaced", bubbleUpAt: null, setAt: ISO, updatedAt: ISO };
  return { pin, row: create("message_state", `ms_${id}`, pin) };
};
const consent = (address: string) => create("rule", `rule_${address}`, {
  id: `rule_${address}`, kind: "sender", match: address, destination: "INBOX", priority: 0,
  provenance: "seeded-from-sent", enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: ISO, updatedAt: ISO,
});
const thread = (tid: string, ids: string[]) => create("thread", tid, {
  id: tid, accountId: "acct_live_1", rootMessageIdHeader: null, subject: "Q3 plan", messageIds: ids,
  lastMessageAt: ISO, participants: [], updatedAt: ISO,
});
const json = (body: unknown, status = 200): Response =>
  liveAccountResponse(Response.json(body, { status }));

export type ReadPatch = { ids: string[]; unread: boolean; via?: string };
/** Every `PATCH /messages` the engine sent, in order. */
export let patches: ReadPatch[] = [];
/** An id the server does not hold: a PATCH naming it answers 404. */
let staleId: string | null = null;
export const serverLacks = (id: string | null): void => { staleId = id; };

export const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick(50); };

/** What the next drain after the first read serves, once: a reply synced into an open conversation. */
let later: unknown[] = [];
export const arriveLater = (messages: unknown[], threadIds: string[], tid = "T"): void => {
  later = [...messages, thread(tid, threadIds)];
};
const takeLater = (): unknown[] => {
  const out = later;
  later = [];
  return out;
};

/**
 * Serve `messages` (thread T, consented sender) once, record the read wire, mount the shell.
 * `threadIds` gives a thread the server's own length, past the members served.
 */
export async function mountThread(
  messages: unknown[],
  opts: { threadIds?: Record<string, number>; bodies?: Parameters<typeof answerStoreWith>[1]; webContactScreening?: boolean } = {},
): Promise<HTMLElement> {
  resetResumeLaneForTests();
  seq = 0;
  patches = [];
  staleId = null;
  later = [];
  const byThread = new Map<string, string[]>();
  for (const m of messages as Array<{ type: string; id: string; entity: { threadId?: string } }>) {
    if (m.type !== "message") continue;
    const tid = m.entity.threadId ?? "T";
    byThread.set(tid, [...(byThread.get(tid) ?? []), m.id]);
  }
  const padded = (tid: string, ids: string[]): string[] =>
    [...ids, ...Array.from({ length: Math.max(0, (opts.threadIds?.[tid] ?? 0) - ids.length) }, (_, i) => `${tid}-elsewhere-${i}`)];
  const creates = [consent(LENA.address), ...messages, ...[...byThread].map(([tid, ids]) => thread(tid, padded(tid, ids)))];
  // Every message's body, so a panel is final (`data-body-ready`) and the read rule may read it.
  answerStoreWith([], {
    ...Object.fromEntries([...byThread.values()].flat().map((id) => [id, `the words of ${id}`])),
    ...opts.bodies,
  });
  // The page stands until the client writes its first read; after that the drains are empty.
  let served = 0;
  answerSyncWith(() => json({
    changes: { creates: patches.length === 0 ? creates : takeLater(), updates: [], moves: [], deletes: [] },
    cursor: `c${seq}-${++served}`, hasMore: false, serverTime: ISO,
  }));
  const base = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    if ((init?.method ?? "GET").toUpperCase() === "PATCH" && /\/messages(\?|$)/.test(String(input))) {
      const body = JSON.parse(String(init!.body)) as ReadPatch;
      patches.push(body);
      if (body.ids.length > 200) return json({ error: "too_many_ids" }, 413);
      if (staleId !== null && body.ids.includes(staleId)) return json({ error: "not_found" }, 404);
      return json({});
    }
    return base(input as RequestInfo, init);
  }) as unknown as typeof globalThis.fetch;
  const host = await mountShell([mailbox({ id: "mb_1", address: ME, lastSyncAt: ISO, organizerChecked: opts.webContactScreening })], {
    webContactScreening: opts.webContactScreening,
  });
  await settle();
  return host;
}

export const click = async (el: Element | null | undefined, what: string): Promise<void> => {
  expect(el, `nothing to click: ${what}`).toBeTruthy();
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  await settle();
};
export const key = async (k: string, init: KeyboardEventInit = {}): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });
  await settle();
};
/**
 * A person's key as a browser dispatches it: React renders the key map's update, and runs a sync
 * commit's effects, in the microtask checkpoint after the key map's document listener, before the
 * same key reaches the window. `key` dispatches inside one act(), where nothing runs in between.
 */
export const keyAsBrowser = async (k: string, init: KeyboardEventInit = {}): Promise<void> => {
  const checkpoint = (): void => { flushSync(() => {}); };
  document.addEventListener("keydown", checkpoint); // after the key map's own
  try {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
    });
  } finally {
    document.removeEventListener("keydown", checkpoint);
  }
  await settle();
};
/** The conversation's one Ohbox row. */
export const theRow = (host: HTMLElement): HTMLElement | null =>
  host.querySelector<HTMLElement>('[role=list] :is(.row, .oh-row[data-listing])');
/** A row press, as a person makes it: one click opens the conversation on its newest (a second stays there). */
export const openTheRow = async (host: HTMLElement): Promise<void> => {
  await click(theRow(host), "the conversation's row");
};
/**
 * The read slot in `scope`: at the seated Ohbox the open letter's panel's (`scope` holds the reading column), at a
 * place of today's the bar's in the column or the sheet.
 */
export const readSlot = (scope: ParentNode): HTMLElement | null =>
  seatedReadSlot(scope) ?? scope.querySelector<HTMLElement>(".abar .abar-read");
/** What a verb's answer says: at a seated place the frame's report, at a place of today's the capsule. */
export const toastText = (): string =>
  [reportSays(), ...[...document.querySelectorAll<HTMLElement>(".toast")].map((t) => t.textContent ?? "")]
    .filter((t) => t !== "").join(" | ");
/** The Undo a verb's answer offers: the frame's report's at a seated place, the capsule's elsewhere. */
export const undoPress = (): HTMLElement | null =>
  reportPress() ?? document.querySelector<HTMLElement>(".toast .toast-act");
