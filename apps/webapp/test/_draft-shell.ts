/**
 * THE REAL SHELL OVER A MIRROR THAT HOLDS DRAFTS — the harness the reply-draft guards share.
 *
 * `AppShell` behind the Cloud providers, an engine over a `MemoryMirrorStore` whose adapter
 * applies each verb's own effects and records it, and an organizer roster so a send is allowed.
 * `refuseSend` answers a `mail_send` the way the route answers a send refused for good — the row
 * the send used or made named in `entityId`. jsdom gaps are stubbed at their narrowest.
 */
import type { EngineDraft, EngineMessage, EngineMutation, MutationOutcome } from "@ohmail/wire";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { vi } from "vitest";
import type { TodaysShellProps } from "./_mail-shell.js";
import {
  CursorExpiredError,
  IndexedDbMirrorStore,
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  mutationEffects,
  type EngineLocks,
  type MirrorStore,
  type SyncChange,
} from "@ohmail/client-engine";
import { sendFingerprint } from "@ohmail/client-engine/send-fingerprint";
import messages from "../messages/en.json";
import germanMessages from "../messages/de.json";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import type { GapLettersWire, OrganizerNoticeWire, ReaderEntry } from "@ohmail/app/host";
import { announceUpdate, resetUpdateStoreForTests } from "@ohmail/app-logic/doors/app-update";
import type { DraftReplyWire } from "@ohmail/app-logic/writing/draft-reply";
import type { ComposePrefill } from "@ohmail/app-logic/writing/compose";
import { settleEditor, settleFirstPaint } from "./_first-paint.js";
import { typeInto } from "./fixtures/rich-editor-driver";

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
export const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

export const NOW = new Date("2026-09-27T09:00:00.000Z");
const SENDER = "colleague@example.invalid";

export interface DraftShell {
  el: HTMLElement;
  engine: OhmailEngine;
  store: MirrorStore;
  /** Every verb this shell put on the wire, in order. */
  sent: EngineMutation[];
  setLocale: (locale: "en" | "de") => Promise<void>;
  /**
   * While on, a `mail_send` is refused and names the row it used or made — for good, or unverified.
   * `code`/`status` name the refusal (default `send_failed`, 409); `retryableFirst` answers that
   * many presses retryably first, as the route does while it re-arms a pre-SMTP failure; `saveFirst`:
   * the send's own save answers before each of those (its row takes the words, and the engine is told).
   */
  refuseSend: { on: boolean; unverified?: boolean; code?: string; status?: number; retryableFirst?: number; saveFirst?: boolean };
  /** While set, a `draft_save` waits on it before the server answers — a save still in the air. */
  saveGate: { wait: Promise<void> | null };
  /** Another device's acts, server-side: the next `/sync` drain carries and empties this. */
  remote: SyncChange[];
  /** While on, every verb is refused retryably — no signal — and waits on the outbox. */
  offline: { on: boolean };
  /** While set, a `mail_send` waits on it before the server answers — a send still on the wire. */
  sendGate: { wait: Promise<void> | null };
  /** Rows another device deleted on the server: a save or send naming one is answered 404. */
  serverGone: Set<string>;
  /**
   * A full resync: while `armed`, the next `/sync` answers 410; the re-bootstrap's first page holds
   * the rules and no drafts, with more to come, and its second waits on `gate`, then carries `remote`.
   */
  resync: { armed: boolean; gate: Promise<void> | null; phase: 0 | 1 | 2 };
  /** While on, a `draft_discard` is refused 409 `send_recorded`, as for a row with a send running. */
  refuseDiscard: { on: boolean };
  /** While on, a delivered `mail_send` leaves the row it named `sent`, as the route does: no longer in Drafts. */
  spendSentRow: { on: boolean };
  /** What `POST /sends/withdraw` answers a Cancel while online; `null` (the default) is a server that cannot be asked. */
  withdrawAnswer: { outcome: "withdrawn" | null };
  /**
   * While off (the default), the engine reports its outbox held, so every send waits in its editor —
   * the unhealthy path, today's behaviour, which the editor-line suites pin. On, a healthy press
   * leaves its editor and the sidebar's foot finishes it (`send-handoff.test.tsx`).
   */
  handOff: { on: boolean };
  /**
   * With `versions` mounted: each row's version on the server. A save or a send stating another
   * version is refused 409 `draft_changed`, as the route does, unless it restates the row's words.
   */
  versions: Map<string, string>;
  /** Another device saves `patch` into a row: the server's version moves; the next `/sync` carries it. */
  editElsewhere: (id: string, patch: Partial<EngineDraft>) => Promise<void>;
  /** While on, a `mail_send` is delivered and its answer lost; a later press under that key is answered from the reservation. */
  loseSendAnswer: { on: boolean };
  /** Rows whose saves the server refuses for good (400 `validation_failed`), as it refuses an edit it cannot take. */
  // A null entry also refuses a new draft made to preserve the edits.
  refuseSave: Set<string | null>;
  /** The host's mail-link seam: `open` hands the shell a parsed `mailto:`; `seeded` counts the shell's takes. */
  mailto: { open: (d: ComposePrefill) => Promise<void>; seeded: number };
  /** While on, `/sync` answers an empty page at the same cursor: this window's mirror learns nothing new. */
  syncHeld: { on: boolean };
  /** What a delivered `mail_send` says of its Sent copy; empty (the default) says nothing, as an older server. */
  sentCopy: Pick<MutationOutcome, "sentCopy" | "sentCopyReason" | "sentCopyUntil">;
}

let roots: Root[] = [];
let seq = 0;

/** jsdom does not implement the animation used while the frame's report leaves. */
export function stubAnimate(): void {
  if (!window.navigator.userAgent.includes("jsdom")) return;
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finished: Promise.resolve(),
  })) as unknown as Element["animate"];
}

export function stubDom(opts: { narrow?: boolean } = {}): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: opts.narrow === true && /max-width/.test(query), media: query,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {},
      onchange: null, dispatchEvent: () => false,
    }),
  });
  (globalThis as Record<string, unknown>).CSS = { escape: (s: string) => s };
  stubAnimate();
  const el = Element.prototype as unknown as Record<string, () => void>;
  el.scrollIntoView = () => {};
  el.scrollTo = () => {};
  (globalThis as Record<string, unknown>).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return []; }
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
}

export async function unmountAll(): Promise<void> {
  for (const root of roots) await act(() => { root.unmount(); });
  roots = [];
  resetUpdateStoreForTests();
  document.body.innerHTML = "";
  delete (globalThis as Record<string, unknown>).IntersectionObserver;
  delete (globalThis as Record<string, unknown>).CSS;
  vi.restoreAllMocks();
}

export const message = (id: string, over: Partial<EngineMessage> = {}): EngineMessage => ({
  id, accountId: "a1", mailboxId: "mb1", threadId: `t-${id}`, folder: "INBOX",
  subject: `Subject ${id}`, from: { address: SENDER, name: "The colleague" },
  to: [{ address: "me@example.invalid", name: "Me" }], cc: [],
  date: "2026-09-27T08:29:00.000Z", unread: false, snippet: `snippet of ${id}`,
  /* A letter's tags, as every mirror row carries them: the reader's head reads the list. */
  labels: [],
  updatedAt: "2026-09-27T08:29:00.000Z",
  ...over,
} as unknown as EngineMessage);

export const replyDraft = (id: string, parent: string, body: string): EngineDraft => ({
  id, mailboxId: "mb1", threadId: `t-${parent}`, inReplyToMessageId: parent,
  subject: `Re: Subject ${parent}`, body,
  to: [{ name: "The colleague", address: SENDER }], cc: [], bcc: [],
  rationale: null, status: "draft",
  createdAt: "2026-09-27T08:40:00.000Z", updatedAt: "2026-09-27T08:40:00.000Z",
} as unknown as EngineDraft);

export async function storeWith(messagesIn: EngineMessage[], drafts: EngineDraft[], s: MirrorStore = new MemoryMirrorStore()): Promise<MirrorStore> {
  await s.load();
  const changes: SyncChange[] = [];
  for (const m of messagesIn) {
    changes.push({ type: "message", op: "create", id: m.id, seq: ++seq, updatedAt: m.updatedAt, entity: m } as SyncChange);
  }
  // One rule for the sender, so the mail presents in the Ohbox rather than at the gate.
  changes.push({
    type: "rule", op: "create", id: "r-colleague", seq: ++seq, updatedAt: NOW.toISOString(),
    entity: {
      id: "r-colleague", kind: "sender", match: SENDER,
      destination: "INBOX", enabled: true, createdAt: "2026-09-01T00:00:00.000Z",
    },
  } as SyncChange);
  for (const d of drafts) {
    changes.push({ type: "draft", op: "create", id: d.id, seq: ++seq, updatedAt: d.updatedAt, entity: d } as SyncChange);
  }
  await s.applyChanges(changes);
  return s;
}

/**
 * ONE ACCOUNT'S DRAFTS ON A SERVER TWO DEVICES SHARE: rows, a change log, and the drafts and send
 * routes' answers. Device A is a mounted shell (`mountShell(..., { server })`), device B a headless
 * engine over the same server ({@link DraftServer.device}). A sent row's text is withheld from the log.
 */
export class DraftServer {
  rows = new Map<string, EngineDraft>();
  readonly delivered = new Map<string, { sentDraftId: string; sentDraftThrough: number }>();
  draftCreateAnswers = new Map<string, { id: string; revision: string | null } | null>();
  log: SyncChange[] = [];
  /**
   * The send route as HTTP answers it: the delivered row's id and seq, no changes. The row's `sent`
   * state then reaches a mirror only on its next `/sync`. Off: the answer carries the row's change.
   */
  sentRowBySync = false;
  acceptedSendIsUnconfirmed = false;
  /** What happens to the next draft saves' answers, in order: a `lost` one was carried out, and the line dropped. */
  readonly saveAnswers: Array<"heard" | "lost"> = [];
  /** A create's key keeps its answer, as the route does: the same create again is it, another is refused. */
  private readonly creates = new Map<string, { words: string; answer: { changes: SyncChange[]; seq: number; entityId: string; revision: string } }>();
  /** A save made on a stated version leaves a receipt under its key, as the route's does. */
  private readonly saves = new Map<string, { id: string; revision: string }>();
  /** `GET /drafts/:id?undoCreate=`: the first of these keys that wrote this draft, and the version it left. */
  receiptOf(id: string, keys: readonly string[]): { key: string; revision: string } | null {
    for (const key of keys) {
      const left = this.saves.get(key) ?? this.draftCreateAnswers.get(key);
      if (left?.id === id && left.revision !== null) return { key, revision: left.revision };
    }
    return null;
  }
  constructor(seed: EngineDraft[] = []) {
    for (const d of seed) this.commit({ ...d, contentRevision: `rev-${++seq}` }, "create");
  }
  private commit(d: EngineDraft, op: "create" | "update" | "delete"): SyncChange {
    if (op === "delete") this.rows.delete(d.id);
    else this.rows.set(d.id, d);
    const entity = op === "delete" ? null
      : d.status === "sent" ? { ...d, body: null, html: null, bodyOmitted: "sent" } : d;
    const c = { type: "draft", op, id: d.id, seq: ++seq, updatedAt: NOW.toISOString(), entity } as unknown as SyncChange;
    this.log.push(c);
    return c;
  }
  /** The log after `cursor`, as `/sync` pages it. */
  since(cursor: string | null | undefined): { changes: SyncChange[]; cursor: string } {
    const from = Number(/^srv-(\d+)$/.exec(cursor ?? "")?.[1] ?? 0);
    return { changes: this.log.slice(from), cursor: `srv-${this.log.length}` };
  }
  /**
   * The routes: a create; an update with the version check, and on a sent row only an unstated
   * restatement of its words (200, no seq), else 409 `draft_sent`; a delete; a send moves a draft to
   * `sent`, and any other row answers 409 `conflict`. Other verbs are not this server's (`null`).
   */
  answer(m: EngineMutation, key?: string): { changes: SyncChange[]; seq: number | null; entityId?: string; revision?: string } | null {
    const refuse = (status: number, code: string): never => {
      throw new MutationRejectedError(code, { status, code, retryable: false });
    };
    const at = NOW.toISOString();
    if (m.kind === "draft_save") {
      const fields = {
        subject: m.subject, body: m.body, html: m.html ?? null, to: m.to, cc: m.cc, bcc: m.bcc,
        ...(m.mailboxId ? { mailboxId: m.mailboxId } : {}),
        ...(m.forwardOfMessageId !== undefined ? { forwardOfMessageId: m.forwardOfMessageId } : {}),
        ...(m.forwardParts !== undefined ? { forwardParts: m.forwardParts } : {}),
        ...(m.attachmentNames !== undefined ? { attachmentNames: m.attachmentNames } : {}),
      };
      if (m.draftId === null) {
        const words = JSON.stringify(m);
        const before = key === undefined ? undefined : this.creates.get(key);
        if (before !== undefined) return before.words === words ? before.answer : refuse(409, "idempotency_replay");
        const id = `srv-row-${++seq}`;
        const d = {
          id, mailboxId: "mb1", threadId: m.threadId ?? null, inReplyToMessageId: m.inReplyToMessageId ?? null,
          rationale: null, status: "draft", createdAt: at, updatedAt: at, contentRevision: `rev-${++seq}`, ...fields,
        } as unknown as EngineDraft;
        const c = this.commit(d, "create");
        const answer = { changes: [c], seq: c.seq, entityId: id, revision: d.contentRevision! };
        if (key !== undefined) {
          this.creates.set(key, { words, answer });
          this.draftCreateAnswers.set(key, { id, revision: d.contentRevision! });
        }
        return answer;
      }
      const row = this.rows.get(m.draftId) ?? refuse(404, "not_found");
      const who = (xs: readonly { address: string }[]): string => xs.map((a) => a.address.toLowerCase()).join(",");
      const same = row.subject === m.subject && row.body === m.body && who(row.to) === who(m.to);
      if (row.status === "sent") {
        if (m.ifContentRevision === undefined && same) return { changes: [], seq: null, entityId: row.id };
        refuse(409, "draft_sent");
      }
      if (row.status !== "draft") refuse(409, "send_recorded");
      if (m.ifContentRevision !== undefined && m.ifContentRevision !== row.contentRevision) {
        // One already holding exactly these words answers as written.
        if (same && JSON.stringify(m.attachmentNames ?? row.attachmentNames ?? []) === JSON.stringify(row.attachmentNames ?? [])) {
          return { changes: [], seq: null, entityId: row.id, revision: row.contentRevision! };
        }
        refuse(409, "draft_changed");
      }
      const d = { ...row, ...fields, updatedAt: at, contentRevision: `rev-${++seq}` } as EngineDraft;
      const c = this.commit(d, "update");
      if (key !== undefined && m.ifContentRevision !== undefined) this.saves.set(`save:${key}`, { id: row.id, revision: d.contentRevision! });
      return { changes: [c], seq: c.seq, entityId: row.id, revision: d.contentRevision! };
    }
    if (m.kind === "draft_discard") {
      const row = this.rows.get(m.draftId) ?? refuse(404, "not_found");
      if (m.ifContentRevision !== undefined && m.ifContentRevision !== row.contentRevision) refuse(409, "draft_changed");
      if (m.ifUpdatedAt !== undefined && m.ifUpdatedAt !== row.updatedAt) refuse(409, "draft_changed");
      const c = this.commit(row, "delete");
      return { changes: [c], seq: c.seq };
    }
    if (m.kind === "draft_resolve") {
      const row = this.rows.get(m.draftId) ?? refuse(404, "not_found");
      const resolved = {
        ...row,
        status: m.outcome === "arrived" ? "sent" : "draft",
        updatedAt: new Date(NOW.getTime() + 1).toISOString(),
      } as const;
      const c = this.commit(resolved, "update");
      return { changes: [c], seq: c.seq };
    }
    if (m.kind === "mail_send") {
      const row = m.draftId ? this.rows.get(m.draftId) : undefined;
      if (m.draftId && row?.status !== "draft") refuse(409, "conflict");
      const id = row?.id ?? `srv-row-${++seq}`;
      const d = {
        ...(row ?? { id, threadId: null, inReplyToMessageId: m.inReplyTo, rationale: null, createdAt: at }),
        mailboxId: m.mailboxId ?? row?.mailboxId ?? "mb1", subject: m.subject ?? row?.subject ?? "", body: m.body,
        html: m.html ?? null, to: m.to ?? row?.to ?? [], cc: m.cc ?? row?.cc ?? [], bcc: m.bcc ?? row?.bcc ?? [],
        status: this.acceptedSendIsUnconfirmed ? "unverified" : "sent", updatedAt: at,
      } as unknown as EngineDraft;
      const c = this.commit(d, row ? "update" : "create");
      return { changes: [c], seq: c.seq };
    }
    return null;
  }
  /** Device B: a headless engine over this server, drained once. */
  async device(): Promise<OhmailEngine> {
    const store = new MemoryMirrorStore();
    await store.load();
    const engine = new OhmailEngine({
      store, now: () => NOW,
      adapter: {
        sync: async ({ since }: { since: string | null }) => {
          const page = this.since(since);
          return {
            changes: {
              creates: page.changes.filter((c) => c.op === "create"), updates: page.changes.filter((c) => c.op === "update"),
              moves: [], deletes: page.changes.filter((c) => c.op === "delete"),
            },
            cursor: page.cursor, hasMore: false, serverTime: NOW.toISOString(),
          };
        },
        mutate: async (m: EngineMutation) => this.answer(m) ?? { changes: [], seq: null },
        withdrawSend: async () => ({ outcome: "unsupported" as const }),
        fetchBody: async () => null,
      },
    } as never);
    await engine.start();
    return engine;
  }
}

export function engineOver(
  s: MirrorStore, sent: EngineMutation[], refuseSend: DraftShell["refuseSend"], saveGate: DraftShell["saveGate"],
  remote: SyncChange[] = [],
  offline: DraftShell["offline"] = { on: false },
  sendGate: DraftShell["sendGate"] = { wait: null },
  serverGone: Set<string> = new Set(),
  resync: DraftShell["resync"] = { armed: false, gate: null, phase: 0 },
  refuseDiscard: DraftShell["refuseDiscard"] = { on: false },
  spendSentRow: DraftShell["spendSentRow"] = { on: false },
  withdrawAnswer: DraftShell["withdrawAnswer"] = { outcome: null },
  versions: Map<string, string> | null = null,
  loseSendAnswer: DraftShell["loseSendAnswer"] = { on: false },
  replayDeadlineMs?: number,
  server?: DraftServer,
  refuseSave: Set<string | null> = new Set(),
  parts: boolean | typeof FORWARD_PARTS = false,
  locks: EngineLocks | null = null,
  syncHeld: DraftShell["syncHeld"] = { on: false },
  sentCopy: DraftShell["sentCopy"] = {},
): OhmailEngine {
  const delivered = server?.delivered ?? new Map<string, { sentDraftId: string; sentDraftThrough: number }>();
  return new OhmailEngine({
    store: s,
    now: () => NOW,
    ...(replayDeadlineMs !== undefined ? { outboxReplayDeadlineMs: replayDeadlineMs } : {}),
    ...(locks !== null ? { locks } : {}),
    adapter: {
      sync: async () => {
        if (syncHeld.on) {
          return { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: s.getCursor(), hasMore: false, serverTime: NOW.toISOString() };
        }
        if (resync.armed) {
          resync.armed = false;
          resync.phase = 1;
          throw new CursorExpiredError();
        }
        if (resync.phase === 1) {
          resync.phase = 2;
          const snap = `snap-${++seq}`;
          // The snapshot's first page: the rules, and not yet the drafts.
          const rule = {
            type: "rule", op: "create", id: "r-colleague", seq: ++seq, updatedAt: NOW.toISOString(),
            entity: {
              id: "r-colleague", kind: "sender", match: SENDER,
              destination: "INBOX", enabled: true, createdAt: "2026-09-01T00:00:00.000Z",
            },
          } as SyncChange;
          return {
            changes: { creates: [rule], updates: [], moves: [], deletes: [] },
            cursor: snap, hasMore: true, serverTime: NOW.toISOString(),
          };
        }
        if (resync.phase === 2) {
          resync.phase = 0;
          if (resync.gate) await resync.gate;
        }
        if (server !== undefined) {
          const page = server.since(s.getCursor());
          const all = [...page.changes, ...remote.splice(0).map((c) => ({ ...c, seq: ++seq }))];
          return {
            changes: { creates: all.filter((c) => c.op !== "delete"), updates: [], moves: [], deletes: all.filter((c) => c.op === "delete") },
            cursor: page.cursor, hasMore: false, serverTime: NOW.toISOString(),
          };
        }
        const changes = remote.splice(0).map((c) => ({ ...c, seq: ++seq }));
        return {
          changes: {
            creates: changes.filter((c) => c.op !== "delete"), updates: [], moves: [],
            deletes: changes.filter((c) => c.op === "delete"),
          },
          cursor: changes.length > 0 ? `remote-${seq}` : s.getCursor(), hasMore: false, serverTime: NOW.toISOString(),
        };
      },
      mutate: async (m: EngineMutation, o?: {
        idempotencyKey?: string; onDraftRow?: (row: { id: string; revision: string | null; fingerprint: string }) => Promise<void>;
      }) => {
        if (offline.on) throw new MutationRejectedError("no signal", { code: "network", retryable: true });
        sent.push(m);
        const sendKey = m.kind === "mail_send" ? o?.idempotencyKey ?? null : null;
        if (sendKey !== null && delivered.has(sendKey)) {
          return { changes: [], seq: null, ...delivered.get(sendKey), firstSend: { status: "sent", at: NOW.toISOString() } };
        }
        const named = m.kind === "draft_save" || m.kind === "mail_send" ? m.draftId ?? null : null;
        if (named !== null && serverGone.has(named)) {
          throw new MutationRejectedError("draft not found", { status: 404, code: "not_found", retryable: false });
        }
        if (m.kind === "draft_save" && refuseSave.has(named)) {
          throw new MutationRejectedError("this draft cannot take that edit", { status: 400, code: "validation_failed", retryable: false });
        }
        if (m.kind === "draft_discard" && refuseDiscard.on) {
          throw new MutationRejectedError("this message has a send on record", { status: 409, code: "send_recorded", retryable: false });
        }
        if (m.kind === "draft_save" && saveGate.wait) await saveGate.wait;
        if (m.kind === "mail_send" && sendGate.wait && server !== undefined) await sendGate.wait;
        // The shared server answers the drafts and send routes; the mirror takes what it answered.
        const served = server?.answer(m, o?.idempotencyKey);
        if (served != null && m.kind === "draft_save" && server!.saveAnswers.shift() === "lost") {
          throw new MutationRejectedError("network failure: TypeError: Failed to fetch", { code: "network", retryable: true });
        }
        if (served != null) {
          const local = m.kind === "mail_send"
            ? mutationEffects(s, m, { now: () => NOW, uuid: () => `id-${++seq}` })
              .filter((e) => e.type !== "draft")
              .map((e) => ({
                type: e.type, op: e.entity === null ? "delete" : "update", id: e.id, seq: ++seq,
                updatedAt: NOW.toISOString(), entity: e.entity,
              }) as unknown as SyncChange)
            : [];
          const deliveredDraft = served.changes.find((change) => change.type === "draft");
          if (m.kind === "mail_send" && server!.sentRowBySync) {
            return {
              changes: [], seq: served.seq,
              ...(deliveredDraft ? { sentDraftId: deliveredDraft.id, sentDraftThrough: deliveredDraft.seq } : {}),
            };
          }
          await s.applyChanges([...local, ...served.changes]);
          if (sendKey !== null && deliveredDraft) delivered.set(sendKey, { sentDraftId: deliveredDraft.id, sentDraftThrough: deliveredDraft.seq });
          return {
            changes: [...local, ...served.changes], seq: served.seq,
            ...(served.entityId ? { entityId: served.entityId } : {}), ...(served.revision ? { revision: served.revision } : {}),
          };
        }
        // The route's version check: a row moved off the stated version refuses the edit.
        const stated = m.kind === "draft_save" || m.kind === "mail_send" ? m.ifContentRevision : undefined;
        if (versions !== null && named !== null && stated !== undefined && versions.has(named) && versions.get(named) !== stated) {
          const held = s.get<EngineDraft>("draft", named);
          const same = m.kind === "draft_save" && held !== undefined && held.subject === m.subject && held.body === m.body;
          if (same) return { changes: [], seq: null, entityId: named, revision: versions.get(named)! };
          throw new MutationRejectedError("this draft was changed elsewhere", {
            status: 409, code: "draft_changed", retryable: false, ...(m.kind === "mail_send" ? { entityId: named } : {}),
          });
        }
        if (m.kind === "mail_send" && sendGate.wait) await sendGate.wait;
        if (m.kind === "mail_send" && refuseSend.on && (refuseSend.retryableFirst ?? 0) > 0) {
          refuseSend.retryableFirst! -= 1;
          const row = refuseSend.saveFirst === true && m.draftId ? s.get<EngineDraft>("draft", m.draftId) : undefined;
          if (refuseSend.saveFirst === true && !m.draftId && m.kind === "mail_send") {
            // A press that carried no row: the route's save creates one, and the adapter reports it.
            const id = `row-${++seq}`;
            await s.applyChanges([{
              type: "draft", op: "create", id, seq: ++seq, updatedAt: NOW.toISOString(),
              entity: {
                id, mailboxId: "mb1", threadId: null, inReplyToMessageId: null, rationale: null, status: "draft",
                subject: m.subject ?? "", body: m.body, html: m.html ?? null, to: m.to ?? [], cc: m.cc ?? [], bcc: m.bcc ?? [],
                createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
              },
            } as unknown as SyncChange]);
            await o?.onDraftRow?.({ id, revision: null, fingerprint: sendFingerprint(m) });
          }
          if (row !== undefined) {
            // The route's save before the send: the row holds the press's words, and the adapter reports it.
            const revision = versions !== null ? `rev-${++seq}` : null;
            if (revision !== null) versions!.set(row.id, revision);
            await s.applyChanges([{
              type: "draft", op: "update", id: row.id, seq: ++seq, updatedAt: NOW.toISOString(),
              entity: {
                ...row, subject: m.subject ?? "", body: m.body, html: m.html ?? null, to: m.to ?? [], cc: m.cc ?? [], bcc: m.bcc ?? [],
                ...(revision !== null ? { contentRevision: revision } : {}),
              },
            } as unknown as SyncChange]);
            await o?.onDraftRow?.({ id: row.id, revision, fingerprint: sendFingerprint(m) });
          }
          throw new MutationRejectedError("not sent yet", {
            status: refuseSend.status ?? 409, code: refuseSend.code ?? "send_failed", retryable: true,
          });
        }
        if (m.kind === "mail_send" && refuseSend.on) {
          // The route's own answer to a send refused for good: the row stays a draft, and the
          // refusal names it — the row the send carried, or the one it made.
          let rowId = m.draftId ?? null;
          if (rowId === null) {
            rowId = `row-${++seq}`;
            await s.applyChanges([{
              type: "draft", op: "create", id: rowId, seq: ++seq, updatedAt: NOW.toISOString(),
              entity: {
                ...replyDraft(rowId, m.inReplyTo ?? "", m.body ?? ""),
                inReplyToMessageId: m.inReplyTo ?? null,
              },
            } as SyncChange]);
          }
          throw new MutationRejectedError("The receiving server refused this message.", {
            status: refuseSend.status ?? 409,
            code: refuseSend.unverified ? "send_unverified" : refuseSend.code ?? "send_failed",
            retryable: false, entityId: rowId,
          });
        }
        const changes = mutationEffects(s, m, { now: () => NOW, uuid: () => `id-${++seq}` })
          .map((e) => ({
            type: e.type,
            op: e.entity === null ? "delete" : e.move ? "move" : "update",
            id: e.id, seq: ++seq, updatedAt: NOW.toISOString(), entity: e.entity,
            ...(e.move ? { move: e.move } : {}),
          })) as SyncChange[];
        const spent = m.kind === "mail_send" && spendSentRow.on && m.draftId ? s.get<EngineDraft>("draft", m.draftId) : undefined;
        if (spent) {
          changes.push({
            type: "draft", op: "update", id: spent.id, seq: ++seq, updatedAt: NOW.toISOString(), entity: { ...spent, status: "sent" },
          } as unknown as SyncChange);
        }
        // A draft write names its row, as the HTTP adapter's does: a create's id is the server's.
        const entityId = m.kind === "draft_save" ? (m.draftId ?? changes[0]?.id) : undefined;
        let revision: string | undefined;
        if (versions !== null && entityId) {
          revision = `rev-${++seq}`;
          versions.set(entityId, revision);
          for (const c of changes) if (c.id === entityId && c.entity) (c.entity as { contentRevision?: string }).contentRevision = revision;
        }
        await s.applyChanges(changes);
        const deliveredDraft = changes.find((change) => change.type === "draft");
        if (sendKey !== null && deliveredDraft) delivered.set(sendKey, { sentDraftId: deliveredDraft.id, sentDraftThrough: deliveredDraft.seq });
        if (sendKey !== null && loseSendAnswer.on) {
          throw new MutationRejectedError("network failure: TypeError: Failed to fetch", { code: "network", retryable: true });
        }
        return {
          changes, seq: changes[changes.length - 1]?.seq ?? null, ...(entityId ? { entityId } : {}), ...(revision ? { revision } : {}),
          ...(m.kind === "mail_send" && !m.sendAt && changes[0]?.type === "draft" ? { sentDraftId: changes[0].id } : {}),
          ...(m.kind === "mail_send" ? sentCopy : {}),
        };
      },
      withdrawSend: async () => (offline.on || withdrawAnswer.outcome === null
        ? { outcome: "unreachable" as const }
        : { outcome: withdrawAnswer.outcome }),
      draftFromCreate: async (key: string) => server?.draftCreateAnswers.get(key),
      ...(server === undefined ? {} : {
        draftUndoCreateFor: async (id: string, keys: readonly string[]) => {
          if (offline.on) throw new MutationRejectedError("no signal", { code: "network", retryable: true });
          return server.receiptOf(id, keys);
        },
      }),
      /* `GET /drafts/:id`: a row another device deleted answers 404, as the route does. */
      fetchDraftBody: async (id: string) => {
        if (serverGone.has(id)) throw new MutationRejectedError("draft not found", { status: 404, code: "not_found", retryable: false });
        const row = server?.rows.get(id);
        if (row && typeof row.body === "string") {
          return { body: row.body, html: row.html ?? null, contentRevision: row.contentRevision };
        }
        return s.get("draft", id) ? "the text of the draft" : "the text of the draft on the server";
      },
      fetchBody: async (id: string) => ({
        text: `the text of ${id}`, html: null, loadedRemoteContent: false,
        unsubscribe: "no_header", unsubscribeUrl: null,
      }),
      // Each message's three files, and a server that announces forward parts.
      ...(parts ? {
        listAttachments: async (id: string) => (parts === true ? FORWARD_PARTS : parts).map((p) => ({ ...p, messageId: id })),
        fetchAttachment: async () => new Blob(["x"]),
        forwardPartsAnnounced: async () => true,
      } : {}),
    },
  } as never);
}

/** The files `mountShell(..., { parts: true })` lists on every message. */
export const FORWARD_PARTS = [
  { id: "a0000000-0000-4000-8000-000000000001", filename: "plan.pdf", contentType: "application/pdf", sizeBytes: 1000, inline: false },
  { id: "b0000000-0000-4000-8000-000000000002", filename: "logo.png", contentType: "image/png", sizeBytes: 200, inline: true },
  { id: "c0000000-0000-4000-8000-000000000003", filename: "budget.xlsx", contentType: "application/octet-stream", sizeBytes: 3000, inline: false },
];

/** The account's settings wire; `signatures` is each mailbox's stored signature, as the server echoes it. */
const consentTransportWith = (signatures?: Record<string, string>) => ({
  foldersStorable: true,
  state: async () => ({
    seedConfirmedAt: "2026-09-01T00:00:00.000Z",
    screeningResetAt: null, dormancyDays: 90,
    foldersEnabledAt: "2026-09-01T00:00:00.000Z",
    ...(signatures !== undefined ? { signatures } : {}),
  }),
  setAutoSuggest: async () => ({ autoSuggestAt: null }),
  setDormancyDays: async () => ({}),
  setBlockRemoteImages: async () => ({ blockRemoteImagesAt: null }),
  setBlockTrackingPixels: async () => ({ loadTrackingPixelsAt: null }),
  setBlockAutoUnsubscribe: async () => ({ blockAutoUnsubscribeAt: null }),
  setFoldersEnabled: async () => ({ foldersEnabledAt: "2026-09-01T00:00:00.000Z" }),
  setMailboxFoldersEnabled: async () => ({ folderMailboxesOff: {} }),
  setMailboxSignature: async () => ({ signatures: signatures ?? {} }),
});

export const ROSTER: MailboxFacts[] = [{
  id: "mb1", address: "me@example.invalid", status: "connected", errorCode: null,
  disabledReason: null, syncBlockedReason: null, syncBlockedSince: null,
  lastSyncAt: "2026-09-27T08:59:00.000Z", createdAt: "2026-09-01T00:00:00.000Z",
  organizerRole: "organizer" as const,
  organizedBy: null, organizeConsentedAt: "2026-09-01T00:00:00.000Z",
}];

/** Rounds of one short macrotask each, so the shell's timers and module loads can land between. */
export async function waitFor(predicate: () => boolean, what: string, rounds = 120): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if (predicate()) return;
    await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  }
  throw new Error(`timed out after ${rounds} rounds waiting for: ${what}`);
}

/**
 * An update ready, and the rail's Restart pressed. `seen` reads what the account holds the moment
 * the app restarts; the returned wait gives that reading.
 */
export async function pressRestart<T>(s: DraftShell, seen: () => T): Promise<() => Promise<T>> {
  let at: { v: T } | null = null;
  await act(async () => announceUpdate({ kind: "ready", version: "0.30.9", act: () => { at = { v: seen() }; }, key: "ready:0.30.9" }));
  /* The update line is the frame's update notice: its Restart, pressed. */
  const restart = [...s.el.querySelectorAll<HTMLButtonElement>("[role='status'][data-place] button")]
    .find((b) => (b.textContent ?? "").trim() === messages.update.lineRestartToUpdate) ?? null;
  await act(async () => { restart!.click(); });
  return async () => {
    await waitFor(() => at !== null, "the restart", 200);
    return at!.v;
  };
}

/** Mount the shell at `hash` over these messages and drafts. */
export async function mountShell(
  hash: string, messagesIn: EngineMessage[], drafts: EngineDraft[] = [],
  options: {
    draftReplyWire?: DraftReplyWire; signatures?: Record<string, string>; handOff?: boolean;
    /** A second sending address (`mb2`), so a reply dock offers a From pick. */
    secondMailbox?: boolean;
    /** Rows already deleted on the server when the page opens. */
    serverGone?: string[];
    /** Rows carry server versions (`contentRevision`), and the route's version check runs. */
    versions?: boolean;
    /** The store a page before this one left: a reload over the same browser. */
    store?: MirrorStore;
    /** The outbox's replay deadline, short so a hung save arms the hold within a test. */
    outboxReplayDeadlineMs?: number;
    /** A server another device shares: its rows seed this mirror, and its routes answer the draft verbs. */
    server?: DraftServer;
    /** No signal from the first moment: a boot's replay cannot reach the routes. */
    startOffline?: boolean;
    /** A send gate set before the engine starts, so a restored send's replay waits on it. */
    sendGate?: DraftShell["sendGate"];
    /** Every message carries three files (`FORWARD_PARTS`), and the server takes a forward's kept list. */
    parts?: boolean | typeof FORWARD_PARTS;
    /** Set this fixture's engine readings before the shell observes them. */
    prepareEngine?: (engine: OhmailEngine) => void;
    /** A mail link the host holds from the first render: the click that started the app. */
    mailto?: ComposePrefill;
    /** What the first `/sync` carries: a launch over an empty mirror (the desktop rebuilds it each start). */
    remoteAtStart?: SyncChange[];
    /** Pause sync from the first read, even when the network is up. */
    syncHeld?: DraftShell["syncHeld"];
    /** No mailbox connected: the roster reads empty, so nothing can be sent or saved as a new row. */
    noMailbox?: boolean;
    /** Another window of this browser: an IndexedDB mirror on the one disk (`indexedDB`), under these Web Locks. */
    locks?: EngineLocks;
    /** The reader the host hands (a case that stands a place with a reading column); absent: none. */
    reader?: ReaderEntry;
    places?: TodaysShellProps["places"];
    /** The mailboxes' facts the host reads (absent: `ROSTER`), and the Mailboxes entry's notices over these wires. */
    roster?: MailboxFacts[];
    mailboxNotices?: { organizerNotice?: OrganizerNoticeWire; gapLetters?: GapLettersWire };
    /** The account's strip says its notices as the web's entry does (the session's sweeps among them). */
    accountNotices?: boolean;
    billingSection?: React.ReactNode;
    demo?: boolean;
    desktopOffer?: TodaysShellProps["desktopOffer"];
  } = {},
): Promise<DraftShell> {
  window.location.hash = hash;
  const AppShell = (await import("./_mail-shell.js")).MailShell;
  const { ThemeProvider, ToastHost } = await import("@ohmail/ui");
  const versions = options.versions === true ? new Map<string, string>() : null;
  if (versions !== null) for (const d of drafts) versions.set(d.id, d.contentRevision ?? `rev-${d.id}`);
  const seeded = options.server !== undefined ? [...options.server.rows.values()]
    : versions === null ? drafts : drafts.map((d) => ({ ...d, contentRevision: versions.get(d.id)! }));
  const store = options.store ?? await storeWith(messagesIn, seeded,
    options.locks !== undefined ? new IndexedDbMirrorStore({ owner: "draft-shell" }) : undefined);
  const syncHeld: DraftShell["syncHeld"] = options.syncHeld ?? { on: false };
  const sent: EngineMutation[] = [];
  const refuseSend: DraftShell["refuseSend"] = { on: false };
  const saveGate: DraftShell["saveGate"] = { wait: null };
  const remote: SyncChange[] = [...(options.remoteAtStart ?? [])];
  const offline: DraftShell["offline"] = { on: options.startOffline === true };
  const sendGate: DraftShell["sendGate"] = options.sendGate ?? { wait: null };
  const serverGone = new Set<string>(options.serverGone ?? []);
  const resync: DraftShell["resync"] = { armed: false, gate: null, phase: 0 };
  const refuseDiscard: DraftShell["refuseDiscard"] = { on: false };
  const spendSentRow: DraftShell["spendSentRow"] = { on: false };
  const withdrawAnswer: DraftShell["withdrawAnswer"] = { outcome: null };
  const loseSendAnswer: DraftShell["loseSendAnswer"] = { on: false };
  const refuseSave = new Set<string | null>();
  const sentCopy: DraftShell["sentCopy"] = {};
  const engine = engineOver(
    store, sent, refuseSend, saveGate, remote, offline, sendGate, serverGone, resync, refuseDiscard, spendSentRow, withdrawAnswer,
    versions, loseSendAnswer, options.outboxReplayDeadlineMs, options.server, refuseSave, options.parts ?? false,
    options.locks ?? null, syncHeld, sentCopy,
  );
  const handOff: DraftShell["handOff"] = { on: options.handOff === true };
  const outboxHeld = engine.outboxHeld.bind(engine);
  engine.outboxHeld = () => !handOff.on || outboxHeld();
  options.prepareEngine?.(engine);
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push(root);
  const shellProps = {
    demo: options.demo === true, engine, consentTransport: consentTransportWith(options.signatures),
    mailboxFacts: async () => (options.noMailbox === true ? [] : options.roster !== undefined ? options.roster
      : options.secondMailbox === true
      ? [...ROSTER, { ...ROSTER[0]!, id: "mb2", address: "me2@example.invalid", createdAt: "2026-09-02T00:00:00.000Z" }]
      : ROSTER),
    ...(options.draftReplyWire !== undefined ? { draftReplyWire: options.draftReplyWire } : {}),
    ...(options.reader !== undefined ? { reader: options.reader } : {}),
    ...(options.places !== undefined ? { places: options.places } : {}),
    ...(options.accountNotices === true ? { accountNotices: true } : {}),
    ...(options.billingSection !== undefined ? { billingSection: options.billingSection } : {}),
    ...(options.desktopOffer ? {
      desktopOffer: options.desktopOffer,
      general: (await import("../app/(product)/mailbox/pane-parts.js")).WEB_PANE_PARTS.general,
    } : {}),
    ...(options.mailboxNotices !== undefined
      ? {
          mailboxesNotices: true,
          ...(options.mailboxNotices.organizerNotice ? { organizerNoticeTransport: options.mailboxNotices.organizerNotice } : {}),
          ...(options.mailboxNotices.gapLetters ? { gapLettersTransport: options.mailboxNotices.gapLetters } : {}),
        }
      : {}),
  };
  /* The host's half of the mail-link seam, as the desktop holds it: the link in state, dropped
     once the shell says it took it. */
  let hand: ((d: ComposePrefill | null) => void) | null = null;
  const mailto: DraftShell["mailto"] = {
    seeded: 0,
    open: async (d) => { await act(async () => { hand?.(d); }); },
  };
  function Host(): React.ReactElement {
    const [link, setLink] = React.useState<ComposePrefill | null>(options.mailto ?? null);
    hand = setLink;
    return h(AppShell as never, {
      ...shellProps,
      ...(link ? { mailtoDraft: link, onMailtoDraftSeeded: () => { mailto.seeded += 1; setLink(null); } } : {}),
    } as never);
  }
  const setLocale: DraftShell["setLocale"] = async (locale) => {
    await act(async () => {
      root.render(h(NextIntlClientProvider, {
        locale, messages: locale === "de" ? germanMessages : messages, timeZone: "UTC", now: NOW,
        children: h(ThemeProvider, {
          children: h(ToastHost, { children: h(Host) }),
        }),
      }));
    });
  };
  await setLocale("en");
  await settleFirstPaint();
  const editElsewhere = async (id: string, patch: Partial<EngineDraft>): Promise<void> => {
    const now = store.get<EngineDraft>("draft", id)!;
    const revision = `rev-${++seq}`;
    versions?.set(id, revision);
    remote.push({
      type: "draft", op: "update", id, seq: 0, updatedAt: NOW.toISOString(),
      entity: { ...now, ...patch, contentRevision: revision },
    } as unknown as SyncChange);
  };
  return {
    el, engine, store, sent, setLocale, refuseSend, saveGate, remote, offline, sendGate, serverGone, resync, refuseDiscard, spendSentRow,
    withdrawAnswer, handOff, versions: versions ?? new Map(), editElsewhere, loseSendAnswer, refuseSave, mailto, syncHeld, sentCopy,
  };
}

/** A real press: the pointer's three events, then the editor's lazy seam. */
export async function press(target: Element | null, what: string): Promise<void> {
  if (!target) throw new Error(`nothing to press: ${what}`);
  await act(async () => {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settleEditor();
}

export const openRegion = (root: ParentNode = document): HTMLElement | null =>
  root.querySelector<HTMLElement>('[role="region"][aria-label="Open message"]');
export const replyText = (root: ParentNode = document): HTMLElement | null =>
  openRegion(root)?.querySelector<HTMLElement>('[role="textbox"][aria-label="Reply body"]') ?? null;
export const forwardText = (root: ParentNode = document): HTMLElement | null =>
  openRegion(root)?.querySelector<HTMLElement>('[role="textbox"][aria-label="Forward body"]') ?? null;
/** The open forward: the region while its text stands in it. */
export const forwardDock = (root: ParentNode = document): HTMLElement | null => (forwardText(root) ? openRegion(root) : null);
/**
 * What the open letter says of a send: every status of its region. A reply's own line while its editor stands; once
 * Send is pressed the reply is a message of the thread, and its chip and its line say it there.
 */
export const sendSaid = (root: ParentNode = document): string =>
  [...(openRegion(root)?.querySelectorAll('[role="status"]') ?? [])].map((n) => n.textContent ?? "").join(" ");
/** Edit, on the line of a message of the thread that has not gone: the way back to its words. */
export const waitingEdit = (root: ParentNode = document): HTMLButtonElement | null =>
  [...(openRegion(root)?.querySelectorAll<HTMLButtonElement>('[role="status"] button') ?? [])]
    .find((b) => (b.textContent ?? "").trim() === messages.write.status.edit) ?? null;
/** Try again, on the line of a message of the thread that was not sent: the same send, pressed again. */
export const waitingTryAgain = (root: ParentNode = document): HTMLButtonElement | null =>
  [...(openRegion(root)?.querySelectorAll<HTMLButtonElement>('[role="status"] button') ?? [])]
    .find((b) => (b.textContent ?? "").trim() === messages.write.status.tryAgain) ?? null;
/**
 * THE CANCEL OF A WAITING SEND, as a person makes it now: the message that waits in the thread says it has not
 * gone, and its Edit takes the send back (the same withdrawal the reply's leave key made while a waiting send kept
 * its editor). Answered at once, the editor stands again with the words, and `leave` (the editor's leave key, by the
 * suite's own press) keeps them as the draft; owed (the server cannot be asked), the message stays and nothing more
 * is pressed.
 */
export async function cancelWaitingSend(root: ParentNode, leave: () => Promise<void>): Promise<void> {
  await press(waitingEdit(root), "Edit on the message that waits");
  for (let i = 0; i < 12; i++) {
    if (replyText(root) ?? forwardText(root)) { await leave(); return; }
    await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  }
}
/** A verb of the open letter's panel (Send while a reply or forward stands; Reply, Forward otherwise), by its name. */
export const actionIn = (root: ParentNode, name: string): HTMLButtonElement | null =>
  [...(openRegion(root)?.querySelectorAll<HTMLButtonElement>('[role="toolbar"][aria-label="Actions"] button') ?? [])]
    .find((b) => b.getAttribute("aria-label") === name) ?? null;
/** Any button of the open letter by its name. */
export const letterVerb = (root: ParentNode, name: string): HTMLButtonElement | null =>
  [...(openRegion(root)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.getAttribute("aria-label") === name) ?? null;
export const messageRow = (root: ParentNode, id: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`section[aria-label="Messages"] .oh-row[data-id='${id}']`);

/** Open message `id` (unless one is open) and press its Forward. */
export async function openForward(s: DraftShell, id = "m1"): Promise<void> {
  if (openRegion(s.el) == null) {
    await waitFor(() => messageRow(s.el, id) != null, "the row");
    await press(messageRow(s.el, id), "the row");
  }
  await press(letterVerb(s.el, "Forward"), "Forward");
}
/** Type `value` into the forward's To line. */
export async function typeForwardTo(s: DraftShell, value: string): Promise<void> {
  const input = openRegion(s.el)!.querySelector<HTMLInputElement>('[role="combobox"][aria-label="To"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** The files the open forward carries, by their part ids (each file's Remove press names it). */
export const forwardFiles = (root: ParentNode = document): string[] =>
  [...(forwardDock(root)?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
    .map((b) => /^Remove (.+)$/.exec(b.getAttribute("aria-label") ?? "")?.[1])
    .flatMap((name) => FORWARD_PARTS.filter((p) => p.filename === name).map((p) => p.id));
/** Forward on `m1`, `to` in the To line, the third file removed, `note` typed (the door's `fillForward`, re-pointed). */
export async function fillForward(s: DraftShell, to: string, note: string): Promise<void> {
  await openForward(s);
  await waitFor(() => forwardDock(s.el) != null, "the forward dock");
  await typeForwardTo(s, `${to}, `);
  await waitFor(() => forwardFiles(s.el).length === 3, "the three files listed");
  const third = FORWARD_PARTS[2]!.filename;
  await act(async () => {
    [...forwardDock(s.el)!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === `Remove ${third}`)!.click();
  });
  await act(async () => { typeInto(forwardText(s.el)!, note); });
}

/** The reply or forward editor of the open letter. */
export const replySurface = (el: HTMLElement): HTMLElement | null =>
  openRegion(el)?.querySelector<HTMLElement>(
    '[role="textbox"][aria-label="Reply body"], [role="textbox"][aria-label="Forward body"]',
  ) ?? null;
