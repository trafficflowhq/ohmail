"use client";

/**
 * Sending mail — the client half of the gated send, the one action that cannot be taken back: a send
 * that has not been delivered must never look like one that has. Four outcomes: `sending` (request out,
 * Send locked — a second press mints a second Idempotency-Key, a real double-send); `queued` (transport
 * failed or server said `in_flight`; the copy says "not sent yet", retried on a backoff); `unverified`
 * (SMTP threw and the Sent probe found no copy — never retried on its own, and not locked either: the
 * server refuses further sends of that draft, `send-service.ts:162-168`; the next press is a deliberate
 * fresh send); `failed` (definite refusal — text kept, Send live). One machine, both surfaces, keyed by
 * {@link sendKeyOf}: the parent id for a reply, {@link COMPOSE_SEND_KEY} for the one compose surface.
 */

/**
 * The retry driver lives here because `OhmailEngine.flushPending()` had no caller — a retryable
 * rejection queued the mutation and nothing drained it, so `queued` was a permanent state with a
 * hopeful label. Convergence is safe server-side: a same-key request answers `in_flight`, replays the
 * terminal outcome, or past `SEND_STALE_AFTER_MS` triggers verify-by-Sent. One timer for the whole
 * queue. Completion routes through `settle`, not the button: a confirmation can arrive from `mutate()`
 * or a flush minutes later, so the scratch is cleared and the triage debt discharged either way, and
 * the surface closes only if still on screen. The lock is durable (`shell/send-lock.ts`); the
 * `locked` ref is advisory, correct only within one tick.
 */

/**
 * The residual, stated: deliberately no adoption pass at mount — a restored `mail_send` outbox entry
 * is replayed by the engine's own drive (`replayOutbox`) with its result routed to no surface, so a
 * mount adopting the lane as `queued` would lock a button whose settlement can never arrive: a wedged
 * Send, worse than a stale composer. What remains: after a reload the boot replay already settled, the
 * composer shows the message until the reader presses Send once more, and that press returns the
 * server's stored outcome. Nothing is delivered twice and nothing claims to be sent that was not; the
 * scratch draft simply outlives the send's record. Closing that means binding the scratch to the
 * lane's durable claim and clearing on the row's `sent` transition — ledgered, not smuggled in here.
 */
import type { DraftReplyAlternate, EmailAddress, EngineDraft, EngineMessage } from "@ohmail/wire";
import { watchVisibleReturn, windowDocument, windowLookedAt } from "../session/document-hidden.js";
import { afterUndoPaint, UNDO_PAINT_LIMIT_MS, UNDO_SEND_MS } from "./undo-window.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type WaitingSend,
  asSendAndDoneIntent,
  OUTBOX_TYPE,
  OUTBOX_WITHDRAWN_CODE,
  hasSendRecipients,
  isPendingOutboxSend,
  joinableStandingSend,
  pileRowIdsOf,
  pressVerdict,
} from "@ohmail/client-engine";
import { draftOverCeiling } from "@trafficflow/core/outbound-text";
import type { EntityReader, MutationResult, OhmailEngine, SendAndDonePlan } from "@ohmail/client-engine";
import type { ToastFn } from "../press/report.js";
import type { ReplyEnvelopeEdit } from "./compose-from.js";
import { sourcesFromDraft, type ForwardSource } from "./forward-selection.js";
import {
  alternateOf,
  clearComposeDraft,
  clearEndedComposeCopies,
  composeOrigin,
  composeSessionId,
  composeStillHolds,
  composeWordsFingerprint,
  readComposeDraft,
  readComposeDraftRecovery,
  versionsOf,
  readComposeRow,
  recoverComposePress,
  whenComposerReady,
  type ComposeDraftRecovery,
  type ComposeFields,
  type ComposeHeld,
  type MailSend,
} from "./compose.js";
import { durableRemove, durableSet, onLocalStorageChanged } from "../storage/durable.js";
import { retiredSignOutStorageHeld } from "../storage/storage-owner.js";
import {
  allSendLocks,
  attachSendLockDraft,
  claimSendLock,
  expireSendLock,
  holdOf,
  markSendLockUnverified,
  recordForEndedSend,
  releaseSendLock,
  resumeSendLock,
  SEND_LOCK_FORMAT,
  SEND_LOCK_TTL_MS,
  sendFingerprint,
  sendIdentity,
  sendRecordsNaming,
  sendSubject,
  sendSubjects,
  unverifiedSendIntents,
  writeBeforeOutbox,
  type Hold,
  type SendIntent,
  type SendLock,
  type SendLockOwed,
} from "./send-lock.js";
import { scopeSuffix, usePinnedScope, type StorageScope } from "../storage/scope.js";
import { displayAddress } from "../text/idn.js";
import { EMPTY_RICH, parseRichValue, serializeRichValue, type RichValue } from "./rich-text.js";
import type { DraftVersions } from "./draft-reply-control.js";
import type { SignatureState } from "@ohmail/client-engine";
import type { Translator } from "../text/translator.js";
import {
  finishQueuedSend,
  markQueuedSendNoticePresented,
  ownsQueuedSend,
  rememberQueuedSend,
  takeQueuedSendNotices,
} from "./queued-send-notices.js";
export { finishQueuedSend, queuedSendNoticePrefix, rememberQueuedSend } from "./queued-send-notices.js";

/** Only a new letter can restore Undo from the receipt left before the outbox commit. */
type SendPress = NonNullable<SendLock["beforeOutbox"]> & {
  undoUntil?: number;
  andDone?: SendAndDonePlan;
};

export type SendPhase = "idle" | "sending" | "sent" | "queued" | "unverified" | "failed" | "duplicate";

/**
 * How long the delivered state is held before the surface closes — the beat. Closing on the
 * confirmation itself meant the only thing the reader saw of a successful send was the surface
 * disappearing, which reads as "something happened", not "this was sent". Six hundred milliseconds
 * is long enough for the button's own `sent` state to be seen, short enough that nobody waits. It is
 * not a delay on the delivery, the toast, or the triage discharge — those run at the confirmation;
 * only the closing is on the beat.
 */
export const SENT_BEAT_MS = 600;

/**
 * When a send that is still going stops saying "Sending" and starts saying "Still sending".
 *
 * Chosen against what a send actually costs. The slowest part of one is the cold connection the
 * send path opens for every press, and how long that takes depends on the mail provider — fast
 * enough to be invisible on some, several seconds on others. Four seconds is past every ordinary
 * send and short of the point where a person decides the button is broken, which is the state
 * this line answers.
 */
export const SENDING_LONG_MS = 4_000;

export {
  UNDO_SEND_MS,
  sendsInThread,
  setSendsInThreadForTest,
  setUndoSendWindowForTest,
  undoSendWindow,
} from "./undo-window.js";

/** How long a message of the thread must have said "Sent" for it to count as said. */
const SENT_SEEN_MS = 400;

/** How long the sidebar's foot says "Sent" for a send it finished, before it settles away. */
export const SENT_LINE_MS = 2_000;
/** A toast that also says where the Sent copy stands: two sentences to read. */
export const SENT_COPY_TOAST_MS = 8_000;

/** A send must leave its busy state even when the local outbox or a pre-send read never settles. */
export const SEND_SETTLE_TIMEOUT_MS = 60_000;

/** A delivered send whose Sent copy the person is told about: missing, or still owed for a reason the server gave. */
export interface SentCopyNote {
  state: "missing" | "pending";
  reason?: NonNullable<MutationResult["sentCopyReason"]>;
  /** A copy kept without its files: tried until then (ISO-8601). */
  until?: string;
}

/** The note a delivered send's answer carries; `null` says nothing more than "Sent" (filed, or still being filed). */
export function sentCopyNoteOf(
  res: Pick<MutationResult, "sentCopy" | "sentCopyReason" | "sentCopyUntil">,
): SentCopyNote | null {
  const reason = res.sentCopyReason !== undefined ? { reason: res.sentCopyReason } : {};
  if (res.sentCopy === "missing") return { state: "missing", ...reason };
  if (res.sentCopy !== "pending" || (res.sentCopyReason === undefined && res.sentCopyUntil === undefined))
    return null;
  return {
    state: "pending",
    ...reason,
    ...(res.sentCopyUntil !== undefined ? { until: res.sentCopyUntil } : {}),
  };
}

const MISSING_KEYS = {
  too_big: "missingTooBig",
  full: "missingFull",
  refused: "missingRefused",
  unreachable: "missingUnreachable",
} as const;
const WAITING_KEYS = {
  too_big: "missingTooBig",
  full: "waitingFull",
  refused: "waitingRefused",
  unreachable: "waitingUnreachable",
} as const;
const UNTIL_KEYS = {
  too_big: "missingTooBig",
  full: "waitingFullUntil",
  refused: "waitingRefusedUntil",
  unreachable: "waitingUnreachableUntil",
} as const;

/** The copy warning follows an outcome that can already be a whole sentence. */
export function sentCopyReport(outcome: string, detail: string): string {
  return `${outcome}${outcome.endsWith(".") ? "" : "."} ${detail}`;
}

/** The note's sentence: its `sentCopy.*` message key, and the time it names, read where the reader is. */
export function sentCopySay(
  note: SentCopyNote,
  scheduleLabel: (when: string, now: Date) => string,
  now = new Date(),
): { key: string; values: { time: string } } {
  const values = { time: note.until !== undefined ? scheduleLabel(note.until, now) : "" };
  if (note.state === "pending" && note.until !== undefined) {
    return {
      key: `sentCopy.${note.reason === undefined ? "waitingUntil" : UNTIL_KEYS[note.reason]}`,
      values,
    };
  }
  if (note.reason === undefined) return { key: "sentCopy.missing", values };
  return { key: `sentCopy.${(note.state === "missing" ? MISSING_KEYS : WAITING_KEYS)[note.reason]}`, values };
}

/**
 * ONE LETTER'S SENT COPY NOTE ON THE FOOT LINE, until its own Dismiss: the letter by its
 * Idempotency-Key, its lane, whom it was for and its subject as they read when it was recorded.
 */
export interface SentCopyLineNote {
  key: string;
  lane: string;
  to: string | null;
  subject: string | null;
  note: SentCopyNote;
  at: number;
}
/** The notes the line keeps, newest first; one more drops the oldest. */
export const SENT_COPY_NOTES_MAX = 3;
/**
 * Every owner's notes key starts here (`{ v: 1, notes }`). A note names a recipient and a subject, so
 * the sweeps that take the send lanes take these too. Exported so they need not respell it.
 */
export const SENT_COPY_NOTES_PREFIX = "ohmail.send.notes.";
const NOTE_REASONS: ReadonlySet<unknown> = new Set(["too_big", "full", "refused", "unreachable"]);

export function sentCopyNotesKey(owner: StorageScope): string {
  return `${SENT_COPY_NOTES_PREFIX}${scopeSuffix(owner)}`;
}

function isLineNote(x: unknown): x is SentCopyLineNote {
  const r = x as Partial<SentCopyLineNote> | null;
  const name = (v: unknown): boolean => v === null || typeof v === "string";
  const n = r?.note as Partial<SentCopyNote> | undefined;
  return (
    typeof r?.key === "string" &&
    typeof r.lane === "string" &&
    name(r.to) &&
    name(r.subject) &&
    typeof r.at === "number" &&
    (n?.state === "missing" || n?.state === "pending") &&
    (n.reason === undefined || NOTE_REASONS.has(n.reason)) &&
    (n.until === undefined || typeof n.until === "string")
  );
}

/** The notes this browser keeps for `owner`, newest first: none in an entry it cannot read, null when the jar refuses. */
export function readSentCopyNotes(owner: string | null): SentCopyLineNote[] | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(sentCopyNotesKey(owner));
  } catch {
    return null;
  }
  try {
    const v = raw === null ? null : (JSON.parse(raw) as { v?: unknown; notes?: unknown });
    return v?.v === 1 && Array.isArray(v.notes)
      ? v.notes.filter(isLineNote).slice(0, SENT_COPY_NOTES_MAX)
      : [];
  } catch {
    return [];
  }
}

function writeSentCopyNotes(owner: string | null, notes: readonly SentCopyLineNote[]): void {
  const key = sentCopyNotesKey(owner);
  if (notes.length === 0) durableRemove(key, "send.notes");
  else durableSet(key, JSON.stringify({ v: 1, notes }), "send.notes");
}

/**
 * ONE SEND THE SIDEBAR'S FOOT SHOWS (`SendingLine`): a lane no mounted, visible editor shows.
 * Presentation only, derived on each read from the lane states, the frozen press and the outbox;
 * nothing a send decision reads, nothing persisted.
 */
export interface SendLineItem {
  /** This item, for Dismiss: one lane can stand on the line twice (the compose lane, two messages). */
  id: string;
  /** The lane (`sendKeyOf`). */
  key: string;
  state: "sending" | "queued" | "sent" | "ended";
  /** A letter that went with earlier words than its editor held: it stands until it is let go. */
  recovered?: "earlier";
  undoKey?: string;
  restored?: WaitingSend;
  onPresented?: () => void;
  /** The first recipient, as a name or the address; `null` when the press cannot name one. */
  to: string | null;
  /** The message's subject in a few words — a reply's is its message's; `null` when it has none. */
  subject: string | null;
  /** For `ended`: the state the editor would say, and the row it left. */
  ended?: SendState;
  left?: RefusedRow;
  /** The frozen press, when this mount pressed it: Open puts it back. */
  m?: MailSend;
  /** For `sending`: when the phase began. */
  since?: number;
  /** For `sent`: its Sent copy's note, which stands until its own Dismiss ({@link SentCopyLineNote}). */
  /** The mailbox that sent this letter, when the current window knows it. */
  mailboxId?: string;
  copy?: SentCopyNote;
}

/**
 * A send that ended in this window without the press that made it, by an answer this window's own engine
 * received: the press it was (the line names its letter by it), the compose message it was for, and whether
 * something else already says it (its copy's note on the line, a release that says "Sent" itself).
 */
interface RestoredEnding {
  m: MailSend | undefined;
  held: ComposeHeld | undefined;
  noted: boolean;
}

export interface SendState {
  phase: SendPhase;
  /** The server's or the transport's own words, for `failed`. */
  reason?: string;
  /** For a `failed` the mail server refused: what it refused, when its codes said. */
  refusedFor?: "recipient" | "sender" | "size" | "limit";
  /**
   * Which `queued` this is — the difference between two sentences. `true` — the server accepted it:
   * the reservation is committed under this key and the submission is still being handed to the mail
   * server. That licenses one thing only: not telling the reader their request may have failed to
   * arrive. It does not license closing the surface, nor "ohmail sends it on its next pass" — no
   * pass claims an interactive row (`claimDue` requires a `send_key` this send never had; see `absorb`
   * and `SendStatus`). Absent — the request may never have arrived (transport rejection, replay hold,
   * offline press); the only honest line is "Not sent yet" and the surface stays open. A field, not
   * an inference from the phase: "Accepted" about an unreceived request is the false claim this prevents.
   */
  accepted?: true;
  /** A `sent` that settled a SEND-LATER — the button says "Scheduled", not "Sent". */
  scheduled?: true;
  /**
   * For `queued`: the send waits out its undo window and has not left this device. `Date.now()` ms
   * of the window's end; until then {@link MailSendApi.undo} takes it back. Absent on every other
   * `queued`: one that waits for a connection or for the server.
   */
  undoUntil?: number;
  /** Until first paint the entire window remains available. */
  undoBeforePaintMs?: number;
  /** The outgoing card supplies its own frame clock during layout. */
  undoMounted?: (doc: Document) => void;
  /**
   * For `queued`: the send waits for the person's word (the engine's `asks`). It never left its undo window's
   * hold and its press is too old to go by itself; nothing tries it until they say Send. Read off the engine
   * by {@link MailSendApi.stateOf}, never kept: it is the engine's fact.
   */
  asks?: true;
  /**
   * When the current phase began, in `Date.now()` ms — for `sending` only, and read by
   * `SendStatus` to swap its line at {@link SENDING_LONG_MS}.
   *
   * On the STATE rather than in a timer inside the status line, because the phase can be entered
   * and left by four different paths (the press, a flush minutes later, a rejection, the beat)
   * and a component-local timer would have to be re-armed correctly by each of them. A timestamp
   * is re-derived correctly by construction.
   */
  since?: number;
  /**
   * The server's stable machine name for the refusal, when it sent one.
   *
   * `reason` is server English and is rendered as a quotation — correct for the long tail of
   * SMTP refusals nobody can enumerate, and wrong for a refusal the product has its own words
   * for. `mailbox_disabled` is the one that matters today: `SendService.reserve` throws it at
   * 409 for a mailbox that cannot send, and the surface that shows it now also holds the control
   * that fixes it, so the copy can point at that instead of quoting a sentence written for an
   * API consumer. See `SendStatus`.
   */
  code?: string;
  /**
   * Unresolved sends this lane still holds, and which messages they are. `send_unverified` means the
   * reservation may already have delivered; the only safe retry reuses the key, so {@link canSend}
   * locks Send. Locking the lane — which for compose is every message this browser will ever write —
   * disabled Send for good after one ambiguous delivery, so this names the messages instead: the
   * uncertain one stays locked and a genuinely different message sends. Absent and empty differ:
   * absent means nobody named the intents (a hand-assembled state, or {@link phaseFor}, which sees a
   * `MutationResult` and not its message) and an `unverified` phase with nothing named fails closed;
   * empty means the durable record was read and holds nothing unresolved, and locks nothing.
   */
  unresolved?: ReadonlyArray<SendIntent>;
  /**
   * The subject of the message this lane is holding, when the mutation cannot name it: a new compose
   * has no draft row until autosave, so `sendSubject` cannot name it from the mutation alone — the
   * name lives beside the scratch draft (`composeSessionId`) and the hook reads it. Reply and forward
   * name themselves. Absent means the lane's subject could not be read (a jar this browser cannot
   * write, a hand-assembled state) — not evidence the message is new, so the refusal below fails
   * closed on it whenever the lane holds anything unresolved.
   */
  session?: string;
  /**
   * For `duplicate` only: what became of the send this one was refused as a copy of. Three states,
   * three truths — `sent` means a copy is provably out there, `unverified` means the first attempt's
   * fate is unknown and the Sent folder is worth a look, `pending` means it is happening now. One
   * sentence for all three would claim something the product does not know in two of them. Absent
   * when the server sent a member this build does not recognise; the surface then says the one thing
   * true of all of them. See `firstSendStatusOf`.
   */
  firstSend?: "sent" | "unverified" | "pending";
  /**
   * THE LANE IS STILL CARRYING ANOTHER MESSAGE'S SEND — {@link composeStateOnScreen}'s answer for a
   * composer holding a message other than the one its lane's press was for. The phase stays (the
   * composer waits, read-only, while the lane's one lock holds) and the sentence and the verb say
   * only that.
   */
  previous?: true;
}

export interface MailSendApi {
  /**
   * IS A SEND THIS MOUNT DID NOT ISSUE STILL OWED AN ANSWER ON THIS LANE?
   *
   * Read by the shell for two things: the create gate (a row written in that window is the second
   * one for a message already on its way) and the surface's phase (the send IS out there, so Send
   * is refused for it). It lives on the API rather than as a free function because the answer
   * depends on which keys THIS mount has pressed under, which only the hook knows.
   */
  restoredPending: (lane: string) => boolean;
  reportRestoredSent: (id: string) => void;
  stateOf: (key: string) => SendState;
  answeredReply: (lane: string, key: string) => void;
  /**
   * Press Send. A no-op while that surface's send is already in flight or queued.
   * `surface: "inline"` names the thread's dock as the sender — see {@link sendKeyOf} for why
   * a forward needs the surface said and a reply never does.
   *
   * `heldRow` is the draft row the hold should be asked about when the MUTATION cannot name one:
   * an inline reply's row is the adapter's and its editor is a scratch buffer, so this door asked
   * about `null` and got `free` while the row a previous press left sat unconfirmed.
   *
   * `true` when the press went: the lane is sending under its key. Every refusal answers `false`.
   */
  send: (m: MailSend, opts?: SendOpts) => boolean;
  /**
   * CANCEL CANCELS — withdraw this lane's QUEUED send, if it has one. A queued send is an intent
   * on the engine's outbox: nothing is on the wire, and the reconnect flush or a later boot
   * delivers it. Closing the composer over one used to leave it standing, so a message somebody
   * cancelled still went — once, never twice, which is why it read as ordinary. Nothing queued
   * answers `close`, and the caller carries on.
   *
   * `already_sent` is the one answer that withdraws nothing: the request has left this device and
   * only the server knows what it did with it.
   */
  withdraw: (lane: string) => Promise<CancelSaid>;
  /**
   * {@link withdraw} for one waiting send by its key: this mount's own press through its lane, any other on the
   * engine. `wordsBack`: the caller puts the send's words back in an editor, so only a send the engine took back
   * answers `close` ({@link takeBack}'s rule).
   */
  withdrawKey: (key: string, wordsBack?: boolean) => Promise<CancelSaid>;
  /**
   * TAKE THE LANE'S WAITING SEND BACK SO ITS WORDS STAND IN THEIR EDITOR AGAIN: Undo's road, and Edit's
   * on a message that waits. Stricter than {@link withdraw}: `close` only when the engine itself took
   * the send back. A send the engine no longer holds may have been lifted and delivered while its
   * answer is still on its way to this mount, so that answers `already_sent`, never `close`.
   */
  takeBack: (lane: string) => Promise<CancelSaid>;
  /**
   * UNDO SEND: take back the lane's send while it waits in its window ({@link SendState.undoUntil}).
   * `close` is the Undo: nothing was sent and the lane is free, its words where they were. Any
   * other answer took nothing back; `already_sent` is a window that had just ended. A press while
   * an earlier one is still being answered hears that one's answer.
   */
  undo: (lane: string) => Promise<CancelSaid>;
  /** The lane's undo window ends now: the page is being left, and the message goes as a plain Send would. */
  sendNow: (lane: string) => void;
  /**
   * EVERY SEND THAT WAITS GOES NOW, for a door that ends the session (a sign-out wipes the outbox): each open
   * undo window ends, a press still being written to the outbox is waited for, and one flush hands them to the
   * server. Returns whether all send presses have left the outbox.
   */
  sendAllNow: () => Promise<boolean>;
  /**
   * THE PERSON SAID SEND to a send that asked first (the engine's `asks`: it never left its undo window's hold,
   * and its press is too old to go by itself). It goes now, once, under its key, and its answer is said as any
   * waiting send's is. `false`: no send asks under this key.
   */
  sendAsked: (key: string) => Promise<boolean>;
  /** A surface showing this lane's send line, while mounted — see {@link ShowSend}. */
  showing: ShowSend;
  /**
   * DOES ANY LANE'S SEND STILL WAIT TO GO? Queued (inside its undo window, or waiting for a connection or
   * the server) or on its way, wherever it is shown: a reply drawn in its thread is on no line, and it
   * holds a restart as any other waiting send does. Changes with {@link lineVersion}.
   */
  waits: () => boolean;
  /** The sends the sidebar's foot shows now — see {@link SendLineItem}. */
  line: (includeShown?: boolean) => readonly SendLineItem[];
  /** Subscribe to changes of {@link line}; `lineVersion` is its snapshot. */
  subscribeLine: (cb: () => void) => () => void;
  lineVersion: () => number;
  /** A mounted foot line, while mounted: endings are said there instead of in a toast while `seen`. */
  mountLine: (seen?: () => boolean) => () => void;
  /** Take an ended item off the line (its Dismiss, or its Open), by {@link SendLineItem.id}. */
  dismissLine: (id: string) => void;
  /**
   * The draft rows whose last press of Send was refused, each with the lane it was pressed on and the ending it
   * was, as the drafts themselves keep it on this device ({@link RefusedNote}): the Drafts list says it on the row.
   * Only rows that are drafts now. Changes with {@link lineVersion}.
   */
  refused: () => ReadonlyMap<string, RefusedHere>;
  /** The person was shown this row's refusal where the draft says it (its row in Drafts, opened): the line does not say it. */
  toldRefused: (rowId: string) => void;
  /**
   * THE FRAME'S REPORT (a toast, with the way back) says these rows' refusals from now on: each draft's own note
   * yields to it, so one refusal is not said twice at once. The answer ends that, when the report is off the screen;
   * a row that another report has taken over by then is left to it.
   */
  reportSays: (rows: readonly string[]) => () => void;
  /**
   * IS THE LANE'S LAST PRESS THE MESSAGE ITS SURFACE HOLDS NOW? Always for a reply or a forward,
   * which are named by the message they answer. The compose lane names every message this browser
   * writes, and the hand-off leaves the composer at the press, so the next message can be open in it
   * while the last one is still out: that one's state is not this one's to show, nor its Cancel.
   */
  pressHere: (lane: string) => boolean;
}

/**
 * What a press may carry. `handOff` is called once the send is durably queued (the engine's outbox
 * write, ahead of the wire), with the press it let go of; the caller closes its editor there and
 * keeps the press for the way back to it. Never on a refused write.
 */
export interface SendOpts {
  surface?: "inline";
  /** The undo window of this press, in ms ({@link UNDO_SEND_MS}); never read for a send with a time. */
  undoMs?: number;
  /** The in-thread control counts from the first paint after durable acceptance. */
  undoAfterPaint?: boolean;
  heldRow?: string | null;
  andDone?: SendAndDonePlan;
  handOff?: (m: MailSend) => void;
  /** The signature this press put under the words, and its markup: kept with the draft should the send be refused. */
  signed?: { text: string; html: string | null };
}

/**
 * Registers a lane's line and returns its release. `seen` is asked at the ending: the reply pane
 * mounts twice, once in a reading column the layout may hide. An ending no registered line can show
 * is said by the shell instead (`OutcomeDetail.shown`). `says: "ending"`: what registers is the message
 * itself in its thread, which says that it went where it stands: no report says "Sent" beside it.
 */
export type ShowSend = (lane: string, seen?: () => boolean, says?: "ending") => () => void;

/**
 * WHAT AN ENDING CARRIES BESIDE ITS PHASE — see `onOutcome`. `left` on a refusal that names its
 * row; `andDone` on a confirmation pressed with Send + Done, read off the send's own outbox row.
 */
export interface OutcomeDetail {
  left?: RefusedRow;
  andDone?: SendAndDonePlan;
  /** A terminal ending that is not a delivery (failed, duplicate, unverified): its state. */
  ended?: SendState;
  /** Whether a surface showed this lane's line when it ended — see {@link ShowSend}. */
  shown?: boolean;
  /** Said by the sidebar's foot line (`SendingLine`) rather than by a toast. */
  line?: boolean;
  /** On a confirmation: its Sent copy's note, for a release's sentence to carry. */
  copy?: SentCopyNote;
}

/** The row a send refused for good was sent from, handed to the surface that may take it. */
export interface RefusedRow {
  rowId: string;
  /** Whether the composer still holds the message this send was for — `composeStillHolds`. */
  aboutThisCompose: boolean;
}

/**
 * THE ROW A TERMINAL REFUSAL NAMES, or `undefined`. Only a result that says so: an `entityId`-less
 * refusal names nothing, and guessing one (the composer's own row, the record's) would bind a
 * message to a row nobody said was its. `unverified` parks and is never adopted.
 */
export function refusedRowOf(res: MutationResult, aboutThisCompose: boolean): RefusedRow | undefined {
  if (pressVerdict(res).kind !== "refused" || !res.entityId) return undefined;
  if (res.error?.code === "send_unverified") return undefined;
  return { rowId: res.entityId, aboutThisCompose };
}

/**
 * What Cancel does with the engine's answer — see {@link MailSendApi.withdraw}. `unreachable`: the
 * server could not be asked about a send that may have left; the dock stays held, the Cancel owed.
 */
export type CancelSaid = "close" | "already_sent" | "elsewhere" | "unknown" | "unreachable";

/**
 * THE CANCEL'S WORD, with the server's reason behind an `unknown`: a server that could not be asked
 * about a send that may have left is `unreachable`; a disk that refused the Cancel stays `unknown`.
 */
function cancelSaidOf(engine: OhmailEngine, key: string, outcome: "on_the_wire" | "unknown"): CancelSaid {
  const asked = typeof engine.withdrawAnswerOf === "function" ? engine.withdrawAnswerOf(key) : undefined;
  if (outcome === "on_the_wire") return "already_sent";
  return asked === "unreachable" || asked === "unsupported" ? "unreachable" : "unknown";
}

const IDLE: SendState = { phase: "idle" };

/**
 * The phases in which a send of this lane's message is still on the wire or owed an answer. `sending`
 * and `queued` are the two the autosave must know about, and `sent` is the beat before the surface
 * closes; a `drafts` row created during any of them is a second row for a message the send is already
 * carrying — the press-before-first-autosave race, measured on the release candidate as one message
 * leaving two rows behind. `unverified` is deliberately not here: it is terminal-unknown, and the
 * message is parked by `holdOf` at that point, which refuses the create for a stronger reason.
 */
export const SEND_IN_FLIGHT_PHASES: ReadonlySet<SendPhase> = new Set<SendPhase>([
  "sending",
  "queued",
  "sent",
]);

/**
 * Is a send of this lane's message still in the durable outbox? The phase set above is React state and
 * starts empty on every mount, so it cannot see the one sequence with no row at all: press Send before
 * the first autosave, lose the response, reload — the replay creates the row server-side while the
 * restored surface's timer creates a second one, and an edit of that second row can mint a fresh send
 * key for a message already delivered. The outbox is the exact discriminator; the two weaker ones were
 * refused: the send record's only name with no row is the compose session, which a genuinely new
 * message answers to as well, and a TTL bounds wreckage, not this. Lane-scoped through `sendKeyOf`,
 * the same derivation the press uses, so a reply's pending send cannot refuse the compose's save.
 */
/**
 * DOES THIS UNRESOLVED INTENT NAME THE MESSAGE THE LATCH WAS TAKEN FOR?
 *
 * Two witnesses, because a record is written at one moment in a message's life and read at
 * another. `bfp` is the compose buffer's fingerprint at the press — the only name that survives a
 * reload — and the SESSION is the name {@link parkedComposeRecord} parks by, so the two agree with
 * the park by construction. `false` on a record carrying neither: "no evidence" is not "not mine".
 */
function intentNamesLatched(
  intent: SendIntent,
  latch: { fp: string | null; session: string | null },
): boolean {
  if (latch.fp !== null && intent.bfp === latch.fp) return true;
  return latch.session !== null && intent.subjects.includes(`compose:${latch.session}`);
}

export function sendUnsettledFromLastSession(
  lane: string,
  /** The identity latched at mount, with the compose session it was taken under. See the hook. */
  latch: { fp: string | null; session: string | null },
  ownKeys: ReadonlySet<string>,
  /** `sendPendingInOutbox(engine, lane)` — the verb, which two of the arms below turn on. */
  pendingOnLane: boolean,
  owner: string | null,
  /** {@link standingOf}: which keys the engine knows are not pending, and which records it still owes an ending. */
  standing: { settled: (key: string) => boolean; owed: SendLockOwed },
): boolean {
  /**
   * THE COMPOSE ON SCREEN IS THE MESSAGE A SEND IS STILL CARRYING: KEYED ON IDENTITY, NOT ON THE LANE, and the
   * difference is why this holds where two earlier shapes could not. A lane is `"compose"` — the name of every
   * message this browser will ever write. Refusing a press on the lane refuses a genuinely NEW message written after
   * a crash, which is the worse defect of the pair: a silently unsent mail. Measured twice, in both shapes tried,
   * against the durable lock's own kill test. Keyed on WHICH MESSAGE, a different one simply never matches. The
   * identity is {@link composeBufferFingerprint} on both sides — the value the press recorded ({@link SendLock.bfp})
   * against the value the buffer computes now.
   */

  /**
   * The sent message's own fingerprint cannot be used: a mount after a reload cannot reproduce it (the signature and
   * the resolved sending mailbox are not in the buffer), so that comparison would match only for an account with no
   * signature. FOUR ARMS, IN THIS ORDER, AND THE ORDER IS THE RULE:
   */
  /**
   * 1. AN UNVERIFIED SEND *OF THIS MESSAGE* OUTRANKS THIS. `unverified` IS an answer — the worst one: the key is
   *   spent and nobody knows whether the mail left. THAT message parks by its record with the sentence naming that
   *   state, and holding it under "still being sent" would be false.
   * PER MESSAGE, NOT PER LANE, and the difference was a second delivery. The lane is `"compose"` — the name of every
   * message this browser will ever write — so ANY unverified record on it switched the restored hold off for a
   * DIFFERENT message whose own send was still replaying: the fields stayed editable, an edit changed the
   * fingerprint, and the press minted a fresh key for mail already on its way. Same correction `canSend`'s
   * `unresolvedNames` carries, for the same reason.
   */

  /**
   * A record that cannot be SHOWN to name this message does not yield here — it falls through to arms 2 and 3, which
   * hold it while its send is pending.
   */
  if (unverifiedSendIntents(lane, owner).some((i) => intentNamesLatched(i, latch))) return false;

  /* An engine can hand off a late result before the composer processes it. Reading the hold must
     leave the stored claim available to the pending settlement, including after the age limit. */
  const settled = standing.settled;
  const rows = allSendLocks(Date.now(), standing.owed, owner, { prune: false })
    // THIS MOUNT'S OWN PRESSES ARE NOT "FROM THE LAST SESSION", and leaving them in was the whole
    // of a measured regression: every record is written by a press, so a rule that reads them all
    // refuses the very resume the record exists for — 23 cases went red saying so, four of them
    // the durable lock's own kill tests.
    .filter((r) => r.lane === lane && !ownKeys.has(r.key));
  if (rows.length === 0) return false;

  /* 2. A RECORD THIS BUILD CANNOT DISCRIMINATE WITH FAILS CLOSED WHILE ITS SEND IS PENDING.
        A record written by the shipped previous build carries no `bfp`, so there is no way to ask
        whether the message on screen is the one it names. The upgrade window is real: install the
        new build with a send still waiting to go out and the old record is all there is.

        So while that lane's replay is pending, everything on it is held — INCLUDING a message that
        is genuinely different, which is the one case this arm is deliberately too strict about. It
        is bounded by the drain (seconds), it costs a wait rather than a duplicate, and the
        alternative is guessing with no evidence: the arm exists precisely because the evidence
        that would tell the two apart was never written down. */
  if (pendingOnLane && rows.some((r) => r.bfp === undefined)) return true;

  /* 3. AND THE ORDINARY CASE: this build's own record, naming the message on screen.

        THE LATCH IS RE-DERIVED WHEN THE COMPOSE SESSION CHANGES — see the hook — and that is what
        keeps this arm from following the composer onto a message the hold was never taken for. A
        SECOND check here, comparing the live session against the latched one, was written first and
        REMOVED: it and the re-derivation each closed the case on their own, so neither could be
        watched fail and a reader would have read the pair as one guarantee. Measured from both
        sides — remove either and the case stayed green. The re-derivation is the one kept, because
        it leaves the hold available to a LATER session that inherits a record of its own, where the
        session comparison would have refused every hold for the life of the mount. */
  /* A record whose send the engine knows is not pending (confirmed, refused, withdrawn) holds
     nothing: the hold reads the outbox, and a record is only its key. */
  return latch.fp !== null && rows.some((r) => r.bfp === latch.fp && !settled(r.key));
}

export function sendPendingInOutbox(engine: OhmailEngine, lane: string): boolean {
  return engine
    .pendingMutations()
    .some((p) => p.mutation.kind === "mail_send" && sendKeyOf(p.mutation as unknown as MailSend) === lane);
}

/**
 * THE KEY THIS LANE'S SEND IS ALREADY GOING UNDER — queued, on the wire, or on disk for a replay
 * that has not taken its turn. A re-press JOINS it (the engine supersedes the older entry under one
 * key). A send confirmed and kept only for its echo is not standing. The compose lane names every
 * new message, so it joins nothing here: its own record resumes its key (`resumeSendLock`).
 */
export function standingSendKey(engine: OhmailEngine, lane: string): string | null {
  if (lane === COMPOSE_SEND_KEY) return null;
  const surface = lane.startsWith("fwd:") ? "inline" : "compose";
  const onLane = (m: { kind?: string } | undefined): boolean =>
    m?.kind === "mail_send" && sendKeyOf(m as unknown as MailSend, surface) === lane;
  // A hand-rolled partial engine (a surface test's double) may lack the wire or the reader.
  const wire = typeof engine.inFlightMutations === "function" ? engine.inFlightMutations() : [];
  for (const p of [...engine.pendingMutations(), ...wire]) {
    if (onLane(p.mutation) && joinableStandingSend(p)) return p.key;
  }
  const disk = typeof engine.read === "function" ? engine.read().list(OUTBOX_TYPE) : [];
  for (const r of disk as ReadonlyArray<OutboxRow & { key?: string }>) {
    if (isPendingOutboxSend(r) && onLane(r.mutation) && typeof r.key === "string") return r.key;
  }
  return null;
}

/**
 * THE ROW THE LANE'S STANDING SEND NAMES OR MADE (`createdRow ?? draftId`), whichever window pressed it: this
 * engine's waiting entry first, then the durable outbox row. `null` before it has one, `undefined` when none stands.
 */
export function standingSendRow(engine: OhmailEngine, lane: string): string | null | undefined {
  const key = standingSendKey(engine, lane);
  if (key === null) return undefined;
  const own =
    typeof engine.waitingSends === "function"
      ? engine.waitingSends().find((w) => w.key === key)?.draftId
      : undefined;
  if (own) return own;
  const disk = typeof engine.read === "function" ? engine.read().list(OUTBOX_TYPE) : [];
  const r = (
    disk as ReadonlyArray<
      OutboxRow & { createdRow?: { id?: unknown }; mutation?: { draftId?: string | null } }
    >
  ).find((x) => x.key === key && isPendingOutboxSend(x));
  return (typeof r?.createdRow?.id === "string" ? r.createdRow.id : null) ?? r?.mutation?.draftId ?? null;
}

/** Whether a send of this lane still on its way (queued, on the wire or on disk) goes from this row. */
export function sendNamesRow(engine: OhmailEngine, lane: string, row: string): boolean {
  const names = (m: { kind?: string } | undefined): boolean => {
    if (m?.kind !== "mail_send") return false;
    const send = m as MailSend;
    if (sendKeyOf(send) !== lane) return false;
    return (
      send.draftId === row ||
      (send.draftCreateKey !== undefined && engine.createdDraftOf?.(send.draftCreateKey)?.id === row)
    );
  };
  const wire = typeof engine.inFlightMutations === "function" ? engine.inFlightMutations() : [];
  if ([...engine.pendingMutations(), ...wire].some((p) => p.confirmed !== true && names(p.mutation)))
    return true;
  const disk = typeof engine.read === "function" ? engine.read().list(OUTBOX_TYPE) : [];
  // …or the row its own save made, which the mutation does not name.
  return (disk as ReadonlyArray<OutboxRow>).some(
    (r) =>
      isPendingOutboxSend(r) &&
      (names(r.mutation) ||
        (r.createdRow?.id === row && sendKeyOf(r.mutation as unknown as MailSend) === lane)),
  );
}

/**
 * IS A SEND OF THIS LANE STILL IN THE **DURABLE** OUTBOX — the question the QUEUE cannot answer. {@link
 * sendPendingInOutbox} reads `engine.pendingMutations()`, which is the in-memory queue, and for a lone RESTORED send
 * that list is empty at every moment a surface could look at it (the replay takes its turn at once). Measured, at five points on a restored engine — before
 * `start()`, immediately after, +1 ms, +11 ms, and after the drive resolved: zero, zero, zero, zero, zero. The entry
 * is loaded and dispatched without ever being observable, so a rule built on that read is a rule that never fires.
 * Two arms of the hold below were written on it and both were silently dead until this was measured. The STORE holds
 * the row for the whole window — one before `start()`, one mid-flight, none once the send settles — and `OUTBOX_TYPE`
 * is exported for exactly this kind of read.
 */

/**
 * So the durable record of the verb is the evidence, and it lapses when the verb does, with no timer anywhere.
 */
/**
 * The lanes the durable outbox holds a `mail_send` for, per (reader, outbox stamp).
 *
 * Cached because the caller is a render-path read: `restoredPending` runs on every render of the
 * shell, and the first `list()` after ANY write rebuilds the store's per-type buckets — a whole-
 * mirror walk, paid per arriving body to answer the same boolean. Keyed on the outbox's own
 * stamp, which moves whenever a queued verb is written, dispatched or retired.
 */
const outboxLanesCache = new WeakMap<EntityReader, { at: number } & DurableSends>();

/**
 * An outbox row as this reader needs it. `withdrawn`: Cancel's mark; with `withdrawOwed` the server has
 * not answered the Cancel yet, and `wired` says the send may have left this disk.
 */
type OutboxRow = {
  mutation?: { kind?: string };
  lastError?: { code?: string | null };
  withdrawn?: boolean;
  withdrawOwed?: boolean;
  wired?: boolean;
  confirmed?: boolean;
  key?: string;
  /** The row the send's own save made or wrote, as the adapter reported it before the send. */
  createdRow?: { id?: unknown; fingerprint?: unknown };
};

/**
 * The durable outbox's pending sends: their lanes as the press derives them, their keys, the rows
 * they name or made (`rows`), and each key's reported save (`saved`: the row and the words' fingerprint).
 */
type DurableSends = {
  lanes: Set<string>;
  keys: Set<string>;
  rows: Set<string>;
  saved: Map<string, { row: string; fp: string }>;
};

function indexDurableSends(reader: EntityReader): DurableSends {
  const out: DurableSends = { lanes: new Set(), keys: new Set(), rows: new Set(), saved: new Map() };
  for (const r of reader.list(OUTBOX_TYPE) as ReadonlyArray<OutboxRow>) {
    if (!isPendingOutboxSend(r)) continue;
    const m = r.mutation as unknown as MailSend;
    out.lanes.add(sendKeyOf(m));
    // A forward is on the inline dock's lane as well: the row does not say which surface sent it.
    if (m.forwardOf != null) out.lanes.add(inlineForwardKey(m.forwardOf));
    if (typeof r.key === "string") out.keys.add(r.key);
    if (typeof m.draftId === "string" && m.draftId !== "") out.rows.add(m.draftId);
    const made = r.createdRow;
    if (typeof made?.id === "string") {
      out.rows.add(made.id);
      if (typeof r.key === "string" && typeof made.fingerprint === "string")
        out.saved.set(r.key, { row: made.id, fp: made.fingerprint });
    }
  }
  return out;
}

function durableSends(engine: OhmailEngine): DurableSends {
  if (typeof engine.read !== "function")
    return { lanes: new Set(), keys: new Set(), rows: new Set(), saved: new Map() };
  const reader = engine.read();
  // A hand-rolled partial reader has no stamp to invalidate on; it gets the honest uncached read.
  if (typeof reader.stampOf !== "function") return indexDurableSends(reader);
  const at = reader.stampOf(OUTBOX_TYPE);
  let hit = outboxLanesCache.get(reader);
  if (hit === undefined || hit.at !== at) {
    hit = { at, ...indexDurableSends(reader) };
    outboxLanesCache.set(reader, hit);
  }
  return hit;
}

/**
 * The durable outbox's pending sends by key, each with the lane a surface shows it on: a reply's
 * message, an inline forward's dock (a forward row does not say which surface sent it, and the
 * compose surface's forward is a compose), or the compose lane.
 */
function pendingSendLanes(reader: EntityReader): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of reader.list(OUTBOX_TYPE) as ReadonlyArray<OutboxRow>) {
    if (!isPendingOutboxSend(r) || typeof r.key !== "string") continue;
    const m = r.mutation as unknown as MailSend;
    out.set(
      r.key,
      m.inReplyTo === null && m.forwardOf != null ? inlineForwardKey(m.forwardOf) : sendKeyOf(m),
    );
  }
  return out;
}

/**
 * Whether the engine holds one of this lane's sends for the person's word (`asks`). `queued`: the mount's send keys
 * and the lane each went out on. An engine double that lists no waiting sends holds none.
 */
function laneAsks(engine: OhmailEngine, queued: ReadonlyMap<string, string>, lane: string): boolean {
  if (typeof engine.waitingSends !== "function") return false;
  const keys = new Set<string>();
  for (const [key, of] of queued) if (of === lane) keys.add(key);
  return keys.size > 0 && engine.waitingSends().some((w) => w.asks === true && keys.has(w.key));
}

type PendingSend = { key: string; lane: string; m: MailSend; retry: boolean };

/** The durable outbox's pending sends with their lane and mutation, per (reader, outbox stamp). */
const outboxRowsCache = new WeakMap<EntityReader, { at: number; rows: PendingSend[] }>();
function pendingSendRows(reader: EntityReader): PendingSend[] {
  const at = typeof reader.stampOf === "function" ? reader.stampOf(OUTBOX_TYPE) : NaN;
  const hit = outboxRowsCache.get(reader);
  if (hit !== undefined && hit.at === at && !Number.isNaN(at)) return hit.rows;
  const rows: PendingSend[] = [];
  for (const r of reader.list(OUTBOX_TYPE) as ReadonlyArray<OutboxRow>) {
    if (!isPendingOutboxSend(r) || typeof r.key !== "string") continue;
    const m = r.mutation as unknown as MailSend;
    rows.push({
      key: r.key,
      retry: !!r.lastError && r.lastError.code !== "send_queued" && r.lastError.code !== "send_in_flight",
      lane: m.inReplyTo === null && m.forwardOf != null ? inlineForwardKey(m.forwardOf) : sendKeyOf(m),
      m,
    });
  }
  outboxRowsCache.set(reader, { at, rows });
  return rows;
}

/** How long a subject may run on the line before it is cut at a word, in characters. */
const LINE_SUBJECT_MAX = 40;

/**
 * THE SUBJECT A PRESS IS KNOWN BY, in a few words: its own, else the message it answers or forwards
 * (a reply's derived "Re:" adds nothing on the line). Cut at a word past {@link LINE_SUBJECT_MAX}.
 */
function pressSubject(engine: OhmailEngine, m: MailSend | undefined): string | null {
  if (m === undefined) return null;
  const parentId = m.inReplyTo ?? m.forwardOf ?? null;
  const own = typeof m.subject === "string" ? m.subject : undefined;
  const raw =
    own ??
    (parentId !== null && typeof engine.read === "function"
      ? engine.read().get<EngineMessage>("message", parentId)?.subject
      : undefined);
  const s = (raw ?? "").replace(/\s+/g, " ").trim();
  if (s === "") return null;
  if (s.length <= LINE_SUBJECT_MAX) return s;
  const cut = s.slice(0, LINE_SUBJECT_MAX);
  const at = cut.lastIndexOf(" ");
  return `${(at > LINE_SUBJECT_MAX / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/**
 * ARE THESE TWO PRESSES OF THE COMPOSE LANE THE SAME MESSAGE? By the row, when both name one (or the
 * row the first one's refusal left), else by the compose session. One the press cannot name is taken
 * as the same: that is how every lane was treated before two messages could stand on one.
 */
function sameComposeMessage(
  a: ComposeHeld | undefined,
  b: ComposeHeld | undefined,
  aLeft?: RefusedRow,
): boolean {
  if (a === undefined || b === undefined) return true;
  if (b.draftId !== null && (b.draftId === a.draftId || b.draftId === aLeft?.rowId)) return true;
  if (a.draftId !== null && b.draftId !== null) return false;
  return a.session !== null && a.session === b.session;
}

/** The first recipient of a press, as the line names it: a name, else the address. */
function firstRecipient(engine: OhmailEngine, m: MailSend | undefined): string | null {
  if (m === undefined) return null;
  const list = [...(m.to ?? []), ...(m.cc ?? []), ...(m.bcc ?? [])] as EmailAddress[];
  let who: EmailAddress | undefined = list[0];
  if (who === undefined && m.inReplyTo) {
    who = engine.read().get<EngineMessage>("message", m.inReplyTo)?.from as EmailAddress | undefined;
  }
  if (who === undefined) return null;
  const name = who.name?.trim();
  return name ? name : displayAddress(who.address);
}

/** A draft row as the press it was, for the line's names: its recipients, and its subject or its parent's. */
function pressOfRow(row: EngineDraft): MailSend {
  return {
    kind: "mail_send",
    inReplyTo: row.inReplyToMessageId ?? null,
    draftId: row.id,
    to: row.to,
    cc: row.cc,
    bcc: row.bcc,
    ...(typeof row.subject === "string" && row.subject !== "" ? { subject: row.subject } : {}),
    ...(row.forwardOfMessageId ? { forwardOf: row.forwardOfMessageId } : {}),
    body: "",
  } as MailSend;
}

/** Where a draft row has gone once its refusal is over: the letter left, or was given a time to go at. */
const REFUSAL_OVER: ReadonlySet<string> = new Set(["sent", "scheduled"]);

/** A draft row whose last press was refused, as {@link MailSendApi.refused} hands it. */
export interface RefusedHere {
  lane: string;
  ended: SendState;
  /** What this press added under the words — {@link RefusedNote.sealed}. */
  sealed?: SealedWords;
  /** The key the refused send went under. */
  key?: string;
  /** The keys earlier presses of this same letter were refused under. */
  earlier?: string[];
}

/** The ending a kept refusal was. */
function endingOf(note: RefusedNote): SendState {
  return {
    phase: "failed",
    ...(note.code !== undefined ? { code: note.code } : {}),
    ...(note.reason !== undefined ? { reason: note.reason } : {}),
  };
}

/**
 * DID ANOTHER WINDOW'S SEND GO — read once its row has left this window's pending outbox. Only on
 * evidence: the row kept marked `confirmed` (and not withdrawn), or its owner said `confirmed` before
 * dropping it. A row that left with no ending heard is not a delivery: it clears and settles nothing.
 */
function endedAsSent(engine: OhmailEngine, key: string): boolean {
  const rows =
    typeof engine.read === "function" ? (engine.read().list(OUTBOX_TYPE) as ReadonlyArray<OutboxRow>) : [];
  const row = rows.find((r) => r.key === key);
  if (row !== undefined) return row.confirmed === true && row.withdrawn !== true;
  return typeof engine.foreignSendEnding === "function" && engine.foreignSendEnding(key) === "confirmed";
}

export function sendPendingInDurableOutbox(engine: OhmailEngine, lane: string): boolean {
  return durableSends(engine).lanes.has(lane);
}

/** Whether a send still on its way names this row or made it: the letter it holds is waiting. */
export function composeRowWaits(engine: OhmailEngine, row: string | null): boolean {
  return row !== null && durableSends(engine).rows.has(row);
}

/**
 * THE ROW THIS PRESS'S OWN SAVE WROTE, found by its send key: the save the adapter reported before
 * the send, and only when it carried exactly the pressed words (`fp`, the key's record). `null` otherwise.
 */
export function pressSavedRow(engine: OhmailEngine, key: string, fp: string): string | null {
  const saved = durableSends(engine).saved.get(key);
  return saved !== undefined && saved.fp === fp ? saved.row : null;
}

/**
 * A REPLY OR FORWARD DOCK WHOSE SEND IS STILL ON THE DURABLE OUTBOX IS HELD, as the live path holds it
 * (the Write editor's `inFlight`: sending or queued). After a restart the lane's phase is `idle`, so the
 * dock was editable while the old words waited, and the ending's clear then took words nobody sent.
 * Held as `queued`, it says what the live path says while it waits, and nothing new can be written.
 */
export function replyDockState(engine: OhmailEngine, state: SendState, lane: string): SendState {
  if (state.phase !== "idle" && state.phase !== "failed") return state;
  return sendPendingInDurableOutbox(engine, lane) ? { phase: "queued" } : state;
}

/**
 * WHICH SEND KEYS THE ENGINE KNOWS ARE NOT PENDING: once it has restored its outbox, a key that is
 * not queued, on the wire or on the durable outbox. Before the restore it knows none, and a
 * composer held for such a send stays held.
 */
export function sendSettledIn(engine: OhmailEngine): (key: string) => boolean {
  if (typeof engine.outboxKnown !== "function" || !engine.outboxKnown()) return () => false;
  const pending = new Set<string>(durableSends(engine).keys);
  const wire = typeof engine.inFlightMutations === "function" ? engine.inFlightMutations() : [];
  for (const p of [...engine.pendingMutations(), ...wire]) {
    if (joinableStandingSend(p)) pending.add(p.key);
  }
  return (key) => !pending.has(key);
}

/**
 * WHICH SEND RECORDS ARE STILL OWED AN ENDING — the one reading every deletion in `send-lock.ts` is
 * handed. Owed, PER KEY: a key not settled (the outbox unread, or queued, on the wire, on the durable
 * outbox), or one whose late answer waits uncollected. Another key's late answer keeps nothing. The
 * durable outbox is every window's: the store follows the disk, so another window's send is here too.
 */
export function sendLockOwed(engine: OhmailEngine): SendLockOwed {
  const settled = sendSettledIn(engine);
  const late = typeof engine.lateResultKeys === "function" ? engine.lateResultKeys() : new Set<string>();
  return (key) => late.has(key) || !settled(key);
}

/** The outbox can be unread, or gone with its answer still waiting for collection. */
export function pressedWordsOwed(
  engine: OhmailEngine,
  session: string | null,
  fields: ComposeFields,
  scope: StorageScope,
): boolean {
  if (!session) return false;
  const records = sendRecordsNaming(COMPOSE_SEND_KEY, null, session, scope);
  if (!records.length) return false;
  const fp = composeWordsFingerprint(fields);
  const owed = sendLockOwed(engine);
  return records.some(
    (r) => r.bfp === fp && (owed(r.key) || recordForEndedSend(r.key, scope)?.beforeOutbox !== undefined),
  );
}

/** What the composer's hold reads off the engine: which keys are settled, and which are owed. */
export function standingOf(engine: OhmailEngine): { settled: (key: string) => boolean; owed: SendLockOwed } {
  return { settled: sendSettledIn(engine), owed: sendLockOwed(engine) };
}

/**
 * DISCARD, FROM EITHER STRIP: the one web door to the engine's discard of an unsaved change. A
 * discarded send never reached the server (a delivered or unverified one is not listed for
 * discard with a key worth keeping), so it leaves the lock records as they are.
 */
export async function discardUnsavedChange(engine: OhmailEngine, id: string): Promise<void> {
  await engine.discardAbandoned(id);
}

/** There is one compose surface, so its send state needs one key. */
export const COMPOSE_SEND_KEY = "compose";

/**
 * WHAT THE COMPOSE BUFFER HOLDS, AS AN IDENTITY — computed once here and used at BOTH moments. The press records this
 * beside the sent message's own fingerprint ({@link SendLock.bfp}), and a mount coming back after a reload recomputes
 * it from the restored buffer. Equal means the text on screen is still the message that send is carrying; different
 * means it is something else. ONE FUNCTION, TWO MOMENTS, and that is the point rather than a convenience. The
 * alternative — comparing the buffer against the fingerprint of the mutation AS SENT — cannot work: the press folds
 * the signature into the body and the html and resolves the sending mailbox, none of which is in the buffer, so the
 * comparison would match only for an account that has no signature.
 */

/**
 * A guard that silently does not guard for everybody else is the same defect as one that cannot fire at all, and it
 * is invisible from a test account with no signature set. `null` for an EMPTY buffer, which is not a message and must
 * never match a record: a surface with no compose on it (a reply-only harness, a shell that has never opened one)
 * would otherwise latch on somebody else's record and refuse a press it has no business refusing.
 */
export function composeBufferFingerprint(scope: StorageScope): string | null {
  return composeWordsFingerprint(readComposeDraft(scope));
}

/**
 * THE INLINE FORWARD'S LANE — namespaced so it can never collide with a reply lane (a bare
 * message id) or the compose surface's one key. The same string is the forward's scratch-buffer
 * suffix (`AppShell.openForward` reads the note back through `readReplyDraft(inlineForwardKey(id))`),
 * which is what lets `settle` clear it by the lane alone.
 */
export const inlineForwardKey = (messageId: string): string => `fwd:${messageId}`;

/**
 * Which send state a mutation belongs to — derived, never passed as a key. `send(m)` takes only the mutation plus, at
 * most, WHICH SURFACE is sending: a reply's outcome always lands on the message it answers, and a compose's on the
 * compose surface. The surface argument exists because a FORWARD is one mutation shape sent from two surfaces — the
 * compose form (`ComposeFields.forwardOf`) and the thread's inline dock — and the mutation alone cannot say which
 * editor's button should show "Sending…" and which scratch a confirmation should clear. A surface is a fact the
 * caller alone holds and cannot usefully lie about; the KEY is still derived here, in one place.
 */
export function sendKeyOf(m: MailSend, surface: "compose" | "inline" = "compose"): string {
  // A plan may still be waiting when another reply to this letter goes out.
  if (m.inReplyTo !== null) return m.sendAt ? `later:${m.inReplyTo}` : m.inReplyTo;
  if (surface === "inline" && m.forwardOf != null) return inlineForwardKey(m.forwardOf);
  return COMPOSE_SEND_KEY;
}

/* ── the per-message reply scratch buffer ─────────────────────────────────────────────── */

/**
 * `localStorage` key for a per-message reply draft.
 *
 * It lives beside the send machine rather than in the Write editor because clearing it is part of
 * what "the send landed" MEANS, and that happens in `settle` below — possibly minutes after
 * the editor closed. Keeping the key and the cleanup in one file is also what stops the two
 * from being imported in a cycle.
 */
/** A reply scratch key that names no account starts here: one written before the keys named their owner, or
 * on a surface with no storage owner. Exported so sign-out can sweep them — these hold MAIL TEXT. */
export const REPLY_DRAFT_PREFIX = "ohmail.ui.reply:";
/** …and one that names its account: `<prefix><owner>:<lane>`, so a one-account wipe takes its own. */
export const OWNED_REPLY_DRAFT_PREFIX = "ohmail.ui.reply.";

export const replyDraftKey = (lane: string, owner: StorageScope): string => {
  const suffix = scopeSuffix(owner);
  return owner === null ? `${REPLY_DRAFT_PREFIX}${lane}` : `${OWNED_REPLY_DRAFT_PREFIX}${suffix}:${lane}`;
};

/**
 * THE KEY A LANE IS READ FROM: its account's, or the key that names no account, moved there first. Message and
 * draft ids are random, so only the account that holds a lane can name it; the old copy goes only once the new
 * one is stored, and a refused copy is read where it stands.
 */
function heldLaneKey(
  lane: string,
  owner: string | null,
  key: (lane: string, owner: string | null) => string,
  store: string,
): string {
  const own = key(lane, owner);
  if (owner === null || retiredSignOutStorageHeld()) return own;
  const old = key(lane, null);
  const value = window.localStorage.getItem(own) === null ? window.localStorage.getItem(old) : null;
  if (value === null) return own;
  if (durableSet(own, value, store) !== "stored") return old;
  durableRemove(old, store);
  return own;
}

/**
 * The buffer HOLDS TWO HALVES NOW, and the key it holds them in did not change.
 *
 * Every reply written before the rich editor shipped is a BARE STRING under this key, and the
 * whole point of the buffer is that nobody's half-written sentence is thrown away by a deploy.
 * `parseRichValue` is the shape-based read that makes both readable from one key — see
 * `rich-text.ts` for why it is shape-based and not "did it parse as JSON".
 */
function readReplyRaw(lane: string, owner: StorageScope): string | null {
  return window.localStorage.getItem(heldLaneKey(lane, owner, replyDraftKey, "reply.draft"));
}

export function readReplyDraft(lane: string, owner: StorageScope): RichValue {
  try {
    return parseRichValue(readReplyRaw(lane, owner));
  } catch {
    return EMPTY_RICH; // storage blocked — the editor still works for this session
  }
}

/** The current body and its alternate are written together. Older drafts held the pair in editor metadata. */
export function readReplyVersions(lane: string, owner: StorageScope): DraftVersions | undefined {
  let raw: string | null = null;
  try {
    raw = readReplyRaw(lane, owner);
    const value = raw === null ? null : JSON.parse(raw);
    const alternate: Partial<DraftReplyAlternate> | null | undefined =
      typeof value?.text === "string" ? value.replyAlternate : undefined;
    if (alternate === null) return undefined;
    if (
      (alternate?.shown === "yours" || alternate?.shown === "draft") &&
      typeof alternate.text === "string" &&
      typeof alternate.html === "string"
    ) {
      return versionsOf(
        { shown: alternate.shown, text: alternate.text, html: alternate.html },
        parseRichValue(raw),
      );
    }
  } catch {
    // A plain reply is stored as text.
  }
  const legacy = readReplyMeta(lane, owner).recovery?.draftVersions;
  return legacy ? { ...legacy, [legacy.shown]: parseRichValue(raw) } : undefined;
}

/** The reply still reads as a draft landed in it while it was empty: no words of the person's, and none to keep beside it. */
export function readLandedDraft(lane: string, owner: StorageScope): DraftVersions | undefined {
  try {
    const raw = readReplyRaw(lane, owner);
    if (raw === null || (JSON.parse(raw) as { landed?: unknown } | null)?.landed !== true) return undefined;
    return { yours: EMPTY_RICH, draft: parseRichValue(raw), shown: "draft" };
  } catch {
    return undefined; // A plain reply is stored as text.
  }
}

/**
 * `serializeRichValue` answers `null` for a value with nothing in it, and null REMOVES the key
 * — the buffer's rule has always been that an empty draft stores nothing. It also answers a
 * bare string for a reply with no formatting, so the common case stays readable by a bundle
 * that predates the envelope.
 */
export function writeReplyDraft(
  lane: string,
  value: RichValue,
  owner: StorageScope,
  versions?: DraftVersions,
): boolean {
  const alternate = alternateOf(versions);
  const raw =
    alternate === undefined
      ? serializeRichValue(value)
      : JSON.stringify({
          text: value.text,
          html: value.html,
          replyAlternate: alternate,
          ...(alternate === null && value.text === versions?.draft.text ? { landed: true } : {}),
        });
  // The draft still lives in React state for this session; a jar that refused it no longer
  // passes for one that kept it.
  const key = replyDraftKey(lane, owner);
  const kept = raw === null ? durableRemove(key, "reply.draft") : durableSet(key, raw, "reply.draft");
  // The lane's old copy goes once this one stands, so an emptied reply cannot come back from it.
  if (owner !== null && !retiredSignOutStorageHeld() && (raw === null || kept === "stored")) {
    durableRemove(replyDraftKey(lane, null), "reply.draft");
  }
  return kept === "stored";
}

/**
 * THE PER-MESSAGE EDITOR META — the subject as edited and the signature block's state, beside the body scratch and on
 * its lifecycle (closing the editor kept the body and silently dropped these two, so a struck signature came back and
 * a retitled reply lost its title on reopen). Its own key rather than a field inside the body scratch, because the
 * body's value is shape-based (`parseRichValue`: a bare string or the rich envelope) and growing it a third shape
 * would complicate every reader for two small fields.
 */

/**
 * The LANE is the key, exactly as the body scratch's is: a reply's meta lives under the message id, an inline
 * forward's under `fwd:<id>`, and the compose form's under `draft:<rowId>` — the AUTOSAVED ROW's id, because that is
 * the one handle that survives a reload and names the same message on this device (a content key broke on rich
 * drafts, whose local text and server-derived text legitimately differ). Cleared where the body scratch clears: in
 * `settle`, because "the send landed" means the whole per-message state is spent — and by the draft verbs that end a
 * row's life (`discardDraft`, the compose cancel). `subject` is absent while the derived `Re:` one stands; `sig` is
 * absent while `following` stands — absence IS the resting state, and a meta with neither field stores nothing.
 */
export interface ReplyEditorMeta {
  subject?: string;
  sig?: SignatureState;
  /**
   * The account row this browser last wrote or opened for the lane, at its stored stamp; `holds` hashes
   * its text, `pending` the text of a later save the outbox took and the row was not yet seen holding;
   * `made`: a create of this lane made it; `rev` the row version the lane's words are based on.
   */
  row?: { id: string; at: string; holds?: string; pending?: string; made?: true; rev?: string };
  /** What the editor showed while it held text — see {@link LaneEnvelope}. */
  envelope?: LaneEnvelope;
  /** The recipient fields exactly as the editor showed them, including a half-typed address. */
  envelopeText?: { to: string; cc: string; bcc: string };
  /**
   * The tab this envelope is from (`composerId`) and the words it was written under (`replyContentMarker`). Tabs share a lane: a
   * reload opens neither another tab's words as its own, nor one letter's words to another one's people.
   */
  by?: { tab: string; words: string };
  /** The keys of the creates the lane claims (`draft-creates.ts`), at most eight: keys only, never words. */
  creates?: string[];
  /** A forward lane's kept files once one was removed (`forward-files.ts`); absent: every file. */
  forwardParts?: string[];
  /** The original messages still attached to a compose draft on this device. */
  forwardSources?: ForwardSource[];
  /** Unfinished recipient text kept on this device beside the row's saved addresses. */
  recipientText?: Partial<ReplyEnvelopeEdit>;
  /** Versions and missing picked files kept on this device for a saved compose draft. */
  recovery?: ComposeDraftRecovery;
  /** The time a letter taken back to edit was to go at, and whether leaving it unsent was said. */
  plannedFor?: string;
  plannedTold?: true;
  /** The last press of Send on this row was refused — see {@link RefusedNote}. */
  notSent?: RefusedNote;
}

/**
 * A DRAFT THAT WAS PRESSED SEND AND REFUSED SAYS SO ITSELF: the lane it was pressed on, the refusal's code and the
 * server's own words, and when. Kept with the draft's other notes on this device, so the fact outlives the window
 * that heard the refusal: after a restart the letter still says it did not go, on its Drafts row, and on the line
 * until the person was shown it (`told`). It is no notice kept for later: it ends with the fact, when the letter
 * is sent, changed or thrown away.
 *
 * `rev` is the version of the row's words that was refused. The press writes the row before it sends, a save
 * that was on its way may land beside it, and this device's copy of the row learns of each only afterwards and in
 * no promised order. So for a while after the refusal ({@link REFUSAL_SETTLES_MS}) the version simply follows
 * the row; only a version that moves after that is a change of the letter. A change made inside that while is
 * taken for the press's own: the note then stays until the next change, a new press, or Discard.
 */
export interface RefusedNote {
  lane: string;
  code?: string;
  reason?: string;
  at: string;
  rev?: string;
  /** This device has synced since the refusal, so its copy of the row holds what the press wrote. */
  synced?: true;
  told?: true;
  /** The key the refused send went under: what the outbox gave up under that key is this same letter. */
  key?: string;
  /** The keys earlier presses of this same letter were refused under, newest last, at most eight. */
  earlier?: string[];
  /** The signature this press put under the words, where it put one. */
  sealed?: SealedWords;
}

/**
 * THE SIGNATURE A PRESS ADDED, and the very words it left with it. A press writes the signature into the row's words,
 * so a refused letter comes back with it in the text. It may be taken off again only from these words: a name the
 * person typed, a signature stored since, and words another device wrote are none of the press's.
 */
export interface SealedWords {
  sig: string;
  html?: string;
  /** The plain words as they were sent, the signature under them. */
  body: string;
}

const sealedOf = (v: unknown): SealedWords | null => {
  const s = v as Partial<SealedWords> | null | undefined;
  if (typeof s?.sig !== "string" || s.sig === "" || typeof s.body !== "string") return null;
  return { sig: s.sig, body: s.body, ...(typeof s.html === "string" ? { html: s.html } : {}) };
};

/** How long after a refusal the row's version is still taken for the press's own writes arriving. */
export const REFUSAL_SETTLES_MS = 10 * 60 * 1000;

function refusedNoteOf(v: unknown): RefusedNote | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.lane !== "string" || r.lane === "" || typeof r.at !== "string") return null;
  return {
    lane: r.lane,
    at: r.at,
    ...(typeof r.code === "string" ? { code: r.code } : {}),
    ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
    ...(typeof r.rev === "string" ? { rev: r.rev } : {}),
    ...(r.synced === true ? { synced: true as const } : {}),
    ...(r.told === true ? { told: true as const } : {}),
    ...(typeof r.key === "string" ? { key: r.key } : {}),
    ...(Array.isArray(r.earlier) && r.earlier.every((k) => typeof k === "string") && r.earlier.length > 0
      ? { earlier: (r.earlier as string[]).slice(-8) }
      : {}),
    ...(sealedOf(r.sealed) ? { sealed: sealedOf(r.sealed)! } : {}),
  };
}

/**
 * THE ENVELOPE A LANE WAS WRITTEN UNDER: the sender, the subject on screen and the audience as the
 * editor showed it. A lane promoted after its parent is gone takes these, where the parent can no
 * longer be read. Absent on every lane written before it, which reads as it always did.
 */
export interface LaneEnvelope {
  mailboxId: string;
  /** The mailbox picked to send from, `null` where none was; absent in the notes of an earlier version. */
  picked?: string | null;
  subject: string;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
}

/** An address list read back field-wise; anything else is no list. */
function addressesOf(v: unknown): EmailAddress[] | null {
  if (!Array.isArray(v)) return null;
  const out: EmailAddress[] = [];
  for (const a of v as Array<Record<string, unknown> | null>) {
    if (typeof a?.address !== "string" || a.address === "") return null;
    out.push({ address: a.address, name: typeof a.name === "string" ? a.name : null });
  }
  return out;
}

function envelopeOf(v: unknown): LaneEnvelope | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const to = addressesOf(r.to);
  const cc = addressesOf(r.cc);
  const bcc = addressesOf(r.bcc);
  if (typeof r.mailboxId !== "string" || r.mailboxId === "" || typeof r.subject !== "string") return null;
  if (to === null || cc === null || bcc === null) return null;
  const picked = r.picked === null || typeof r.picked === "string" ? { picked: r.picked } : {};
  return { mailboxId: r.mailboxId, ...picked, subject: r.subject, to, cc, bcc };
}

/** Likewise for the reply editor's metadata half. */
export const REPLY_META_PREFIX = "ohmail.ui.replymeta:";
export const OWNED_REPLY_META_PREFIX = "ohmail.ui.replymeta.";

export const replyMetaKey = (lane: string, owner: StorageScope): string => {
  const suffix = scopeSuffix(owner);
  return owner === null ? `${REPLY_META_PREFIX}${lane}` : `${OWNED_REPLY_META_PREFIX}${suffix}:${lane}`;
};

export function readReplyMeta(lane: string, owner: StorageScope): ReplyEditorMeta {
  try {
    const raw = window.localStorage.getItem(heldLaneKey(lane, owner, replyMetaKey, "reply.meta"));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<ReplyEditorMeta>;
    // Field-wise, like every scratch reader: only the shapes the model names restore.
    const sig = parsed.sig;
    const row = parsed.row;
    const envelope = envelopeOf(parsed.envelope);
    const envelopeText =
      typeof parsed.envelopeText === "object" &&
      parsed.envelopeText !== null &&
      typeof (parsed.envelopeText as Record<string, unknown>).to === "string" &&
      typeof (parsed.envelopeText as Record<string, unknown>).cc === "string" &&
      typeof (parsed.envelopeText as Record<string, unknown>).bcc === "string"
        ? {
            to: (parsed.envelopeText as Record<string, string>).to,
            cc: (parsed.envelopeText as Record<string, string>).cc,
            bcc: (parsed.envelopeText as Record<string, string>).bcc,
          }
        : undefined;
    const parts = parsed.forwardParts;
    const forwardSources = sourcesFromDraft(parsed.forwardSources);
    const recovery = readComposeDraftRecovery(parsed.recovery);
    const notSent = refusedNoteOf(parsed.notSent);
    const recipientText = parsed.recipientText;
    const to = typeof recipientText?.to === "string" ? recipientText.to : undefined;
    const cc = typeof recipientText?.cc === "string" ? recipientText.cc : undefined;
    const bcc = typeof recipientText?.bcc === "string" ? recipientText.bcc : undefined;
    return {
      ...(typeof parsed.subject === "string" ? { subject: parsed.subject } : {}),
      ...(envelope !== null ? { envelope } : {}),
      ...(envelopeText !== undefined ? { envelopeText } : {}),
      ...(typeof parsed.by?.tab === "string" && typeof parsed.by.words === "string"
        ? { by: { tab: parsed.by.tab, words: parsed.by.words } }
        : {}),
      ...(Array.isArray(parts) && parts.length <= 100 && parts.every((id) => typeof id === "string")
        ? { forwardParts: [...parts] }
        : {}),
      ...(forwardSources ? { forwardSources } : {}),
      ...(to || cc || bcc ? { recipientText: { to, cc, bcc } } : {}),
      ...(recovery ? { recovery } : {}),
      ...(typeof parsed.plannedFor === "string" ? { plannedFor: parsed.plannedFor } : {}),
      ...(parsed.plannedTold === true ? { plannedTold: true as const } : {}),
      ...(notSent ? { notSent } : {}),
      ...(typeof row?.id === "string" && typeof row.at === "string"
        ? {
            row: {
              id: row.id,
              at: row.at,
              ...(typeof row.holds === "string" ? { holds: row.holds } : {}),
              ...(typeof row.pending === "string" ? { pending: row.pending } : {}),
              ...(row.made === true ? { made: true as const } : {}),
              ...(typeof row.rev === "string" ? { rev: row.rev } : {}),
            },
          }
        : {}),
      ...(Array.isArray(parsed.creates) &&
      parsed.creates.every((k) => typeof k === "string") &&
      parsed.creates.length > 0
        ? { creates: parsed.creates.slice(-8) }
        : {}),
      ...(sig?.kind === "removed"
        ? { sig: { kind: "removed" as const } }
        : sig?.kind === "edited" && typeof sig.text === "string"
          ? { sig: { kind: "edited" as const, text: sig.text } }
          : {}),
    };
  } catch {
    return {}; // storage blocked — the editor still works for this session
  }
}

export function writeReplyMeta(lane: string, meta: ReplyEditorMeta, owner: StorageScope): boolean {
  // A meta with neither field stores nothing — absence IS the resting state, see above.
  const resting =
    meta.subject === undefined &&
    meta.sig === undefined &&
    meta.row === undefined &&
    meta.envelope === undefined &&
    (meta.creates === undefined || meta.creates.length === 0) &&
    meta.forwardParts === undefined &&
    !meta.forwardSources?.length &&
    meta.recovery === undefined &&
    meta.plannedFor === undefined &&
    meta.notSent === undefined &&
    meta.recipientText === undefined &&
    meta.envelopeText === undefined;
  const key = replyMetaKey(lane, owner);
  const kept = resting
    ? durableRemove(key, "reply.meta")
    : durableSet(key, JSON.stringify(meta), "reply.meta");
  if (owner !== null && !retiredSignOutStorageHeld() && (resting || kept === "stored"))
    durableRemove(replyMetaKey(lane, null), "reply.meta");
  return kept === "stored";
}

/** The lane a draft row's own notes are kept under. */
const draftNotesLane = (rowId: string): string => `draft:${rowId}`;

/** Write a draft row's refusal beside its other notes, or take it off (`null`); the other notes stay. Answers whether the write landed. */
function writeRefusedNote(rowId: string, note: RefusedNote | null, owner: StorageScope): boolean {
  const { notSent: _was, ...rest } = readReplyMeta(draftNotesLane(rowId), owner);
  return writeReplyMeta(draftNotesLane(rowId), note === null ? rest : { ...rest, notSent: note }, owner);
}

/** Every draft row of `owner` whose last press of Send was refused, as this device keeps it. */
function readRefusedNotes(owner: StorageScope): Map<string, RefusedNote> {
  const out = new Map<string, RefusedNote>();
  const drafts = draftNotesLane("");
  for (const lane of replyLanesOf(owner, "meta")) {
    if (!lane.startsWith(drafts)) continue;
    const note = readReplyMeta(lane, owner).notSent;
    if (note) out.set(lane.slice(drafts.length), note);
  }
  return out;
}

/*
 * WHEN ANOTHER WINDOW WRITES THE NOTES. The browser raises `storage` in every window of the origin whose
 * storage a write changed — never in the window that wrote — and `null` for a cleared storage. One window
 * listener for every mounted hook, added with the first subscriber and removed with the last, as the
 * notices' choices do (notices/browser-channels.ts); each listener answers for its own account's keys.
 */
const notesHeard = new Set<(key: string | null) => void>();
function notesStored(event: StorageEvent): void {
  for (const heard of [...notesHeard]) heard(event.key);
}
function hearNotes(heard: (key: string | null) => void): () => void {
  if (notesHeard.size === 0) globalThis.addEventListener?.("storage", notesStored);
  notesHeard.add(heard);
  return () => {
    notesHeard.delete(heard);
    if (notesHeard.size === 0) globalThis.removeEventListener?.("storage", notesStored);
  };
}

/**
 * DROP THE PER-LANE SCRATCH a settled send is done with — the body buffer and the editor meta. Module-level and
 * shared, because two different endings now spend it: a delivery (`settle`) and the server's accepted-pending
 * hand-off, which closes the surface without discharging anything else. A second copy of "which keys is this lane
 * holding" is a second place for a lane to leak a draft that outlives the message it was. Every removal goes through
 * the durable door: a browser that refuses `localStorage` outright holds nothing to remove, and one that refuses a
 * single key says so rather than leaving the pair half-dropped — the body and its meta are one lane's scratch and
 * clear together.
 */
export function clearLaneScratch(
  key: string,
  m: MailSend,
  owner: string | null,
  aboutThisCompose: boolean,
): void {
  if (m.inReplyTo === null) {
    if (key === COMPOSE_SEND_KEY) {
      // The delivered message's row is spent, and so is the block state keyed to it. Unguarded
      // because it is already keyed BY DRAFT ID: it can only ever name the message that went.
      if (m.draftId) writeReplyMeta(`draft:${m.draftId}`, {}, owner);
      /**
       * AND THE SCRATCH ONLY IF THE COMPOSER IS STILL HOLDING THIS MESSAGE. One buffer per
       * account meant "clear the scratch" was "clear whatever is open", so a confirmation
       * arriving while somebody wrote the next message emptied that one. DECIDED BY THE CALLER
       * and handed in: the clear below spends the compose session, one of the two names the
       * question is asked by, so asking again afterwards would answer no about itself.
       * Refusing leaves nothing behind — every door that replaces the form clears the buffer
       * first, so the delivered text is already gone (see `composeStillHolds`).
       */
      if (aboutThisCompose) clearComposeDraft(owner);
      return;
    }
    // The INLINE forward — the lane doubles as the scratch suffix, so the note clears here
    // exactly as a reply's draft does below. The compose form's autosave is deliberately
    // untouched: this send never used the form, and a half-written compose must survive
    // somebody forwarding a message mid-sentence.
    clearReplyLane(key, owner);
    return;
  }
  clearReplyLane(m.inReplyTo, owner);
}

/**
 * THE TWO KEYS ONE LANE HOLDS, dropped together — the body scratch and the editor meta. Its own
 * function because there is now a second ending that spends a lane ({@link
 * promoteOrphanedReplyLane}), and two copies of "which keys is this lane holding" is two places
 * for a lane to leak a draft that outlives the message it was. A lane's old copies go with it.
 */
export function clearReplyLane(lane: string, owner: StorageScope): void {
  for (const who of owner === null || retiredSignOutStorageHeld() ? [owner] : [owner, null]) {
    durableRemove(replyDraftKey(lane, who), "reply.draft");
    durableRemove(replyMetaKey(lane, who), "reply.meta");
  }
}

/** The lanes `owner`'s partition holds a body or a meta for. */
export function replyLanesOf(owner: string | null, half: "body" | "meta"): string[] {
  const prefix = half === "body" ? replyDraftKey("", owner) : replyMetaKey("", owner);
  try {
    return Object.keys(window.localStorage)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  } catch {
    return []; // storage blocked
  }
}

/**
 * MOVE THE OLD LANES `names` ACCEPTS into `owner`'s partition — a mount's sweep over keys written before
 * they named their account. `names` answers whether this mirror holds the lane's parent: a lane it cannot
 * name is never read, moved or promoted.
 */
export function adoptLegacyReplyLanes(names: (lane: string) => boolean, owner: string | null): void {
  if (owner === null) return;
  const lanes = new Set([...replyLanesOf(null, "body"), ...replyLanesOf(null, "meta")]);
  for (const lane of lanes) {
    if (lane === "" || !names(lane)) continue;
    try {
      heldLaneKey(lane, owner, replyDraftKey, "reply.draft");
      heldLaneKey(lane, owner, replyMetaKey, "reply.meta");
    } catch {
      /* storage blocked: nothing moves */
    }
  }
}

/**
 * WHAT A DEAD PARENT STILL LETS US NAME — read by the caller, from the row, in the instant before
 * the mirror tombstones it. A create is refused without a mailbox (400), so this is the whole of
 * whether a lane can be promoted at all.
 */
export interface LanePromotionPlan {
  mailboxId: string;
  subject: string;
  to: readonly EmailAddress[];
  cc: readonly EmailAddress[];
  bcc: readonly EmailAddress[];
  /** The row this browser holds for the lane: the words are written into it, never beside it. */
  rowId: string | null;
  revision?: string;
}

/**
 * PROMOTE, NEVER DROP — a half-written reply whose parent another mail client has taken away.
 *
 * The lane's scratch is read only by the editor that opens ON the parent, so a delete makes the
 * words unreachable. This saves them as a draft naming the dead id as its reply target, or a forward
 * lane's as its original (legal: the FKs are nullable, the delete is soft).
 *
 * THE ORDER IS THE INVARIANT: the lane clears after the row is confirmed and never before, so a
 * refusal leaves the text where it was — unreachable, as today, rather than gone. `owner` is the
 * partition it started in, which a late save still clears.
 */
export async function promoteOrphanedReplyLane(
  lane: string,
  parentId: string,
  plan: LanePromotionPlan | null,
  save: (m: {
    kind: "draft_save";
    draftId: string | null;
    mailboxId: string;
    inReplyToMessageId?: string;
    forwardOfMessageId?: string;
    forwardParts?: string[];
    attachmentNames?: string[];
    ifContentRevision?: string;
    subject: string;
    body: string;
    html?: string | null;
    replyAlternate?: DraftReplyAlternate | null;
    to: EmailAddress[];
    cc: EmailAddress[];
    bcc: EmailAddress[];
  }) => Promise<Pick<MutationResult, "status" | "entityId">>,
  owner: StorageScope,
  recovered: (row: string) => Promise<void>,
): Promise<string | null> {
  const body = readReplyDraft(lane, owner);
  if (body.text.trim().length === 0 || plan === null) return null;
  // A FORWARD LANE SAVES A FORWARD: its note names the original it forwards, never as
  // the message it answers — that would thread a forward onto its original as a reply.
  const forward = lane !== parentId;
  // A forward lane's kept files ride its promoted row, so it still sends only those.
  const meta = readReplyMeta(lane, owner);
  const kept = forward ? meta.forwardParts : undefined;
  const alternate = forward ? undefined : alternateOf(readReplyVersions(lane, owner));
  if (alternate && draftOverCeiling(alternate.text, alternate.html)) return null;
  const names = meta.recovery?.missingAttachmentNames;
  const result = await save({
    kind: "draft_save",
    draftId: plan.rowId,
    ...(plan.revision ? { ifContentRevision: plan.revision } : {}),
    mailboxId: plan.mailboxId,
    ...(forward ? { forwardOfMessageId: parentId } : { inReplyToMessageId: parentId }),
    ...(kept ? { forwardParts: kept } : {}),
    ...(alternate !== undefined ? { replyAlternate: alternate } : {}),
    ...(names?.length ? { attachmentNames: [...names] } : {}),
    subject: plan.subject,
    body: body.text,
    html: body.html ? body.html : null,
    to: plan.to.map((a) => ({ ...a })),
    cc: plan.cc.map((a) => ({ ...a })),
    bcc: plan.bcc.map((a) => ({ ...a })),
  });
  // ADOPTED, not assumed — `compose-autosave`'s rule: without the server's id nothing was
  // created, and clearing here would be the loss this function exists to prevent. An update
  // names the row it wrote.
  const rowId = result.entityId ?? plan.rowId;
  if (result.status !== "confirmed" || !rowId) return null;
  return (await finishOrphanedReply(lane, rowId, owner, recovered)) ? rowId : null;
}

export async function finishOrphanedReply(
  lane: string,
  rowId: string,
  owner: StorageScope,
  recovered: (row: string) => Promise<void>,
): Promise<boolean> {
  /* THE EDITOR META TRAVELS WITH THE TEXT, onto the new row's own lane — `draft:<rowId>`, which is
     what the compose form reads a reopened draft's block state from. The `sig` half is the reason:
     an EDITED signature is the person's words too, and the row has no column for it, so dropping
     the meta here would restore a signature somebody had struck. Written before the old lane is
     cleared: the order is the same invariant as above. */
  const meta = readReplyMeta(lane, owner);
  const versions = readReplyVersions(lane, owner);
  if (
    meta.subject !== undefined ||
    meta.sig !== undefined ||
    meta.envelope !== undefined ||
    meta.recovery !== undefined ||
    versions
  ) {
    const versionsRecovery = versions ? { ...meta.recovery, draftVersions: versions } : meta.recovery;
    const recovery = versionsRecovery?.missingAttachmentNames?.length
      ? { ...versionsRecovery, holdMissingAttachments: true as const }
      : versionsRecovery;
    const stored = writeReplyMeta(`draft:${rowId}`, { ...meta, recovery }, owner);
    if (!stored && recovery?.missingAttachmentNames?.length) return false;
  }
  await recovered(rowId);
  clearReplyLane(lane, owner);
  return true;
}

/**
 * WHAT THE SEND BUTTON SAYS, and what the button wears while it says it — one derivation, both surfaces. The compose
 * form and the thread's inline dock render the same verb in the same six states, and a second copy of "which word
 * goes with which phase" is a second place for the button to claim a delivery that did not happen. That is not
 * hypothetical for one pair in particular: `sent` and `queued` differ by whether the mail is gone, and they are one
 * `?:` apart. `attr` is the value for `data-send`, which is what `packages/ui` paints the state from. Only the three
 * phases the stylesheet names are ever written — a state it has no rule for would be an attribute that changes
 * nothing, which reads in the DOM as a claim the CSS is not making. The not-sent phases deliberately carry none: the
 * button is back at rest and Send is the retry.
 */

/**
 * `scheduled` is COMPOSE-ONLY because a send-later appointment is: the reply scope has no such key, and asking for
 * one would render the key's own name at a reader. The fallback is `sent`, which for a reply is always the true word.
 */
export function sendVerb(
  state: SendState,
  scope: "compose" | "reply",
): { key: "send" | "sending" | "sent" | "scheduled" | "queued"; attr?: "sending" | "sent" | "queued" } {
  // Another message's send: this one has not been pressed, and its button says so.
  if (state.previous === true) return { key: "send" };
  if (state.phase === "sending") return { key: "sending", attr: "sending" };
  if (state.phase === "sent") {
    return state.scheduled === true && scope === "compose"
      ? { key: "scheduled", attr: "sent" }
      : { key: "sent", attr: "sent" };
  }
  if (state.phase === "queued") return { key: "queued", attr: "queued" };
  return { key: "send" };
}

/**
 * MAY THIS COMPOSE BE CANCELLED RIGHT NOW? — one predicate, both consumers, for the same reason
 * {@link canSend} is one. Cancel rode the same lock as the fields, which refused it for exactly
 * the state where cancelling means something: a QUEUED send is on the outbox with nothing on the
 * wire, and withdrawing it is what Cancel is for.
 *
 * `sending` stays refused — the request has left and this device cannot un-send it — and so does
 * a HELD message, whose send may already have delivered and whose row is the account's only
 * record that it happened.
 */
export function canCancel(state: SendState, held: boolean): boolean {
  // Another message's send on the lane leaves this one free to be thrown away.
  return !held && (state.phase !== "sending" || state.previous === true);
}

/**
 * THE COMPOSE LANE'S STATE AS THE MESSAGE ON SCREEN SEES IT — what the composer renders.
 *
 * There is one compose lane, and the hand-off leaves the composer at the press, so the next message
 * can be open in it while the last one is still out ({@link MailSendApi.pressHere} answers which).
 * That press's state is about the message it was for: over another one it said "Sending…", "Not
 * sent…" or "Sent" about mail nobody pressed Send on, and its ending was said nowhere else. So a
 * press that is not the message on screen shows nothing of its own here — its ending is the foot
 * line's (or the toast's) to say. While it is still out, the composer waits on the lane's one lock,
 * read-only, and says only that ({@link SendState.previous}). The unresolved sends the lane holds
 * still ride along, so a message an unverified send names is parked exactly as before (`sendStateFor`).
 */
export function composeStateOnScreen(state: SendState, pressHere: boolean): SendState {
  if (pressHere || state.phase === "idle" || state.phase === "unverified") return state;
  const kept = {
    ...(state.unresolved !== undefined ? { unresolved: state.unresolved } : {}),
    ...(state.session !== undefined ? { session: state.session } : {}),
  };
  if (state.phase === "sending" || state.phase === "queued")
    return { phase: state.phase, previous: true, ...kept };
  return (state.unresolved?.length ?? 0) > 0 ? { phase: "unverified", ...kept } : { phase: "idle", ...kept };
}

/* ── the one rule ─────────────────────────────────────────────────────────────────────── */

/**
 * May this be sent right now? — ONE predicate, every consumer. The button's `disabled` and the
 * state machine's refusal used to be two copies of one rule, and a mutation test proved the
 * cost: deleting the guard inside `useMailSend.send` left every assertion green, because they
 * all went through the button. It judges the MUTATION and not the form, which lets the compose
 * surface express "one of these addresses is a typo" as `to: []` (see `composePlan`) instead of
 * a second predicate only the button would consult.
 */

/**
 * The arms: `sending`/`queued` are locked — a second press mints a second Idempotency-Key, a second reservation, a
 * second delivery. An EMPTY message is locked — empty body AND no attachments ({@link sendNeedsContent}) — except
 * on a forward, below. `failed` is NOT locked: terminal on the server for that draft, so the only way forward is a
 * fresh deliberate send. `unverified` IS locked, only for the messages an unresolved send names. `duplicate` is NOT
 * locked: the server refused THIS message as a copy of one it holds, so the deliberate choice open to the reader is
 * usually an EDIT — a changed message is admitted — and locking would leave no way to make that change. A COMPOSE
 * additionally needs a recipient and a mailbox, refused here rather than on the wire where `POST /drafts` would
 * already have written a row before the send answered 400.
 */

/**
 * A reply needs neither check when its envelope is DERIVED: `Engine.enrich` fills both from the
 * parent, and a parent the mirror does not know produces no effects. A reply whose recipients
 * were EDITED carries an explicit To list. An empty or unparseable set has no recipients in any
 * field (`replyEnvelopePlan`, the same emptying rule as `composePlan)) and is refused here.
 * An omitted To list still lets the engine derive the envelope from the parent.
 */

/**
 * A forward is exempt from the empty-body refusal, and only from that one. Reported from real use: "a fwd mail must
 * also be able to be sent without a message." The refusal was written for the shapes where `body` is the whole
 * message — a reply and a compose — and on a forward the FORWARDED MESSAGE is the content (the server quotes it and
 * streams its attachments from `forwardOf`, which is why the client sends only an id); "pass this along, no comment"
 * is the ordinary case and was the one the lock made unreachable. The discriminator is `forwardOf` itself — a
 * NON-EMPTY string, so the `forwardOf: null` the wire type admits still means "not a forward" and keeps the refusal;
 * reading the field rather than taking a flag keeps this one predicate, since a caller-supplied boolean would be a
 * second place for the lock and the wire to disagree.
 */

/**
 * Nothing else is relaxed: an empty forward with no recipient, no sending mailbox, or on a send in flight is refused
 * exactly as a written one — `forward-send.test.ts` walks all three.
 */
/**
 * DOES THIS STATE'S UNRESOLVED LIST NAME *THIS* MESSAGE? — one answer, both readers. {@link canSend} decides whether
 * the press is refused and {@link sendStateFor} decides whether the surface says anything about it. Two copies of
 * this would be two places for the button and the sentence beside it to disagree, which is the failure the "one rule"
 * header is about. The two states {@link SendState.unresolved} distinguishes are both here. ABSENT means nobody
 * supplied intents — `phaseFor` cannot, it sees a `MutationResult` and not the message it belongs to — and an
 * `unverified` phase with nothing named FAILS CLOSED, exactly as it did before the field existed. PRESENT means the
 * record was read, and only a match counts.
 */
function unresolvedNames(state: SendState, m: MailSend): boolean {
  if (state.unresolved === undefined) return state.phase === "unverified";
  if (state.unresolved.length === 0) return false;
  /**
   * BY SUBJECT, NOT BY FINGERPRINT — see {@link sendSubject}. The fingerprint answers "may this
   * stored key be resumed for this content"; the subject answers "is this the message whose
   * outcome nobody knows", and only the second may decide a refusal. Keying the refusal on the
   * fingerprint made an EDIT an escape from the lock, which is a second delivery by construction.
   */
  /**
   * EVERY NAME, NOT THE PREFERRED ONE — see {@link sendSubjects}, and this line is the measured
   * defect. `sendSubject` prefers the draft row, so a compose recorded as `compose:<session>`
   * before autosave had written anything was named `draft:<id>` half a second later, the two
   * forms could not match, and the surface unlocked for a message it held an unresolved record
   * of. A press with nothing edited then delivered it a second time. A record parks this message
   * when the two sets share a name.
   */
  const subjects = sendSubjects(m, state.session ?? null);
  /**
   * FAIL CLOSED, AND THE TWO STATES THIS DISTINGUISHES ARE NAMED. Empty here means the message
   * could not be named at all — no draft row yet AND no session id (a blocked jar, a hand-built
   * state). With something unresolved on this lane, a message we cannot name is not evidence that
   * it is a different one, and the cost of guessing wrong is a duplicate delivery.
   */
  if (subjects.length === 0) return true;
  /**
   * A RECORD THAT NAMES NOTHING PARKS BY THE ONLY IDENTITY IT HAS, which is the fingerprint it
   * was written under. Such a record was stored before the subject existed; comparing an absent
   * name against a real one is false for every message, so it would have parked NOTHING — a
   * fail-open direction on a duplicate-delivery guard, and one the record's own docblock does not
   * claim. Weaker than the subject, and it is what that record can answer.
   */
  /**
   * COMPUTED ONLY IF A RECORD ACTUALLY NEEDS IT, and that is a cost note rather than a behaviour
   * change: the predicate below reads `fp` in one branch only. `sendFingerprint` now hashes each
   * attachment's CONTENT (it identified a file by byte length, so a replacement of the same size
   * shared an Idempotency-Key), and this function runs on the render path that decides whether
   * Send is pressable — so hashing megabytes of base64 for every record that parks by subject,
   * which is every record a current build writes, would put the whole attachment through a hash
   * on each keystroke. Lazy, memoised for the length of the call, same answer.
   */
  let fp: string | null = null;
  const fpOf = (): string => (fp ??= sendFingerprint(m));
  /**
   * A session match is final; neither the row nor the fingerprint overrides it. A rule used to
   * stand here: where both sides named a draft row and the rows differed, the row decided. It
   * was written for one compose surface reopening drafts under a SINGLE session; the premise is
   * what has been fixed instead — every door that replaces the compose form re-mints the session
   * (`clearComposeDraft` before the seed, in `openDraft`, `writeTo` and the mailto seam), so one
   * session names exactly one message-in-progress.
   */

  /**
   * With the premise gone the rule was a hole in two shapes, both a second delivery. The row moves under one message:
   * a send from saved draft `d1` comes back unverified, the reload restores the same message but autosave had
   * forgotten `d1` and made `d2` — two rows, one message, one session, and the row rule read that as two messages and
   * unlocked Send for a message that may already be in somebody's inbox (`d1` is now adopted on mount,
   * `compose-autosave.ts`; this is the other half). And the content moves: any rule letting a fingerprint difference
   * unlock is the escape the park exists to close — type one character into a message whose outcome nobody knows, and
   * the press mints a fresh key at `crypto.randomUUID()` below. So the intersection is the whole answer; the one
   * weaker comparison is a record that names NOTHING, compared by this build's fingerprint.
   */
  return state.unresolved.some((i) => {
    if (i.subjects.length === 0) {
      return i.fp === fpOf();
    }
    return i.subjects.some((s) => subjects.includes(s));
  });
}

/**
 * THE STATE AS IT APPLIES TO THE MESSAGE ON SCREEN — what a surface renders. `unverified` is a lane-level phase and
 * `SendStatus` renders a warn sentence for it: "We couldn't confirm this send. Check your Sent folder before
 * retrying." That sentence is true of the message the unresolved send belongs to and false of anything written
 * afterwards on the same surface — and with the press no longer refused, leaving it would put a warning about
 * somebody else's mail above a live Send button, permanently. So a surface renders THIS. It hands back the state
 * untouched when the phase names the message, and presents it as `idle` when it does not — the phase only, with
 * `unresolved` carried through, so a `canSend` reading the narrowed state gives the same answer as one reading the
 * original.
 */
export function sendStateFor(state: SendState, m: MailSend): SendState {
  if (state.phase !== "unverified") return state;
  return unresolvedNames(state, m) ? state : { ...state, phase: "idle" };
}

/**
 * A ROW THE SERVER ITSELF MARKED UNVERIFIED, HELD BY THIS COMPOSE: The record in this browser is one witness that a
 * send may already have gone. The SERVER's own `unverified` status on the row is another, and it is the one that
 * survives everything the first does not: a record this browser never wrote (the row the send created for itself,
 * whose id the client never learns), a record lost with the storage it lives in, another device's send. Measured
 * live: such a row is listed in Drafts, opening it took the recovery door, and one press delivered the message a
 * second time while the server held the first as unverified. So a compose HOLDING such a row is refused on the row's
 * status alone, with the same sentence the record produces — `phase` as well as `unresolved`, because the warning
 * renders off the phase (`sendStateFor`) and a lock with no sentence is a button that is broken for no stated reason.
 */

/**
 * Both names go in the intent: the row, and the session holding it, so the refusal matches whether or not the
 * composer has adopted it. A press already in flight is left alone — it is locked for a stronger reason and its own
 * outcome is on its way.
 */
export function heldRowUnverified(
  state: SendState,
  heldRow: string | null,
  hold: Hold,
  session: string | null,
  /**
   * THE MESSAGE THIS REPLY SURFACE IS ANSWERING, when the surface is the inline reply editor.
   *
   * A reply is named `reply:<parent id>` and never by a row ({@link sendSubjects}), so an intent
   * carrying the row alone matched no reply mutation and the warning was dropped over a reply
   * whose own row sat unconfirmed. `null` on the compose surface, which has no such name.
   */
  replyTo: string | null = null,
): SendState {
  if (state.phase === "sending" || state.phase === "queued" || state.phase === "sent") return state;
  if (heldRow === null) return state;
  /**
   * A PROJECTION OF {@link holdOf}, NOT A SECOND READING OF THE ROW. This used to look the row up in the drafts array
   * and apply the status rule itself, which made it the third place that decided what "held" means. It now consumes
   * the answer: the caller asks `holdOf` once and hands it here. `parked` only. `unknown` — a jar this browser cannot
   * read — deliberately does NOT put the warning up or lock the button: a browser that refuses this app its own
   * storage must still be able to send (invariant S(4)). The recovery sites are where `unknown` fails closed.
   */
  if (hold.kind !== "parked") return state;
  /**
   * THE MIRROR'S `sent` IS AUTHORITATIVE OVER THIS BROWSER'S "NOBODY KNOWS": A send commits, `/sync` brings the row
   * back as `sent`, and the tab that owned the response died before it could settle the record. The restored compose
   * is still holding that row, so the status arm parks it — correctly, nothing may WRITE to a sent row — and
   * projecting that park into `unverified` put "We couldn't confirm this send" on screen about a message the mirror
   * says was delivered. A false state is worse than no state: it sends somebody to look for mail that is in their
   * Sent folder, and it refuses the press that would have replayed the original key if it had not been sent. So the
   * WRITE refusal and the SENTENCE part company here, and only here. The hold still says parked, so `holdOf`'s
   * consumers keep their hands off the row; the surface says nothing.
   */

  /**
   * `compose-autosave.ts`'s adoption drops the row and settles the record on the same evidence.
   */
  if (hold.by === "status" && hold.status === "sent") return state;
  /* EVERY NAME THE MESSAGE ON THIS SURFACE ANSWERS TO — the row, the compose session holding it,
     and the message a reply is answering. `unresolvedNames` matches on the shared name, so a name
     missing here is a surface the refusal cannot reach. */
  const subjects = [
    `draft:${heldRow}`,
    ...(session === null ? [] : [`compose:${session}`]),
    ...(replyTo === null ? [] : [`reply:${replyTo}`]),
  ];
  return {
    ...state,
    phase: "unverified",
    unresolved: [...(state.unresolved ?? []), { subjects, fp: "" }],
  };
}

/**
 * WHY the press is refused right now, or `null` for an admitted one — {@link canSend} with the
 * reason kept, so a surface can SAY it instead of presenting a button that is dead for no stated
 * cause. `"locked"` is the machine's own hold (in flight, the sent beat, an unresolved send
 * naming this message); `"needs_content"` is a message with nothing to send — no written body,
 * no attachment, not a forward; `"incomplete"` is a compose still missing a recipient or a
 * sending mailbox, or a reply whose edited recipients emptied. Order matters: a stronger lock
 * outranks a missing word, so a surface never offers "write something" over a send in flight.
 */
export type SendRefusal = "locked" | "too_long" | "needs_content" | "incomplete";

export function sendRefusal(state: SendState, m: MailSend): SendRefusal | null {
  /**
   * `sent` joins the two locked phases: it is the beat between the confirmation and the surface closing, and a press
   * landing inside it would mint a second key for a message already gone. `unverified` IS LOCKED TOO, and it used not
   * to be. An unverified send is a TERMINAL-UNKNOWN state, not a failure: the reservation may already have delivered,
   * and the only thing that makes a retry safe is reusing the key it went under. Leaving Send enabled here let the
   * next press mint a fresh key — and the compose had shed the draft id by then, so the server saw a different draft
   * under a different key and had nothing to collide with. Server uniqueness is `(account_id, idempotency_key)`, so
   * two reservations for one message is not a race: it is the documented behaviour of pressing the button twice. A
   * second copy in somebody's inbox cannot be taken back, which is why this is a lock rather than a warning.
   */
  if (state.phase === "sending" || state.phase === "queued" || state.phase === "sent") return "locked";
  /**
   * THE UNVERIFIED LOCK IS PER MESSAGE, AND IT FAILS CLOSED WHEN NOBODY NAMED ONE: `unverified` locked the whole
   * lane, and for the compose surface a lane is every message this browser will ever write — so one ambiguous
   * delivery disabled Send and Send Later for all future new messages, permanently: the durable record is exempt from
   * the age limit by design, and `stateOf` reads it on every mount. The mailbox was locked out of composing. So the
   * refusal reads {@link SendState.unresolved}, which names the messages an unresolved send belongs to. A press on
   * one of them is refused for exactly the reason it always was; a press on a genuinely different message is not. The
   * two arms below are the two states that field distinguishes, and they must stay apart.
   */

  /**
   * An `unverified` phase with NOTHING named is a state nobody supplied intents for — `phaseFor` cannot, it sees a
   * result and not the message — and it refuses, which is the behaviour before this field existed. `unresolved`
   * present is the answered case, and only a match locks.
   */
  if (unresolvedNames(state, m)) return "locked";
  /* Past the draft ceiling the save is refused, so a send could only deliver older words. The plain
     half only: the sanitizer may shrink pasted markup, and the server's 413 judges that. */
  if (draftOverCeiling(m.body)) return "too_long";
  if (sendNeedsContent(m)) return "needs_content";
  if (m.inReplyTo === null && !m.mailboxId) return "incomplete";
  if ((m.inReplyTo === null || m.to !== undefined) && !hasSendRecipients(m)) return "incomplete";
  return null;
}

/**
 * NOTHING TO SEND — no written body, no attachment, and not a forward (whose content is the
 * forwarded message itself). An attachment IS content: the server posts a blank body beside
 * files (`send-service.ts`, the blank-note arm), and "here is the screenshot" is ordinary mail.
 * One rule, two consumers: {@link sendRefusal} refuses on it, and both send surfaces read it to
 * put the reason on the button and say "Write something or attach a file." on the press.
 */
export function sendNeedsContent(m: MailSend): boolean {
  const isForward = typeof m.forwardOf === "string" && m.forwardOf.length > 0;
  return (
    !isForward &&
    m.body.trim().length === 0 &&
    (m.attachments?.length ?? 0) + (m.draftFiles?.length ?? 0) === 0
  );
}

export function canSend(state: SendState, m: MailSend): boolean {
  return sendRefusal(state, m) === null;
}

/**
 * `MutationResult` → what the editor shows. A pure function because it is the whole
 * correctness of the slice compressed into six lines — "queued must not read as sent",
 * "ambiguous is its own thing" — and a hook is a poor place to keep something that wants
 * asserting one row at a time.
 */
/** A send withdrawn before the wire, by a Cancel this lane did not press: it owes no sentence. */
function cancelledElsewhere(res: MutationResult): boolean {
  return res.status === "rolled_back" && res.error?.code === OUTBOX_WITHDRAWN_CODE;
}

export function phaseFor(res: MutationResult): SendState {
  if (res.status === "confirmed") return IDLE;
  // `send_queued` is the SERVER's own accepted-pending answer (HTTP 202 from the send route past
  // its attempt ceiling): the reservation is committed under this key. Every other queued result
  // is the transport's — the request may never have arrived. See `SendState.accepted`.
  if (res.status === "queued") {
    return res.error?.code === "send_queued" ? { phase: "queued", accepted: true } : { phase: "queued" };
  }
  if (res.error?.code === "send_unverified") return { phase: "unverified" };
  /**
   * THE SERVER REFUSED THIS AS A SECOND COPY OF A MESSAGE IT ALREADY HAS. Its own phase and not `failed`, because
   * "failed" is the product's word for *nothing went out and you may try again*, and here the opposite may be true:
   * something identical was already accepted, possibly delivered, and the one thing the reader must not do is press
   * Send again. Not `unverified` either — that copy tells the reader a Sent-folder probe ran and came back empty, and
   * on this path no probe ran at all. `firstSend` is the fact the sentence turns on and only the server has it:
   * whether the first attempt is known sent, unconfirmed, or still running right now. It is carried as structured
   * detail rather than as prose so the surface can say it in the reader's own language — the server's `message` stays
   * in `reason` for diagnostics, exactly as it does for `failed`.
   */
  if (res.error?.code === "duplicate_send") {
    return {
      phase: "duplicate",
      code: "duplicate_send",
      ...(res.error?.message ? { reason: res.error.message } : {}),
      ...(firstSendStatusOf(res.error?.details) ? { firstSend: firstSendStatusOf(res.error.details)! } : {}),
    };
  }
  return {
    phase: "failed",
    ...(res.error?.message ? { reason: res.error.message } : {}),
    ...(res.error?.code ? { code: res.error.code } : {}),
    ...(refusedForOf(res.error?.details) ? { refusedFor: refusedForOf(res.error!.details)! } : {}),
  };
}

/** Read `{ refusedFor }` out of a refusal's details; a word this build does not know is dropped. */
function refusedForOf(details: unknown): SendState["refusedFor"] {
  const said = (details as { refusedFor?: unknown } | null | undefined)?.refusedFor;
  return said === "recipient" || said === "sender" || said === "size" || said === "limit" ? said : undefined;
}

/**
 * Read `{ firstSend: { status } }` out of a refusal's details, or `undefined`.
 *
 * Defensive by construction: this is wire data, the shell renders a different sentence for each
 * member, and a member this build has not heard of must degrade to the general sentence rather
 * than to a blank line or a thrown render. An unrecognised status is therefore dropped, which is
 * the same rule the organizer reader applies to a refusal reason it does not know.
 */
export function firstSendStatusOf(details: unknown): "sent" | "unverified" | "pending" | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const fs = (details as { firstSend?: unknown }).firstSend;
  if (typeof fs !== "object" || fs === null) return undefined;
  const status = (fs as { status?: unknown }).status;
  return status === "sent" || status === "unverified" || status === "pending" ? status : undefined;
}

/**
 * Which triage states a delivered reply discharges WITH `triage_set: none`: only `reply_later` (Answer Later), whose
 * whole meaning is "a reply is owed". A pin (`resurfaced`) and a booking (`bubbled_up`) are released only by Done,
 * Send + Done or a deliberate read; a plain Send leaves them where they were (owner 2026-10-22). `set_aside` (Parked)
 * and `muted` are statements about the message, which a reply does not undo.
 */
export function clearsTriage(state: string | undefined): boolean {
  return state === "reply_later";
}

/**
 * Retry schedule for a queued send, in ms. Capped and finite-stepped rather than
 * exponential-forever: past ten minutes the server's own verify-by-Sent recovery is what
 * resolves the row, and a client hammering it faster than that buys nothing.
 */
const BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

/**
 * Let the acknowledgement reach the screen before the work starts. `setPhase(key, {phase:"sending"})` is a React
 * state update inside a click handler, committed when the handler RETURNS — and `engine.mutate` was called before
 * that, with a prologue that is not free: enrich, the durable outbox write, and on a send with files base64ing the
 * attachment bytes, all in the same task the commit was waiting on. On the slowest-starting sends the button still
 * said "Send" while the work was under way — the "nothing seems to be happening" of the report, before a single byte
 * reached the network.
 */

/**
 * A TASK boundary, not a frame: `setTimeout(…, 0)` puts the prologue in a later task than the handler and React's
 * commit share, which is the whole ordering guarantee needed. `requestAnimationFrame` was tried and is deliberately
 * not used — a hidden tab throttles the frame clock to nothing and a non-visual host has none, so the one gesture
 * that must never stall would wait on the least reliable timer in the platform. A microtask would not do: microtasks
 * drain before the task ends, so the prologue would still be in front of the commit — which is why the suites' drain
 * helpers flush timers rather than only `Promise.resolve()`.
 */
function afterPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Sending's words, handed in by the mount: the catalogue's reader, and how a time to come is written. */
export interface MailSendText {
  t: Translator;
  scheduleLabel: (when: string, now: Date) => string;
}

/** Only a confirmed reply clears Answer Later. Read the conversation at confirmation,
 * after Send + Done has released its own bookings, since the pile can change during a send. */
function clearAnsweredPile(engine: OhmailEngine, parent: string): void {
  const reader = engine.read();
  const msg = reader.get<EngineMessage>("message", parent);
  if (!clearsTriage(msg?.triage?.state as string | undefined)) return;
  for (const messageId of new Set([parent, ...pileRowIdsOf(reader, parent, "replyLater")])) {
    void engine.mutate({ kind: "triage_set", messageId, state: "none" }, { background: true });
  }
}

export function useMailSend(
  engine: OhmailEngine,
  /** Whose send locks, notes and drafts these are: the mount's storage scope, kept for the life of the mount. */
  scope: StorageScope,
  toast: ToastFn,
  /** The words it speaks: {@link MailSendText}. */
  text: MailSendText,
  /**
   * Close the surface if it is still the one open — see `AppShell.onSendSettled`. The settled
   * MUTATION rides along because the shell's draft bookkeeping needs its `draftId`: a compose
   * send carrying no row made its own, so the row autosave adopted meanwhile is a phantom copy.
   *
   * `aboutThisCompose` is whether the composer is still holding the message that settled, decided
   * where the names are still readable (see `settle`). That judgement is true only of the message
   * that was sent; applied to the draft now open it DELETES that draft's row.
   */
  onSettled: (key: string, m: MailSend, aboutThisCompose: boolean) => void,
  /**
   * THIS LANE'S SEND, ANSWERED ONCE — `true` the moment the engine CONFIRMS it, `false` on any
   * terminal outcome that is not a delivery; a queued or unverified send may never have left.
   * Returning `true` means the CALLER has spoken for this send, so the lane raises no sentence of
   * its own. `phase` names the ending, a send replayed from the last session included, and
   * `detail` carries what the ending names — see {@link OutcomeDetail}.
   */
  onOutcome?: (
    key: string,
    m: MailSend,
    accepted: boolean,
    phase?: SendPhase,
    detail?: OutcomeDetail,
  ) => boolean,
  /**
   * WHICH MESSAGE THE LANE'S SURFACE IS BOUND TO NOW, as a mark compared by identity — the
   * composer's binding epoch (`useComposeAutosave`, moved by every adopt and release). Read at a
   * confirmation and again at its sent beat: a surface that moved in between (the next draft opened
   * in those 600 ms) is no longer the one the confirmation was about, so the beat settles nothing.
   * Absent: nothing moves.
   */
  markOf?: (key: string) => unknown,
  /** Keep recoverable failures on the notice line even when the report was the only surface showing an ending. */
  keepUnshownFailures = false,
  /** The mounted editor's bound row, independent of the shared recovery copy. */
  mountedComposeRow?: () => string | null,
): MailSendApi {
  const { t, scheduleLabel } = text;
  // A send can settle after the window has switched accounts. Its storage still belongs to this mount.
  const owner = useRef<string | null>(usePinnedScope(scope));
  const mountedRow = useRef(mountedComposeRow);
  mountedRow.current = mountedComposeRow;
  const stillHolds = useCallback(
    (held: ComposeHeld): boolean => composeStillHolds(held, owner.current, mountedRow.current),
    [],
  );
  const [states, setStates] = useState<Record<string, SendState>>({});
  /** Keys whose kept-back words were already said — see `absorb`. */
  const saidGoing = useRef(new Set<string>());
  /** `Idempotency-Key → send key` for everything currently queued, so a flush can settle it. */
  const queued = useRef(new Map<string, string>());
  /** `Idempotency-Key → the frozen mutation`, so a late confirmation knows what it delivered. */
  const inFlight = useRef(new Map<string, MailSend>());
  /** Each lane's last press: its key, and whether it minted it (not resumed, not joined). */
  const pressKey = useRef(new Map<string, { key: string; minted: boolean }>());
  /**
   * THE LOCK — a ref, and it has to be, which a test proved rather than a comment claimed. `send` first gated on
   * `states[key]`, i.e. React state captured at RENDER. Two calls inside one tick therefore both read `idle`, both
   * dispatched, and each minted its own Idempotency-Key: two reservations, two deliveries, to a real person. The
   * button's `disabled` does not save you — it only exists after the re-render the second call beat, and a double-tap
   * or any programmatic caller gets there first. Holds every send key that is `sending` OR `queued` — the two phases
   * where an intent is already out under a key. Cleared on any terminal outcome, from whichever path delivered it.
   */
  const locked = useRef(new Set<string>());
  /** Timers that turn a send with no answer into a retryable item-level failure. */
  const sendTimeouts = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(
    () => () => {
      for (const timer of sendTimeouts.current.values()) clearTimeout(timer);
      sendTimeouts.current.clear();
    },
    [],
  );
  /**
   * LANES THE SERVER HAS ACCEPTED — and it is STICKY, which a review had to point out. The 202 is said ONCE, by the
   * request that reserved the send. Every retry after it presents the same key against a live reservation and is
   * answered `in_flight` (409), whose result maps to a plain `queued` with no `accepted` flag — so `setPhase`
   * overwrote the accepted state five seconds after the press and the line went from "the product has this" to "this
   * may not have arrived". That is the collapse the two flavours exist to prevent, running BACKWARDS: the request
   * provably did arrive, because there is a committed reservation, and the surface was saying it might not have. It
   * fired on every accepted send and then persisted, because every later retry is `in_flight` too.
   */

  /**
   * A committed reservation is a fact that cannot become untrue, so the flag is remembered per lane rather than
   * re-derived from each answer. Cleared only on a terminal outcome, beside the lock — the two have the same lifetime
   * for the same reason.
   */
  const accepted = useRef(new Set<string>());
  /**
   * WHICH MESSAGE EACH LANE'S LIVE SEND IS FOR — the composer's two names, taken at the press.
   * A settlement can arrive minutes later, when the surface may hold a different draft entirely;
   * reading the names then reads about THAT draft, which is how finishing one message emptied the
   * one beside it. Compose only: a reply and a forward are named by the message they answer.
   *
   * Spent by {@link settle}. A failed lane keeps its entry until the next press overwrites it —
   * one per lane, and a stale one is readable only by a settlement that cannot happen.
   */
  const sentFor = useRef(new Map<string, ComposeHeld>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef(0);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  /* Held in a ref for `settledRef`'s reason: `settle` and `absorb` are memoized and an outcome
     arrives long after the render that armed it. */
  const outcomeRef = useRef(onOutcome);
  outcomeRef.current = onOutcome;
  const markRef = useRef(markOf);
  markRef.current = markOf;
  /**
   * THE COMPOSE LANE'S LAST PRESS, BY ITS NAMES — {@link sentFor}'s identity, kept until the next
   * press rather than spent by the settlement: what {@link pressHere} and the foot line ask whether
   * the composer still holds.
   */
  const pressedHeld = useRef(new Map<string, ComposeHeld>());
  /**
   * A lane in its sent beat: whether the confirmation was about the surface's message, and the
   * surface's mark then. Its beat settles only while both still hold.
   */
  const beatAbout = useRef(new Map<string, { about: boolean; mark: unknown }>());
  /** The lines mounted per lane, each with its own visibility question — see {@link ShowSend}. */
  const shownLanes = useRef(new Map<string, Set<() => boolean>>());
  /* ── THE SIDEBAR'S FOOT LINE (`SendingLine`) — presentation only, see {@link SendLineItem}. ── */
  const lineSubs = useRef(new Set<() => void>());
  const lineVer = useRef(0);
  const bumpLine = useCallback((): void => {
    lineVer.current += 1;
    for (const cb of [...lineSubs.current]) cb();
  }, []);
  /**
   * THE DRAFTS A REFUSAL LEFT NOT SENT, by row, as this device keeps them with each draft ({@link RefusedNote}):
   * read once, then kept true to the account's copy of the rows ({@link MailSendApi.refused}, the review below)
   * and to the storage's — another window's write is read again here at once ({@link hearNotes}, the effect below).
   * `heardRefusals`: rows whose refusal this window heard itself. Its own line, editor or report said that one, so
   * what the draft keeps of it is not said on the line a second time here.
   */
  const refusals = useRef<Map<string, RefusedNote> | null>(null);
  const refusedRows = useCallback(
    (): Map<string, RefusedNote> => (refusals.current ??= readRefusedNotes(owner.current)),
    [],
  );
  /**
   * Rows whose LAST word on a note is this window's and the storage did not take it: a write that was refused
   * (a storage that refuses) leaves the memory holding what storage never got, and a drop that was refused leaves
   * it holding what storage still got. A re-read after another window's write does not override those rows; every
   * other one follows the storage.
   */
  const unstoredRefusals = useRef(new Set<string>());
  /** A note write's answer, kept against the re-read: landed, the memory's claim ends; refused, it stands. */
  const rememberNoteWrite = useCallback((rowId: string, stored: boolean): void => {
    if (stored) unstoredRefusals.current.delete(rowId);
    else unstoredRefusals.current.add(rowId);
  }, []);
  const heardRefusals = useRef(new Set<string>());
  /** The engine's syncs begun when this window heard a refusal, by row; a sync in the air then holds an answer taken before the refusal, so only a drain SETTLED after the number is proof. A note read from the disk counts from 0. */
  const syncsAtRefusal = useRef(new Map<string, number>());
  /**
   * A press that ended a kept refusal remembers its key and its earlier ones, by row, for this window only,
   * so the note the same letter's next refusal leaves says every press of this letter — one letter, one notice.
   */
  const droppedRefusals = useRef(new Map<string, string[]>());
  /** What this window's presses put under their words, by the key each send went under. */
  const sealedPresses = useRef(new Map<string, SealedWords>());
  /** The row as the account confirmed it, without what this device still owes it. */
  const confirmedRow = useCallback(
    (rowId: string): EngineDraft | undefined =>
      typeof engine.confirmedDraft === "function"
        ? engine.confirmedDraft(rowId)
        : typeof engine.read === "function" && typeof engine.read().get === "function"
          ? (engine.read().get<EngineDraft>("draft", rowId) ?? undefined)
          : undefined,
    [engine],
  );
  /**
   * The row a kept refusal belongs to, while it is a draft that can say so. Not the hold question: a send that
   * takes the row is its next press, and that press ends the note itself. A delivery this device holds the receipt of
   * counts before the account's copy says "sent": another window may have sent the letter meanwhile.
   */
  const refusedDraft = useCallback(
    (rowId: string): EngineDraft | undefined => {
      const row = confirmedRow(rowId);
      return row?.status === "draft" && engine.draftDeliveryConfirmed?.(rowId) !== true ? row : undefined;
    },
    [engine, confirmedRow],
  );
  /**
   * A refusal that names the row it left: the draft says so from here on. A row changed elsewhere is not it.
   * `shown`: the letter's editor said the refusal in place, in a window that is looked at, so the person was shown
   * it. `stands`: it stands somewhere in this window (its editor, or the line); a report alone passes.
   */
  const keepRefusal = useCallback(
    (
      lane: string,
      ended: SendState,
      left: RefusedRow | undefined,
      shown: boolean,
      stands: boolean,
      sendKey: string | undefined,
    ): void => {
      // The press has its answer: what it added is kept with the draft from here on, or nowhere.
      const sealed = sendKey === undefined ? undefined : sealedPresses.current.get(sendKey);
      if (sendKey !== undefined) sealedPresses.current.delete(sendKey);
      if (ended.phase !== "failed" || left === undefined || ended.code === "draft_changed") return;
      /* The keys this row's earlier presses of the letter were refused under, remembered when a press
         ended the last note (see {@link droppedRefusals}): the note this refusal leaves says them too. */
      const earlier = droppedRefusals.current.get(left.rowId);
      const note: RefusedNote = {
        lane,
        at: new Date().toISOString(),
        ...(ended.code !== undefined ? { code: ended.code } : {}),
        ...(ended.reason !== undefined ? { reason: ended.reason } : {}),
        ...(shown ? { told: true as const } : {}),
        ...(sendKey ? { key: sendKey } : {}),
        ...(earlier !== undefined && earlier.length > 0 ? { earlier } : {}),
        ...(sealed !== undefined ? { sealed } : {}),
      };
      refusedRows().set(left.rowId, note);
      // A report alone passes: only an ending that stands somewhere here is not said again by its draft.
      if (stands) heardRefusals.current.add(left.rowId);
      syncsAtRefusal.current.set(left.rowId, engine.drainsBegun?.() ?? 0);
      rememberNoteWrite(left.rowId, writeRefusedNote(left.rowId, note, owner.current));
      bumpLine();
    },
    [engine, refusedRows, bumpLine, rememberNoteWrite],
  );
  /** The rows a report on the screen is saying, each with that report ({@link MailSendApi.reportSays}). */
  const reportedRefusals = useRef(new Map<string, object>());
  const reportSays = useCallback(
    (rows: readonly string[]): (() => void) => {
      const report = {};
      for (const rowId of rows) reportedRefusals.current.set(rowId, report);
      bumpLine();
      return () => {
        for (const [rowId, by] of [...reportedRefusals.current])
          if (by === report) reportedRefusals.current.delete(rowId);
        bumpLine();
      };
    },
    [bumpLine],
  );
  /**
   * A row's kept refusal ends in this window's memory, without a write: what the line, the editor and the
   * report hold of it end with it. The drop writes the ending to the storage; this is for an ending the
   * storage made first (another window, or the clearing) and this window only reads now.
   */
  const endRefusalHere = useCallback((rowId: string): void => {
    refusals.current?.delete(rowId);
    heardRefusals.current.delete(rowId);
    syncsAtRefusal.current.delete(rowId);
    reportedRefusals.current.delete(rowId);
    // The memory of a press this row ended ends with the note; the letter went, or is another now.
    droppedRefusals.current.delete(rowId);
    // What this window's own line still says of that refusal ends with it: the letter went, or is another now.
    for (const [id, e] of [...endedLine.current]) if (e.left?.rowId === rowId) endedLine.current.delete(id);
  }, []);
  /** The letter of this row went, goes again, or is no longer the letter that was refused: its note ends. */
  const dropRefusal = useCallback(
    (rowId: string | null | undefined): void => {
      if (rowId == null) return;
      // Another window's refusal of this row stands on the disk alone: it ends with the same press or delivery.
      const kept = readReplyMeta(draftNotesLane(rowId), owner.current).notSent !== undefined;
      if (!refusedRows().delete(rowId) && !kept) return;
      endRefusalHere(rowId);
      rememberNoteWrite(rowId, writeRefusedNote(rowId, null, owner.current));
      bumpLine();
    },
    [refusedRows, endRefusalHere, rememberNoteWrite, bumpLine],
  );
  /** See {@link MailSendApi.toldRefused}. */
  const toldRefused = useCallback(
    (rowId: string): void => {
      const note = refusedRows().get(rowId);
      if (note === undefined || note.told === true) return;
      const told = { ...note, told: true as const };
      refusedRows().set(rowId, told);
      // Where the storage refuses that it was told, the note itself is still another window's to end.
      writeRefusedNote(rowId, told, owner.current);
      bumpLine();
    },
    [refusedRows, bumpLine],
  );
  /** Mounted foot lines' visibility probes; while none is seen, endings keep #185's toast. */
  const lineProbes = useRef(new Set<() => boolean>());
  const lineSeenNow = useCallback((): boolean => [...lineProbes.current].some((seen) => seen()), []);
  const recovered = useRef(new Map<string, SendLineItem>());
  const reportedRestoredSends = useRef(new Set<string>());
  /** Late-bound: the line's "Sent" beat is declared below. `false`: no seen line can say this letter went. */
  const sayRestoredOnLine = useRef<(m: MailSend | undefined, held: ComposeHeld | undefined) => boolean>(
    () => false,
  );
  /**
   * A SEND THAT ENDED WITHOUT THE WINDOW THAT PRESSED IT: a restart or a reload inside its undo window or while it
   * was leaving, another tab's replay. A letter that went says so as every send does, once and at the moment: on
   * the line for its beat, or in a report where no line can say it. The moment is this window's when its own
   * engine received the answer (`at`), or when it pressed the send or listed it waiting from the outbox. A letter
   * that had gone before this window stood is a letter in Sent, and a start that says "Sent" about it tells the
   * person what they did. Its record goes either way, so no later start says it. Two endings are more than a
   * success and are said regardless: a letter that went with earlier words than its editor held stands until it
   * is let go, because the later words did not go; and a copy that is not in Sent is said with its reason.
   */
  const reportRestoredSent = useCallback(
    (id: string, earlier = false, copy: SentCopyNote | null = null, at?: RestoredEnding): void | false => {
      if (recovered.current.has(id)) return false;
      if (reportedRestoredSends.current.has(id)) return;
      if (earlier && lineProbes.current.size > 0) {
        reportedRestoredSends.current.add(id);
        finishQueuedSend(sentCopyNotesKey(scope), id, "earlier");
        recovered.current.set(id, {
          id: `recovered:${id}`,
          key: COMPOSE_SEND_KEY,
          state: "sent",
          to: null,
          subject: null,
          recovered: "earlier",
          onPresented: () => markQueuedSendNoticePresented(sentCopyNotesKey(scope), id),
          ...(copy ? { copy } : {}),
        });
        bumpLine();
        // A covered notice stays unread. The visible notice acknowledges it for subsequent reloads.
        return false;
      }
      finishQueuedSend(sentCopyNotesKey(scope), id);
      // Its copy's note already stands on the line and names the letter: nothing more to say.
      if (at?.noted && !earlier) return;
      const m = at ? at.m : restoredPress.current.get(id);
      const here = at !== undefined || m !== undefined || ownKeys.current.has(id);
      if (!earlier && copy === null && !here) return;
      reportedRestoredSends.current.add(id);
      const why = copy && sentCopySay(copy, scheduleLabel);
      if (!earlier && !why && sayRestoredOnLine.current(m, at?.held)) return;
      const said = t(earlier ? "compose.toastEarlierWent" : "compose.toastSent");
      if (why) toast(sentCopyReport(said, t(why.key, why.values)), { duration: SENT_COPY_TOAST_MS });
      else toast(said);
    },
    [scope, t, toast, scheduleLabel, bumpLine],
  );
  useEffect(() => {
    let off: (() => void) | undefined;
    const ready = whenComposerReady(() => {
      const check = (changed?: string | null): void =>
        takeQueuedSendNotices(sentCopyNotesKey(scope), composeOrigin(), reportRestoredSent, changed);
      off = onLocalStorageChanged(check);
      check();
    }, scope);
    return () => {
      ready();
      off?.();
    };
  }, [scope, reportRestoredSent]);

  /** The press each lane last sent, frozen: the line names its recipient and Open puts it back. */
  const pressed = useRef(new Map<string, MailSend>());
  /**
   * Lanes whose editor let go at the press (`SendOpts.handOff`): only these, and sends restored from
   * the outbox, are the line's. A send that waited in its editor keeps #185's endings (its line,
   * then the toast once left) — today's behaviour on the unhealthy path.
   */
  const handedOff = useRef(new Set<string>());
  /** Lanes the line says "Sent" for, until {@link SENT_LINE_MS} has passed. A copy note is a letter's own ({@link notes}). */
  const sentLine = useRef(
    new Map<
      string,
      {
        m: MailSend | undefined;
        timer: ReturnType<typeof setTimeout> | null;
        held?: ComposeHeld;
      }
    >(),
  );
  /**
   * Endings the line stands on until opened or dismissed, by item id: the compose lane can hold two,
   * one message's ending standing while the next message goes. `held` names a compose press.
   */
  const endedLine = useRef(
    new Map<
      string,
      {
        lane: string;
        m: MailSend | undefined;
        ended: SendState;
        left?: RefusedRow;
        held?: ComposeHeld;
      }
    >(),
  );
  const endedSeq = useRef(0);
  const noteEnding = useCallback(
    (
      lane: string,
      m: MailSend | undefined,
      ended: SendState,
      left: RefusedRow | undefined,
      held: ComposeHeld | undefined,
      canTakeLine: boolean,
    ): boolean => {
      if (ended.phase === "idle") return false;
      const line = canTakeLine && lineSeenNow();
      const keep =
        keepUnshownFailures &&
        ended.phase === "failed" &&
        ended.code !== "draft_changed" &&
        left !== undefined;
      if (!line && !keep) return false;
      endedSeq.current += 1;
      endedLine.current.set(`${lane}#${endedSeq.current}`, {
        lane,
        m,
        ended,
        ...(left ? { left } : {}),
        ...(held ? { held } : {}),
      });
      bumpLine();
      return line;
    },
    [keepUnshownFailures, lineSeenNow, bumpLine],
  );
  /**
   * A PRESS OF THIS LANE ENDS WHAT THE LINE STOOD ON FOR THE SAME MESSAGE — every ending of a reply's
   * or a forward's lane (the lane is the message), and of the compose lane only the endings of the
   * message this press is ({@link sameComposeMessage}).
   */
  const endLaneOn = useCallback((lane: string, held: ComposeHeld | undefined): boolean => {
    let gone = false;
    for (const [id, e] of [...endedLine.current]) {
      if (e.lane !== lane) continue;
      if (lane === COMPOSE_SEND_KEY && !sameComposeMessage(e.held, held, e.left)) continue;
      endedLine.current.delete(id);
      gone = true;
    }
    return gone;
  }, []);
  const shownNow = useCallback(
    (lane: string): boolean => [...(shownLanes.current.get(lane) ?? [])].some((seen) => seen()),
    [],
  );
  /** The lanes a message of the thread shows: it says its own ending ({@link ShowSend}). */
  const sayingLanes = useRef(new Map<string, number>());
  /**
   * A "Sent" a message of the thread said in the report's place, by lane, with its instant. Should that message
   * leave before anybody could read it (the reader moved on with the press, as a Reply Run does), the report
   * says it after all: a send that went is said once, where the person is.
   */
  const saidInThread = useRef(new Map<string, { at: number; said: string }>());
  /**
   * DOES AN EDITOR SHOW THIS MESSAGE'S SEND? {@link shownNow}, and for the compose lane only while the
   * composer holds the message `held` names: a composer open on the next message registers the lane
   * too, and showing that one is not showing this one. `held` absent: the lane is the message.
   */
  const shownHolding = useCallback(
    (lane: string, held: ComposeHeld | undefined): boolean =>
      shownNow(lane) && (lane !== COMPOSE_SEND_KEY || held === undefined || stillHolds(held)),
    [shownNow, stillHolds],
  );
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const showing = useCallback<ShowSend>(
    (lane, seen, says) => {
      const probe = (): boolean => (seen ? seen() : true);
      const set = shownLanes.current.get(lane) ?? new Set<() => boolean>();
      set.add(probe);
      shownLanes.current.set(lane, set);
      if (says === "ending") sayingLanes.current.set(lane, (sayingLanes.current.get(lane) ?? 0) + 1);
      bumpLine();
      return () => {
        set.delete(probe);
        if (set.size === 0 && shownLanes.current.get(lane) === set) shownLanes.current.delete(lane);
        if (says === "ending") {
          const left = (sayingLanes.current.get(lane) ?? 1) - 1;
          if (left > 0) sayingLanes.current.set(lane, left);
          else {
            sayingLanes.current.delete(lane);
            const beat = saidInThread.current.get(lane);
            saidInThread.current.delete(lane);
            if (beat !== undefined && Date.now() - beat.at < SENT_SEEN_MS) toastRef.current(beat.said);
          }
        }
        bumpLine();
      };
    },
    [bumpLine],
  );
  /** Say "Sent" on the line for a lane it shows, then let it settle away. */
  const sayLineSent = useCallback(
    (lane: string, m: MailSend | undefined, held?: ComposeHeld): void => {
      const was = sentLine.current.get(lane);
      if (was?.timer) clearTimeout(was.timer);
      const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
        if (sentLine.current.get(lane)?.timer === timer) sentLine.current.delete(lane);
        bumpLine();
      }, SENT_LINE_MS);
      sentLine.current.set(lane, { m, timer, ...(held ? { held } : {}) });
      // A restored send names no press: it ends no compose message's ending but its own lane's.
      if (lane !== COMPOSE_SEND_KEY || held !== undefined) endLaneOn(lane, held);
      bumpLine();
    },
    [bumpLine, endLaneOn],
  );
  /* A restored compose send's beat: only where a line is seen and no editor shows that very letter. */
  sayRestoredOnLine.current = (m, held) => {
    if (!lineSeenNow() || shownHolding(COMPOSE_SEND_KEY, held)) return false;
    sayLineSent(COMPOSE_SEND_KEY, m, held);
    return true;
  };
  useEffect(
    () => () => {
      for (const s of sentLine.current.values()) if (s.timer) clearTimeout(s.timer);
    },
    [],
  );
  /**
   * THE LETTERS' COPY NOTES THE LINE STANDS ON, newest first, at most {@link SENT_COPY_NOTES_MAX}: each
   * until its own Dismiss, whatever is pressed, delivered or shown meanwhile. Kept in this browser under
   * the mount's owner ({@link SENT_COPY_NOTES_PREFIX}), so a remount and a reload find them.
   */
  const notes = useRef<readonly SentCopyLineNote[] | null>(null);
  if (notes.current === null) notes.current = readSentCopyNotes(scope) ?? [];
  const noteMailboxes = useRef(new Map<string, string>());
  /** Change the notes over what this browser keeps now (another tab's included), and keep the result. */
  const changeNotes = useCallback(
    (change: (was: readonly SentCopyLineNote[]) => readonly SentCopyLineNote[]): void => {
      const next = change(readSentCopyNotes(owner.current) ?? notes.current ?? []);
      notes.current = next;
      for (const id of noteMailboxes.current.keys()) {
        if (!next.some((note) => note.key === id)) noteMailboxes.current.delete(id);
      }
      writeSentCopyNotes(owner.current, next);
      bumpLine();
    },
    [bumpLine],
  );
  /** A delivered letter's copy note goes on the line, named as it reads now; the same message's ending goes, as with "Sent". */
  const noteLine = useCallback(
    (
      key: string,
      lane: string,
      m: MailSend | undefined,
      held: ComposeHeld | undefined,
      copy: SentCopyNote,
    ): void => {
      if (lane !== COMPOSE_SEND_KEY || held !== undefined) endLaneOn(lane, held);
      const note: SentCopyLineNote = {
        key,
        lane,
        to: firstRecipient(engine, m),
        subject: pressSubject(engine, m),
        note: copy,
        at: Date.now(),
      };
      if (copy.state === "pending" && copy.reason === "full") {
        const parent = m?.inReplyTo ?? m?.forwardOf;
        const reader = typeof engine.read === "function" ? engine.read() : null;
        const mailboxId =
          m?.mailboxId ??
          (m?.draftId ? reader?.get<EngineDraft>("draft", m.draftId)?.mailboxId : undefined) ??
          (parent ? reader?.get<EngineMessage>("message", parent)?.mailboxId : undefined);
        if (mailboxId) noteMailboxes.current.set(key, mailboxId);
      }
      changeNotes((was) => [note, ...was.filter((n) => n.key !== key)].slice(0, SENT_COPY_NOTES_MAX));
    },
    [engine, endLaneOn, changeNotes],
  );
  /** A send restored from the outbox, by its key, as the line last read it: its note names its letter. */
  const restoredPress = useRef(new Map<string, MailSend>());

  /** The lane states as last rendered, for the line's reads between renders. */
  const statesRef = useRef(states);
  useEffect(() => {
    statesRef.current = states;
    bumpLine();
  }, [states, bumpLine]);

  // An answer belongs to the press it settled, even when a newer reply uses the same editor.
  const answeredReply = useCallback((lane: string, key: string) => {
    if (pressKey.current.get(lane)?.key !== key) return;
    setStates((prev) => (prev[lane]?.phase === "unverified" ? { ...prev, [lane]: IDLE } : prev));
  }, []);

  const setPhase = useCallback((key: string, next: SendState) => {
    setStates((prev) => {
      if (next.phase === "idle") {
        if (!(key in prev)) return prev;
        const { [key]: _gone, ...rest } = prev;
        return rest;
      }
      return { ...prev, [key]: next };
    });
  }, []);

  /**
   * The pending BEATS, by lane — the timers that close a surface {@link SENT_BEAT_MS} after its
   * terminal state was shown.
   *
   * Held so they can be cleared on unmount (a timer that fires into a dead tree would run
   * `onSettled` for a surface that is already gone) and re-armed rather than stacked when one
   * lane reaches two beat-worthy states in a row, which a flush can produce.
   */
  const beats = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const beat = useCallback((key: string, then: () => void) => {
    const held = beats.current.get(key);
    if (held !== undefined) clearTimeout(held);
    beats.current.set(
      key,
      setTimeout(() => {
        beats.current.delete(key);
        then();
      }, SENT_BEAT_MS),
    );
  }, []);

  useEffect(() => {
    const held = beats.current;
    return () => {
      for (const timer of held.values()) clearTimeout(timer);
      held.clear();
    };
  }, []);

  /**
   * A send that DID land. The scratch draft goes, the triage debt goes, and the surface
   * closes if it is still the one on screen.
   */
  const settle = useCallback(
    (
      key: string,
      m: MailSend,
      andDone?: SendAndDonePlan,
      earlierWent = false,
      answeredEarlier = false,
      noted: { sendKey: string; note: SentCopyNote } | null = null,
      /** Planned, and cancelled, moved or deleted on another device since: nobody is told that it is planned. */
      endedElsewhere = false,
    ) => {
      const copy = noted?.note ?? null;
      /* THE IDENTITY THE PRESS RECORDED — see {@link sentFor}. The fallback is the mutation's own
         row and no session, which is the most this can know about a settlement no press on this
         mount produced; an unnameable one admits, which is the rule everywhere else here. */
      const held = sentFor.current.get(key) ?? { draftId: m.draftId ?? null, session: null };
      sentFor.current.delete(key);
      /* ── IS THIS SETTLEMENT ABOUT THE MESSAGE THE COMPOSER IS HOLDING? ONE DECISION ─────────
         Taken here, before anything is spent, and carried to both stages: the clear below drops
         the compose session, and the close on the beat would then be asking about a surface whose
         name this very call had removed. A reply and a forward are named by the message they
         answer, which no door can rename, so the question is the compose surface's alone. */
      const aboutThisCompose = key !== COMPOSE_SEND_KEY || stillHolds(held);
      /* AN EDITOR SHOWS THIS SEND only while it holds the message the send was for: a composer open
         on the next message registers the compose lane too, and is not this send's to finish. Asked
         here, before the clear below spends the names it is asked by. */
      const shown = shownNow(key) && aboutThisCompose;
      clearLaneScratch(key, m, owner.current, aboutThisCompose);
      /* SEND + DONE IS ASKED FIRST, before the debt below moves anything: its release is read from
         the mirror NOW. `true` is a release made — it clears the bookings and reads the row, and
         its sentence replaces "Reply sent.". A plain Send releases no
         pin and no booking: only Answer Later is discharged below. */
      /* NO EDITOR SHOWS THIS LANE AND A FOOT LINE IS SEEN: the line finishes it, "Sent", and no
         toast says it twice. Send + Done keeps its Undo toast and gets no "Sent". */
      const onLine = handedOff.current.has(key) && !m.sendAt && lineSeenNow() && !shown;
      // A copy note stands on a seen foot line, whatever shows the lane; a toast says it only where none is seen.
      const copyOnLine = noted !== null && lineSeenNow();
      if (copyOnLine)
        noteLine(
          noted.sendKey,
          key,
          pressed.current.get(key) ?? m,
          key === COMPOSE_SEND_KEY ? held : undefined,
          noted.note,
        );
      const released =
        outcomeRef.current?.(
          key,
          m,
          true,
          undefined,
          andDone ? { andDone, ...(copy && !copyOnLine ? { copy } : {}) } : undefined,
        ) === true;
      if (m.inReplyTo !== null) clearAnsweredPile(engine, m.inReplyTo);

      // Only closing waits for the sent beat. A scheduled message keeps its own wording.
      if ((handedOff.current.has(key) && !shown) || endedElsewhere) {
        /* LET GO AT THE PRESS AND SHOWN BY NO EDITOR: there is no button to say "Sent" on, so
           nothing waits for a beat. Settled now, while the surface is still the one this
           confirmation was decided about — a beat would judge whatever the person opened in its
           600 ms (the next draft) and delete that draft's row as a copy of this one. */
        setPhase(key, IDLE);
        settledRef.current(key, m, aboutThisCompose);
      } else {
        setPhase(key, m.sendAt ? { phase: "sent", scheduled: true } : { phase: "sent" });
        /* THE BEAT CARRIES WHICH MESSAGE THE SURFACE HELD AT THE CONFIRMATION (`markOf`): one that
           moved since is not this send's, and settles nothing — no discard, no clear, no close. */
        const mark = markRef.current?.(key);
        beatAbout.current.set(key, { about: aboutThisCompose, mark });
        beat(key, () => {
          beatAbout.current.delete(key);
          setPhase(key, IDLE);
          settledRef.current(key, m, aboutThisCompose && Object.is(markRef.current?.(key), mark));
        });
      }
      // Send + Done already spoke. Otherwise the lane distinguishes forwarding from replying,
      // and the scheduled time distinguishes making an appointment from delivering a letter.
      if (released || endedElsewhere) return;
      if (onLine && !earlierWent && !answeredEarlier) {
        // The note, when there is one, says "Sent" itself.
        if (!copyOnLine)
          sayLineSent(key, pressed.current.get(key) ?? m, key === COMPOSE_SEND_KEY ? held : undefined);
        return;
      }
      /* A re-press that joined a send already delivered: the earlier words went, the newer did not. */
      if (earlierWent) {
        toast(
          t(
            key === COMPOSE_SEND_KEY
              ? "compose.toastEarlierWent"
              : key.startsWith("fwd:")
                ? "reply.toastForwardEarlierWent"
                : "reply.toastEarlierWent",
          ),
        );
        return;
      }
      /* ANSWERED FROM THE RESERVATION: the server already held this key's send (`firstSend`), so the
         press delivered nothing new, on every lane. A resumed key alone says nothing: it is also the first delivery. */
      if (answeredEarlier && !m.sendAt) {
        toast(t("compose.toastAlreadySent"));
        return;
      }
      const said =
        key === COMPOSE_SEND_KEY
          ? m.sendAt
            ? t("compose.toastScheduled", { when: scheduleLabel(m.sendAt, new Date()) })
            : t("compose.toastSent")
          : key.startsWith("fwd:")
            ? t("reply.toastForwarded")
            : t("reply.toastSent");
      const why = copy && !copyOnLine ? sentCopySay(copy, scheduleLabel) : null;
      if (why) toast(sentCopyReport(said, t(why.key, why.values)), { duration: SENT_COPY_TOAST_MS });
      // The message says "Sent" itself, in its thread: no report says it a second time.
      else if (shown && sayingLanes.current.has(key)) saidInThread.current.set(key, { at: Date.now(), said });
      else toast(said);
    },
    [
      engine,
      setPhase,
      toast,
      t,
      scheduleLabel,
      beat,
      shownNow,
      lineSeenNow,
      sayLineSent,
      noteLine,
      stillHolds,
    ],
  );

  /**
   * AN ENDED SEND'S RECORD GOES, OR IS ASKED AGAIN: the jar keeps a record while its key is owed (a
   * late answer for that key not yet collected), so a refused drop is retried on every engine notify
   * until it takes. Scoped to the key that ended, so a later press of the same words keeps its own.
   */
  const pendingRelease = useRef(new Map<string, { lane: string; fp: string }>());
  useEffect(() => {
    const retire = (key: string) => {
      const record = recordForEndedSend(key, owner.current);
      if (record?.lane !== COMPOSE_SEND_KEY) return;
      clearEndedComposeCopies(
        { draftId: record.draftId, session: record.session ?? null },
        owner.current,
        record.savedDraft,
        record.bfp,
      );
    };
    const off = engine.onComposeConfirmed?.(retire);
    // Boot can finish before this subscription. Leave the answers for the normal collector.
    for (const key of engine.lateResultKeys?.("confirmed") ?? []) retire(key);
    return off;
  }, [engine]);
  const releaseEnded = useCallback(
    (lane: string, fp: string, key: string): void => {
      if (releaseSendLock(lane, fp, sendLockOwed(engine), owner.current, key))
        pendingRelease.current.delete(key);
      else pendingRelease.current.set(key, { lane, fp });
    },
    [engine],
  );
  useEffect(
    () =>
      engine.subscribe(() => {
        for (const [key, r] of [...pendingRelease.current]) {
          if (releaseSendLock(r.lane, r.fp, sendLockOwed(engine), owner.current, key))
            pendingRelease.current.delete(key);
        }
      }),
    [engine],
  );

  /**
   * THE COMPOSE SESSION ID FOR A LANE — the compose surface's, and `null` for every other lane. IT USED TO BE READ
   * ONLY FOR A MESSAGE WITH NO NAME OF ITS OWN, AND THAT WAS THE DEFECT: The old rule was `sendSubject(m, null) ===
   * undefined ? composeSessionId() : null`: a draft-backed compose never touched storage for it, on the reasoning
   * that the row already names the message. The row does name it — but not for the whole of its life. A compose
   * pressed before autosave has written anything is named `compose:<session>`, and the row appears half a second
   * later; with the session unread from that point on, the record and the surface could no longer be shown to be
   * about the same message, and an unresolved send unlocked and went out twice.
   */

  /**
   * So the session is the lane's fact, not the message's: read for the compose surface whatever the message currently
   * carries, and never for a reply or a forward, which are named by the message they answer and cannot be renamed
   * under them. This is the same expression {@link stateFor} uses, in one place, so the record's identity and the
   * surface's cannot drift.
   */
  const sessionOf = useCallback(
    (key: string): string | null => (key === COMPOSE_SEND_KEY ? composeSessionId(owner.current) : null),
    [],
  );

  /**
   * THE UNDO WINDOWS THIS MOUNT HOLDS, by the send's key: each a timer that ends the window. The
   * engine holds the send itself, on disk; these only say when to ask it to go.
   */
  const machineMounted = useRef(true);
  const undoTimers = useRef(
    new Map<
      string,
      {
        lane: string;
        until: number;
        beforePaint?: number;
        doc?: Document;
        start?: () => void;
        cancel?: () => void;
      }
    >(),
  );
  const dropUndo = useCallback((sendKey: string): void => {
    const held = undoTimers.current.get(sendKey);
    if (held === undefined) return;
    held.cancel?.();
    undoTimers.current.delete(sendKey);
  }, []);
  const armUndoRef = useRef<(lane: string, sendKey: string, until: number, beforePaint?: number) => void>(
    () => undefined,
  );
  /**
   * WHEN THE WINDOW OF THIS ANSWER'S SEND ENDS, on this device's clock ({@link SendState.undoUntil}).
   * The engine says how long is left by its own clock; the first reading stands, so a later answer
   * about the same send never moves the instant the person was shown.
   */
  const undoEndOf = (res: MutationResult): number | undefined => {
    if (res.status !== "queued" || res.undoUntil === undefined) return undefined;
    const armed = undoTimers.current.get(res.key);
    if (armed !== undefined) return armed.until;
    return Date.now() + (res.undoLeftMs ?? Math.max(0, res.undoUntil - Date.now()));
  };

  // The editor let go when the outbox took the reply. Only its draft and notice remain.
  const finishPlan = useCallback(
    (res: MutationResult, parent: string, at: string) => {
      const row = res.entityId;
      sealedPresses.current.delete(res.key);
      // Kept whole among the changes not saved, whose own notice says so.
      if (res.replyPlan?.kept || (res.status === "confirmed" && res.replyPlan?.takenBack)) return;
      if (res.status === "confirmed") {
        if (row) writeReplyMeta(draftNotesLane(row), { plannedFor: at }, owner.current);
        clearAnsweredPile(engine, parent);
        toast(t("compose.toastScheduled", { when: scheduleLabel(at, new Date()) }));
      } else if (!cancelledElsewhere(res)) {
        // The draft holds the reply as it was to leave, with the signature chosen for it or without one.
        const lane = row && draftNotesLane(row);
        if (lane)
          writeReplyMeta(
            lane,
            { ...readReplyMeta(lane, owner.current), sig: { kind: "removed" } },
            owner.current,
          );
        const ended = phaseFor(res);
        if (
          (res.error?.details as { timePassed?: boolean } | undefined)?.timePassed ||
          (ended.code === "validation_failed" && Date.parse(at) <= Date.now())
        )
          toast(t("write.later.past"));
        else
          outcomeRef.current?.(
            `later:${parent}`,
            { kind: "mail_send", inReplyTo: parent, sendAt: at, body: "" },
            false,
            ended.phase,
            { ended, shown: false, left: refusedRowOf(res, true) },
          );
      }
    },
    [engine, scheduleLabel, t, toast],
  );

  const absorb = useCallback(
    (key: string, m: MailSend, res: MutationResult) => {
      // Replaced on the wire by a newer press under this key: that press's answer settles the lane.
      if (res.status === "superseded") return;
      // CANCELLED IN ANOTHER WINDOW: the lane ends as this window's own Cancel ends it, silently.
      const withdrawn = cancelledElsewhere(res);
      let next = withdrawn ? IDLE : phaseFor(res);
      // Waiting out its undo window: on disk, not sent, and Undo's to take back until then.
      const windowEnd = undoEndOf(res);
      const armed = undoTimers.current.get(res.key);
      const beforePaint = armed ? armed.beforePaint : res.undoBeforePaintMs;
      if (windowEnd !== undefined) {
        next = { ...next, undoUntil: windowEnd };
        if (beforePaint !== undefined) {
          next.undoBeforePaintMs = beforePaint;
          next.undoMounted = (doc) => {
            const hold = undoTimers.current.get(res.key);
            if (hold?.beforePaint !== undefined) hold.doc = doc;
          };
        }
      }
      /* WHICH MESSAGE THIS ANSWER IS ABOUT, by the names its press recorded — never the surface's
         names now: the composer may hold the next message by the time the answer comes, and a record
         written under that one's session or row would park it for a send it never had. */
      const held = sentFor.current.get(key) ?? { draftId: m.draftId ?? null, session: null };
      const about = key !== COMPOSE_SEND_KEY || stillHolds(held);
      const pressSession = key === COMPOSE_SEND_KEY ? held.session : null;
      /** The row the surface holds for this message, when it still holds the message. */
      const heldRow = (): string | null =>
        key !== COMPOSE_SEND_KEY ? null : about ? readComposeRow(owner.current) : held.draftId;
      if (key === COMPOSE_SEND_KEY && !m.sendAt) {
        if (res.status === "queued") {
          rememberQueuedSend(sentCopyNotesKey(owner.current), res.key, composeOrigin(), {
            draftId: held.draftId ?? res.entityId ?? null,
            fingerprint: recordForEndedSend(res.key, owner.current)?.bfp ?? null,
          });
        } else
          finishQueuedSend(sentCopyNotesKey(owner.current), res.key, withdrawn ? "withdrawn" : undefined);
      }
      if (res.status === "queued") {
        // A waiting send whose newer words were kept back carries the earlier ones: said once.
        if (
          (res.error?.details as { earlierWordsKept?: boolean } | undefined)?.earlierWordsKept === true &&
          !saidGoing.current.has(res.key)
        ) {
          saidGoing.current.add(res.key);
          toast(t("reply.toastEarlierGoing"));
        }
        // Remember the server's 202 the one time it is said, and re-apply it to every later
        // `in_flight` answer for this lane — see {@link accepted}.
        if (next.accepted === true) accepted.current.add(key);
        else if (accepted.current.has(key)) next = { ...next, accepted: true };
        queued.current.set(res.key, key);
        inFlight.current.set(res.key, m);
        /* THE ROW AN ACCEPTED SEND IS ABOUT, BOUND WHILE THE ANSWER IS STILL HERE.
           A queued send is unconfirmed and is parked under the message's names (invariant S(3)).
           The row is one of those names, and for a press that carried none it exists only on the
           server until this result names it — so a reload inside the queued window came back, read
           that row as an ordinary draft, and the next press minted a second key for one message.
           Diagnostic on the record, exactly as everywhere else: nothing chooses a key from it. */
        attachSendLockDraft(
          key,
          sendSubjects(m, pressSession),
          m.draftId ?? res.entityId ?? heldRow(),
          owner.current,
        );
        // STILL LOCKED: the intent is out there under this key and a second press would
        // mint another one. The DURABLE claim stands for the same reason and is what carries
        // that sentence across a reload — see `shell/send-lock.ts`.
        locked.current.add(key);
        if (windowEnd !== undefined) armUndoRef.current(key, res.key, windowEnd, beforePaint);
        else dropUndo(res.key);
      } else {
        dropUndo(res.key);
        queued.current.delete(res.key);
        inFlight.current.delete(res.key);
        locked.current.delete(key);
        // Terminal: the reservation this named is settled, so the fact it was accepted is spent
        // with it. Cleared beside the lock because the two have the same lifetime.
        accepted.current.delete(key);
        /**
         * Terminal — and `unverified` is NOT one of the terminals that spends the key. For
         * `confirmed`, `failed` and `duplicate` the key is spent: whatever it named on the
         * server is its permanent answer, and the next press is a genuinely new send — resuming
         * a spent key would replay the old outcome for ever, a wedged Send button rather than a
         * duplicate. `duplicate` joins them because nothing is pending under it: the server
         * refused and rolled its own reservation back, so the key names nothing and the way
         * forward is an edit — a different message, a different send.
         */

        /**
         * `unverified` means nobody knows whether it delivered. The lock carries the key across a reload, so
         * releasing it is exactly how the next press gets a FRESH key for a message that may already be gone. This
         * branch used to release it ("the server refuses every further send of that draft") — which stopped being
         * true when the compose shed the draft id before re-sending. The key is kept, so a retry reuses it and the
         * server can recognise the reservation; the send parks as needing a check instead of quietly going twice.
         */

        /**
         * The server-side content claim does not change this: an identical second send is refused for an hour
         * whatever key it carries, but "no longer a duplicate" is not "the right answer" — within the hour the kept
         * key REPLAYS the original outcome instead of refusing, and past the hour it is the only thing that still
         * resumes. Belt and braces, and the braces stay.
         */
        // NAMED BY MESSAGE, not by lane. A lane can hold an unresolved record beside this one,
        // and releasing the lane would delete the record saying an earlier message may already
        // have been delivered — see `releaseSendLock`.
        const fp = sendFingerprint(m);
        if (res.status === "confirmed" && key === COMPOSE_SEND_KEY) {
          const record = recordForEndedSend(res.key, owner.current);
          clearEndedComposeCopies(held, owner.current, record?.savedDraft, record?.bfp);
        }
        if (next.phase !== "unverified") releaseEnded(key, fp, res.key);
        // DURABLY, because the phase below is component state: reopening the draft, a reload or
        // another tab all start from `idle`, and each of those is a way back to a send that may
        // already have gone. The lock is the only thing that survives them.
        //
        // The intent rides on the phase as well, so the surface locks THIS message rather than
        // the lane it was written on — `canSend` reads it, and a reload reads it back off disk.
        else {
          markSendLockUnverified(key, fp, owner.current);
          /* AND BIND THE ROW THIS SURFACE IS HOLDING, AT THE MOMENT THE RECORD IS WRITTEN.
             Measured live: a compose pressed with no row of its own is recorded as
             `compose:<session>`, and the armed autosave's row lands either side of this answer.
             The create-time attach (`compose-autosave.ts`) catches the row that lands AFTER;
             this catches the one that landed BEFORE, which nothing did — the record then named
             no row at all, the row sat in Drafts looking ordinary, and reopening it took the
             recovery door and sent the message a second time. `m.draftId` first: it is what the
             press itself carried. */
          /* AND THE ROW THE *ADAPTER* MADE, WHICH NOTHING HERE COULD NAME UNTIL NOW.
             A press that carried no row makes the adapter create one and send THAT; the server
             marks it `unverified` and the client was never told which row it was, so it sat in
             Drafts looking ordinary — reopening it took the recovery door and one press delivered
             the message a second time. `MutationRejectedError.entityId` carries it now
             (`http-adapter.ts`, the `unverified` arm), and it is preferred over the local fallback
             for exactly the case the fallback cannot cover.
             The lane test is gone with it: a reply or a forward pressed with no row has the same
             gap, and the record for those lanes is named by the parent message either way. */
          attachSendLockDraft(
            key,
            sendSubjects(m, pressSession),
            m.draftId ?? res.error?.entityId ?? heldRow(),
            owner.current,
          );
          next = { ...next, unresolved: [{ subjects: sendSubjects(m, pressSession), fp }] };
        }
      }
      if (m.sendAt && m.inReplyTo && res.status !== "queued") {
        setPhase(key, IDLE);
        finishPlan(res, m.inReplyTo, m.sendAt);
        return;
      }
      // A confirmation is the only outcome that does anything beyond the phase, and `settle`
      // is where all of it lives — so a confirmation from a flush minutes later clears the
      // draft and discharges the debt exactly as the first press would have.
      if (res.status === "confirmed") {
        sealedPresses.current.delete(res.key);
        // A `firstSend` under the key this lane's press minted is that press's own delivery, answered late.
        const p = pressKey.current.get(key);
        const earlier = res.firstSend !== undefined && !(p?.minted === true && p.key === res.key);
        const note = sentCopyNoteOf(res);
        const row = m.draftId ?? res.sentDraftId ?? res.entityId;
        dropRefusal(row);
        const delivered = key === COMPOSE_SEND_KEY && row ? { ...m, draftId: row } : m;
        settle(
          key,
          delivered,
          res.andDone,
          earlier && res.earlierWordsKept === true,
          earlier,
          note === null ? null : { sendKey: res.key, note },
          res.planEnded === true,
        );
      } else {
        /* AND THE LANES THAT WILL NEVER CONFIRM SAY SO. A failed, duplicate or unverified send
           is the end of this press; an arm still waiting on it would wait for ever. `queued` is
           not terminal — the flush confirms it later and `settle` answers then. */
        if (next.phase !== "queued") {
          const left = refusedRowOf(res, about);
          // Shown only by an editor holding this send's message — see `settle`.
          const shown = shownNow(key) && about;
          keepRefusal(
            key,
            next,
            left,
            shown && windowLookedAt(),
            shown || (handedOff.current.has(key) && lineSeenNow()),
            res.key,
          );
          /* Said on the foot line when no editor shows the lane and a line is seen; the toast stays
             the fallback for a shell with no line, or one the reader sheet covers. */
          const line =
            !shown &&
            noteEnding(
              key,
              pressed.current.get(key) ?? m,
              next,
              left,
              key === COMPOSE_SEND_KEY ? held : undefined,
              handedOff.current.has(key),
            );
          outcomeRef.current?.(key, m, false, next.phase, {
            ...(left ? { left } : {}),
            ended: next,
            shown,
            ...(line ? { line } : {}),
          });
        }
        setPhase(key, next);
      }

      /**
       * An accepted-pending send does not close the surface, and the first version did. It ran
       * `settledRef.current(key, m)` on the beat, reasoning the server holds a committed
       * reservation so the editor has nothing left to hold. Both halves wrong, caught by review.
       * First, that callback is not "close the surface": `AppShell.onSendSettled` fires on a
       * CONFIRMATION and on nothing else — it marks the answered message READ, steps the
       * Reply Run past the item, drops a drafted alternative, and
       * discards the stranded row a recovery compose was seeded from; every one of those states
       * "this was answered" about a message that may never have left.
       */

      /**
       * Second, "the draft row carries it from here" does not hold for an INTERACTIVE send: nothing server-side picks
       * that row up — `claimDue` requires `send_at` AND `send_key` non-null and a manual send has neither, and the
       * recovery arm that does claim a row runs verify-by-Sent, which never re-submits. The only resolver of an
       * interactive accepted-pending send is the retry driver in THIS hook, which lives as long as this surface's
       * session; closing the surface would hand the message to a resolver that does not exist. So both queued
       * flavours keep their surface, and the difference stays in the sentence — the lane locked and its durable key
       * claimed, because the intent is out there under it and a second press would be a second delivery.
       */
    },
    [
      settle,
      finishPlan,
      setPhase,
      toast,
      t,
      releaseEnded,
      shownNow,
      noteEnding,
      stillHolds,
      dropUndo,
      keepRefusal,
      dropRefusal,
      lineSeenNow,
    ],
  );

  /**
   * HANDING A LIVE MOUNT'S OWN LATE RESULT BACK TO IT: `flushPending()` is DESTRUCTIVE: whatever it returns is gone
   * from the engine. The restore collector below used to pull everything and then SKIP any key this mount was
   * tracking, on the reasoning that such a key is `flush`'s business — but by then the answer had been consumed and
   * `flush` would never see it. Nothing was left anywhere: no pending mutation, no late result, no answer. The
   * compose stayed `queued` for the rest of the session, every field and Cancel disabled, for a message that HAD been
   * delivered — and the only exit was a reload, which is where a second Idempotency-Key comes from. So the collector
   * routes by OWNERSHIP: a result whose key this mount owns is handed to exactly the code path its own press would
   * have run.
   */

  /**
   * This is that path, kept in a ref because the collector's effect must not re-subscribe every time a callback
   * identity moves.
   */
  const absorbOwn = useRef<(res: MutationResult) => boolean>(() => false);
  /**
   * A SEND ANSWERED AHEAD OF ITS ROUND: `flush` hears a whole round of waiting changes at once, the reading after it
   * included, and a delivered reply kept saying "Not sent yet" for as long. The engine names each answer as it comes; a
   * confirmation ends its lane then, and the round's own word of it is spent. Only while this mount stands; a send
   * whose Undo is still shown keeps to its round.
   */
  const answerAhead = useRef<(res: MutationResult) => void>(() => undefined);
  const answeredAhead = useRef(new Set<string>());
  /** The restore collector's pull, for a send this mount did not press that was just let go ({@link sendAsked}). */
  const pullLate = useRef<() => Promise<void>>(async () => undefined);

  const flush = useCallback(async (): Promise<void> => {
    timer.current = null;
    if (queued.current.size === 0) return;
    const results = await engine.flushPending();
    let stillQueued = false;
    for (const res of results) {
      const key = queued.current.get(res.key);
      const m = inFlight.current.get(res.key);
      // A queued mutation that is not one of ours (a move that failed offline, say) is
      // drained by the same call and is none of this state machine's business.
      // A restored send is read through its record; any other verb is none of this machine's business.
      if (!key || !m) {
        adoptForeign.current(res);
        continue;
      }
      absorb(key, m, res);
      // A send in its undo window has its own timer; the backoff is for one that waits on the wire.
      if (res.status === "queued" && res.undoUntil === undefined) stillQueued = true;
    }
    if (stillQueued) {
      const wait = BACKOFF_MS[Math.min(attempt.current, BACKOFF_MS.length - 1)]!;
      attempt.current += 1;
      timer.current = setTimeout(() => void flushRef.current(), wait);
    } else {
      attempt.current = 0;
    }
  }, [engine, absorb]);
  /* The timer runs the newest `flush`, so a callback that changes identity never strands a queued send. */
  const flushRef = useRef(flush);
  flushRef.current = flush;

  /**
   * THE WINDOW ENDS: the engine lets the send go and one flush puts it on the wire, where it is
   * answered like any send. The lane says "sending" from here: Undo is no longer offered.
   */
  /** The lane's window is over: it says "sending" from here, and Undo is no longer offered. */
  const windowOver = useCallback((lane: string): void => {
    setStates((prev) => {
      const at = prev[lane];
      if (at === undefined || at.undoUntil === undefined) return prev;
      return { ...prev, [lane]: { phase: "sending", since: Date.now() } };
    });
  }, []);
  /** The window of this key's send is over, by the engine too. `false`: this mount holds no window for it. */
  const closeWindow = useCallback(
    (sendKey: string): boolean => {
      const held = undoTimers.current.get(sendKey);
      if (held === undefined) return false;
      dropUndo(sendKey);
      engine.endUndoWindow?.(sendKey);
      // The lane says so only while this is still its send: a newer press on the lane has its own window.
      if (queued.current.get(sendKey) === held.lane) windowOver(held.lane);
      return true;
    },
    [engine, dropUndo, windowOver],
  );
  /** One flush now, ahead of the backoff: the sends whose window just ended go. */
  const flushNow = useCallback((): Promise<void> => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    return flushRef.current();
  }, []);
  const endUndo = useCallback(
    (sendKey: string): void => {
      if (!closeWindow(sendKey)) return;
      if (queued.current.has(sendKey)) void flushNow();
      else {
        bumpLine();
        void pullLate.current();
      }
    },
    [closeWindow, flushNow, bumpLine],
  );
  armUndoRef.current = (lane, sendKey, until, beforePaint) => {
    if (beforePaint !== undefined) {
      // The durable answer can arrive after this mount has gone. No render will follow.
      if (!machineMounted.current) {
        engine.startUndoWindow(sendKey);
        return;
      }
      if (undoTimers.current.has(sendKey)) return;
      // Bound the wait from the durable answer, even if the card has yet to commit.
      const start = (): void => {
        if (undoTimers.current.get(sendKey) !== held) return;
        engine.startUndoWindow(sendKey);
        const until = Date.now() + beforePaint;
        armUndoRef.current(lane, sendKey, until);
        setStates((prev) => {
          const at = prev[lane];
          if (at?.undoBeforePaintMs === undefined) return prev;
          return {
            ...prev,
            [lane]: { ...at, undoBeforePaintMs: undefined, undoMounted: undefined, undoUntil: until },
          };
        });
      };
      const fallback = setTimeout(start, UNDO_PAINT_LIMIT_MS);
      const held = { lane, until, beforePaint, start, cancel: () => clearTimeout(fallback) };
      undoTimers.current.set(sendKey, held);
      return;
    }
    dropUndo(sendKey);
    const wait = Math.max(0, until - Date.now());
    const timer = setTimeout(() => endUndo(sendKey), wait);
    undoTimers.current.set(sendKey, { lane, until, cancel: () => clearTimeout(timer) });
  };
  useEffect(() => {
    for (const [sendKey, held] of undoTimers.current) {
      const { start, cancel } = held;
      if (!start || states[held.lane]?.undoBeforePaintMs === undefined) continue;
      held.start = undefined;
      // A card registers during layout. If it is already gone, keep the ordinary countdown.
      const stopPaint = afterUndoPaint(held.doc, start);
      held.cancel = () => {
        cancel?.();
        stopPaint();
      };
    }
  }, [states]);
  /**
   * THE WINDOW ENDS EARLY, on the word of whatever shows the send: the page is being left, or on a
   * phone the app goes to the background, where timers stop. The person has passed on Undo and the
   * message goes now, as a plain Send would have. What the page cannot finish, the next start sends
   * under the same key.
   */
  const sendNow = useCallback(
    (lane: string): void => {
      for (const [sendKey, held] of [...undoTimers.current]) if (held.lane === lane) endUndo(sendKey);
    },
    [endUndo],
  );
  /** The presses whose send is still being written to the outbox: none of them has a window to end yet. */
  const pressing = useRef(new Set<Promise<void>>());
  /** See {@link MailSendApi.sendAsked}. This mount's own press is flushed as its window's end flushes it. */
  const sendAsked = useCallback(
    async (key: string): Promise<boolean> => {
      if (typeof engine.sendAsked !== "function" || !engine.sendAsked(key)) return false;
      if (queued.current.has(key)) await flushNow();
      else await pullLate.current();
      return true;
    },
    [engine, flushNow],
  );
  /** See {@link MailSendApi.sendAllNow}. */
  const sendAllNow = useCallback(async (): Promise<boolean> => {
    await Promise.all([...pressing.current]);
    for (const sendKey of [...undoTimers.current.keys()]) closeWindow(sendKey);
    if (queued.current.size > 0) await flushNow();
    // A letter pressed before a reload is none of this mount's own: the restored send's pull sends it, or already does.
    const own = queued.current;
    if ([...durableSends(engine).keys].some((key) => !own.has(key))) await pullLate.current();
    return pressing.current.size === 0 && durableSends(engine).keys.size === 0;
  }, [closeWindow, engine, flushNow]);
  useEffect(() => {
    const timers = undoTimers.current;
    machineMounted.current = true;
    return () => {
      machineMounted.current = false;
      for (const [key, held] of timers) {
        held.cancel?.();
        if (held.beforePaint !== undefined) engine.startUndoWindow(key);
      }
      timers.clear();
    };
  }, [engine]);

  /**
   * FLUSH'S OWN PER-RESULT WORK, reachable from the restore collector — see {@link absorbOwn}.
   *
   * The SAME `absorb`, and the retry timer re-armed on a still-queued answer exactly as `flush`
   * does it, because a result handed over is a result `flush` will not see and everything `flush`
   * would have done for it has to happen once. Assigned during render rather than in an effect so
   * the collector never holds a stale closure over `absorb`.
   */
  absorbOwn.current = (res: MutationResult): boolean => {
    const key = queued.current.get(res.key);
    const m = inFlight.current.get(res.key);
    if (!key || !m) return false;
    absorb(key, m, res);
    if (res.status === "queued") arm();
    return true;
  };

  /**
   * AN ANSWER NO PRESS ON THIS MOUNT OWNS — a restored send's — read through its record. Both
   * destructive pulls reach it: the restore collector, and `flush`, which consumed it too and used
   * to skip it, losing a restored Send + Done's release and its settlement.
   */
  const adoptForeign = useRef<(res: MutationResult) => void>(() => {});
  adoptForeign.current = (res: MutationResult): void => {
    if (res.status === "superseded" || answeredAhead.current.delete(res.key)) return;
    const restored = restoredPress.current.get(res.key);
    restoredPress.current.delete(res.key);
    if (res.replyPlan) {
      expireSendLock(res.key, sendLockOwed(engine), owner.current);
      finishPlan(res, res.replyPlan.parent, res.replyPlan.at);
      return;
    }
    const notesKey = sentCopyNotesKey(owner.current);
    const withdrawn = cancelledElsewhere(res);
    const receiptKey =
      res.status === "confirmed"
        ? finishQueuedSend(notesKey, res.key, res.earlierWordsKept ? "earlier" : "sent")
        : null;
    if (res.status !== "confirmed" && res.status !== "queued") {
      finishQueuedSend(notesKey, res.key, withdrawn ? "withdrawn" : undefined);
    }
    // At any age: see `recordForEndedSend`.
    const record = recordForEndedSend(res.key, owner.current);
    if (record === null) {
      if (receiptKey !== null)
        takeQueuedSendNotices(
          notesKey,
          composeOrigin(),
          (id, earlier) =>
            reportRestoredSent(id, earlier, null, { m: restored, held: undefined, noted: false }),
          receiptKey,
        );
      return;
    }
    /* WHICH SURFACE THIS ANSWER MAY SPEAK TO, asked ONCE because both endings below need it
       and for the same reason. The full argument is in the confirmed arm, where this test was
       written; the short form is that the record names the message it was minted for and the
       surface names what it holds now, so "different" means this answer is about a message
       this compose no longer holds and the screen must be left alone. A record with NO
       session is not a mismatch — a build or a lane that never had one is not evidence of a
       different message. */
    const ownReceipt = receiptKey !== null && ownsQueuedSend(notesKey, res.key, composeOrigin());
    const speaksForScreen =
      record.lane !== COMPOSE_SEND_KEY ||
      record.session === undefined ||
      record.session === composeSessionId(owner.current) ||
      (ownReceipt && record.draftId !== null && mountedRow.current?.() === record.draftId);
    /** The record's names as a press's, for the foot line's own question — the same test. */
    const recordHeld: ComposeHeld | undefined =
      record.lane === COMPOSE_SEND_KEY ? { draftId: null, session: record.session ?? null } : undefined;
    if (res.status === "confirmed") {
      sealedPresses.current.delete(res.key);
      const row = record.draftId ?? res.sentDraftId ?? res.entityId ?? null;
      dropRefusal(row);
      if (recordHeld !== undefined) {
        clearEndedComposeCopies(
          { ...recordHeld, draftId: row },
          owner.current,
          record.savedDraft,
          record.bfp,
        );
      }
      /* THE INTENT IT WAS PRESSED WITH, from the send's own row: the door reads the release now,
         whichever surface is on screen, because the release is about the source, not the composer. */
      const copy = sentCopyNoteOf(res);
      // Keep the copy warning even if the recovered line is covered during startup.
      const copyOnLine = copy !== null && (lineSeenNow() || (ownReceipt && lineProbes.current.size > 0));
      if (copyOnLine) noteLine(res.key, record.lane, restored, recordHeld, copy);
      if (res.andDone !== undefined) {
        outcomeRef.current?.(record.lane, { kind: "mail_send" } as unknown as MailSend, true, undefined, {
          andDone: res.andDone,
          ...(copy && !copyOnLine ? { copy } : {}),
        });
      }
      /**
       * THE SEND COMPLETED WHILE NOBODY WAS LISTENING. The surface bound to that message is told, with the row
       * the send was delivered from, so it can end the way a live confirmation ends it. AND THE RECORD IS LEFT
       * STANDING, which is the opposite of what `flush` does on the same status — measured, not chosen. Releasing
       * here made "a reload inside the queued window cannot deliver the same mail twice" deliver twice: the
       * replay had already put the mail out under key K, the release freed K, and the press that followed minted
       * a SECOND key for a message the server had no way left to recognise. Two mails to a real person, from the
       * fix meant to stop the spare draft row. The asymmetry is the difference between the two paths, not an
       * oversight.
       */

      /**
       * `flush` releases because the surface that pressed is right there and clears itself in the same beat, so
       * the key can go. This pass speaks for a surface it cannot see: settling is a message it sends, never a
       * fact it can check. So the only durable evidence that this message has ALREADY GONE stays in the jar, and
       * a press of the same message resumes K and is replayed rather than re-sent. A different message is
       * unaffected — it has a different fingerprint, and the next press sweeps this record as spent.
       */

      /**
       * WHICH COMPOSE THIS ANSWER IS FOR, AND THE ONE IT IS NOT: `settleCompose`'s `sentByMirror` arm CLEARS the
       * form unconditionally — right on the live path, where the surface being cleared is the one that pressed.
       * Here it is not: a contact's Write or a mail link re-mints the compose session and puts a DIFFERENT
       * message on the same lane while the replay is still out there, and settling then wipes words nobody has
       * sent. Measured — the case in the trace file read `expected '' to be 'Wann kommt der Ofen?'` before this
       * guard, which is a data loss the person cannot undo and cannot see the cause of. This pass opened that
       * route; it closes it. The record names the message it was minted for; the surface names what it holds now.
       * Equal means the answer is about what is on screen.
       */

      /**
       * Different means it is about a message this surface no longer holds, and the only correct action is to
       * leave the screen alone — the record stays, so the message it names is still recognised if it comes back,
       * and the diagnostic says so rather than the seam going quiet. A record with NO session is not a mismatch;
       * it is a build or a lane that never had one (a reply and a forward are named by the message they answer,
       * which no re-mint can change). Those settle as before: a rule that fails closed needs the state it fails
       * closed ON to be distinguishable from "this shell has no such thing".
       */
      /* A restored send that went finishes on the foot line, where it said "Sending…", for the line's beat —
         also when the composer holds another message, which is not this one's to finish. Its note, when it has
         one, says so; a release that says "Sent" itself (Send + Done) is the only one to say it. */
      const ending: RestoredEnding = {
        m: restored,
        held: recordHeld,
        noted: copyOnLine || res.andDone !== undefined,
      };
      if (receiptKey !== null) {
        if (ownReceipt) {
          takeQueuedSendNotices(
            notesKey,
            composeOrigin(),
            (id, earlier) => reportRestoredSent(id, earlier, copy, ending),
            receiptKey,
          );
        }
      } else if (
        recordHeld !== undefined &&
        speaksForScreen &&
        res.sentDraftId !== undefined &&
        !res.andDone
      ) {
        if (!copyOnLine) reportRestoredSent(res.key, res.earlierWordsKept, copy, ending);
      } else if (!res.andDone && !copyOnLine && lineSeenNow() && !shownHolding(record.lane, recordHeld)) {
        sayLineSent(record.lane, restored, recordHeld);
      }
      if (!speaksForScreen) {
        console.warn(
          "ohmail: send_settled_unbound — a send settled for a compose this surface no longer " +
            `holds (lane "${record.lane}"); the message on screen is a different one and was ` +
            "left alone",
        );
        return;
      }
      /* A REPLY'S OR AN INLINE FORWARD'S SCRATCH GOES AS THE LIVE PATH'S DOES (`settle`): the send
         it held has gone, and words left in the dock are one press from a second copy. */
      if (record.lane !== COMPOSE_SEND_KEY) {
        clearLaneScratch(
          record.lane,
          {
            kind: "mail_send",
            inReplyTo: record.lane.startsWith("fwd:") ? null : record.lane,
          } as unknown as MailSend,
          owner.current,
          true,
        );
      }
      settledRef.current(
        record.lane,
        {
          kind: "mail_send",
          draftId: row,
        } as unknown as MailSend,
        /* THIS PASS'S OWN VERDICT, WHICH IS THE SAME QUESTION — `speaksForScreen` above is
         `composeStillHolds` read off the record instead of off a press, and a settlement
         that failed it never reaches this line. The record's `draftId` is deliberately not
         consulted: it is a diagnostic (`attachSendLockDraft`) that can name the row the
         ADAPTER made for a press carrying none, which this surface never adopted. */
        true,
      );
      // Once the replay has cleared the dock, its expired claim can go. Other lanes may still be owed.
      if (recordHeld === undefined) expireSendLock(res.key, sendLockOwed(engine), owner.current);
      return;
    }
    if (res.error?.code === "send_unverified") {
      /* NOBODY KNOWS, and that is the one outcome the record must outlive — see
         `SendLock.unverified`. The row the send made for itself is bound to it here for the
         same reason `absorb` binds it: the drafts list must be able to name the message. */
      markSendLockUnverified(record.lane, record.fp, owner.current);
      if (res.entityId) {
        const names: string[] = [];
        if (record.subject !== undefined) names.push(record.subject);
        if (record.session !== undefined) names.push(`compose:${record.session}`);
        attachSendLockDraft(record.lane, names, res.entityId, owner.current);
      }
      // AND IT IS SAID, as a live unverified ending is: before, a restored one said nothing at all.
      reportRestored(record.lane, { phase: "unverified" }, undefined, recordHeld, restored);
    } else if (res.status !== "queued") {
      /**
       * Everything else releases and reports. A settled late result ends the record it names as the live press
       * ending does: `confirmed` settles, `unverified` parks, everything else releases and reports. The key is
       * spent and nothing was delivered: a replayed `mail_send` refused non-retryably (`send_failed`, or a typed
       * 409 such as `mailbox_disabled`) is abandoned by the engine and handed back `rolled_back` — an answer that
       * MIGHT have delivered is `send_unverified`, the arm above. So nothing is left for this record to protect,
       * and leaving it standing was the whole defect: `restoredPending` reads it for seven days, and the shell
       * renders every field, Send AND Cancel inert under "still being sent from your last session" — for a send
       * that is over and did not go.
       */

      /**
       * `releaseSendLock` filters by `(lane, fp)`, so an unresolved record for a DIFFERENT message on the same
       * lane is untouched.
       */

      /* `queued` is NOT one of these, for the reason the live path branches on it first: a
         queued result is the ABSENCE of an answer — the verb is back on the outbox and the
         hold is still true. Such a result reaches this loop only through the timed-out
         dispatch's own recorder, and releasing on it would free a key a request still on the
         wire is carrying — a second key for a message that may yet be delivered. Nothing
         beyond the release and the sentence: settling is the `confirmed` ending, and the row
         the adapter made for a press that carried none is not adopted here. */
      releaseEnded(record.lane, record.fp, res.key);
      /* The live path's own failure sentence, on the surface this answer is about: without it
         the composer comes back editable saying nothing, which is a message the person
         pressed Send on and no account of what happened to it. A Cancel says nothing. */
      const ended = withdrawn ? IDLE : phaseFor(res);
      // The draft keeps its refusal whichever screen this answer speaks to.
      keepRefusal(
        record.lane,
        ended,
        refusedRowOf(res, true),
        speaksForScreen && shownHolding(record.lane, recordHeld) && windowLookedAt(),
        shownHolding(record.lane, recordHeld) || lineSeenNow(),
        res.key,
      );
      if (speaksForScreen) setPhase(record.lane, ended);
      // And the lane's owner hears it as the live path's owner does: this send is over, not sent.
      // The replay's own row, for the surface this answer speaks to and no other.
      reportRestored(
        record.lane,
        ended,
        speaksForScreen ? refusedRowOf(res, true) : undefined,
        recordHeld,
        restored,
      );
    }
  };
  /**
   * A restored send's terminal ending, said as the live path says one — see `absorb`. `held`: the
   * record's names, for a compose — a composer holding another message does not show this one's
   * ending (`speaksForScreen`), so the line or the toast says it.
   */
  const reportRestored = (
    lane: string,
    ended: SendState,
    left: RefusedRow | undefined,
    held: ComposeHeld | undefined,
    m: MailSend | undefined,
  ): void => {
    const shown = shownHolding(lane, held);
    // The letter as the line last read it, so that its ending names whom and what it was.
    const line = !shown && noteEnding(lane, m, ended, left, held, true);
    outcomeRef.current?.(
      lane,
      { kind: "mail_send" } as unknown as MailSend,
      false,
      ended.phase,
      ended.phase === "idle"
        ? left
          ? { left }
          : undefined
        : { ...(left ? { left } : {}), ended, shown, ...(line ? { line } : {}) },
    );
  };

  /**
   * The adoption pass at mount, and why it exists now when it did not before. This file's header used to say there is
   * deliberately no adoption pass, because "a mount that adopted the lane as `queued` would lock a button whose
   * settlement can never arrive through `flushPending`" — true then, and a statement about the ENGINE: a restored
   * entry's result was discarded by the replay. The engine keeps it now (`replayOutboxInner` writes it to
   * `lateResults`), so the objection is gone and the settlement is exactly what must be collected — without it a send
   * that completed on this boot leaves its message sitting in the composer, and an edit there is a second delivery.
   */

  /**
   * One consumer, unchanged: `flushPending()` is destructive and `useMailSend` owns it; `flush` cannot do this — it
   * returns early when nothing is queued in this mount and skips keys it does not recognise, which is every restored
   * one. The key is turned back into a message by the RECORD, not guesswork: the press wrote the lane and names down
   * synchronously, before the verb. A result whose key names no record is left alone — it belongs to a surface this
   * build cannot speak for, and inventing a lane would settle the wrong message.
   */
  useEffect(() => {
    let cancelled = false;
    let running: Promise<void> | null = null;
    /**
     * WHEN TO PULL, and a once-at-mount pull is the wrong answer — measured. The boot replay is asynchronous: the
     * mount happens first and the result lands afterwards, so a single pass at mount finds an empty `lateResults` and
     * the settlement is never collected. The trigger is therefore the engine's own notification, narrowed to the EDGE
     * where a `mail_send` on some lane stops being pending — which is when the replay has finished with it. The edge
     * is only a TRIGGER. What settles the compose is the RESULT this pull returns, never the queue having emptied: a
     * drain that produced no result for us leaves everything as it was, which is the difference between "the send is
     * over" and "nothing is queued any more".
     */
    const collect = (): Promise<void> => {
      if (cancelled) return Promise.resolve();
      running ??= pass().finally(() => {
        running = null;
      });
      return running;
    };
    /* A letter whose window just ended: a pull on its way may have read the queue before that, so its own follows. */
    const collectNext = async (): Promise<void> => {
      await running?.catch(() => undefined);
      await collect();
    };
    /**
     * ASKED DIRECTLY, because the two indirect signals were both wrong and one of them silently. A falling edge on "a
     * send is pending" never fires for the case this exists for: a lone replayed entry leaves the queue the moment its
     * turn is taken, so a mount that did not issue it never observes the pending state to fall from. Three pulls ran,
     * all empty, while the answer sat in the engine's map — the same ending the engine used to have, moved one layer
     * out. Pulling on every notification is the other bad option: `flushPending` takes the outbox gate and can
     * dispatch the queue, so that is a poll wearing a subscription's clothes. `hasLateResults()` is the exact
     * question and it is free. `notify()` fires immediately after an answer with no caller is recorded, so this
     * collects on that notification and no other.
     */
    const off = engine.subscribe(() => {
      if (engine.hasLateResults()) void collect();
    });
    const pass = async (): Promise<void> => {
      const results = await engine.flushPending();
      if (cancelled) return;
      for (const res of results) {
        // Replaced on the wire by a newer press under its key: that press settles the lane.
        if (res.status === "superseded") continue;
        /* OWNERSHIP FIRST, BEFORE ANYTHING IS DECIDED ON IT. A key this mount owns belongs to the
           live path; because the pull already consumed it, it is HANDED OVER rather than skipped —
           skipping it is how a delivered compose came to sit `queued` for ever. */
        if (queued.current.has(res.key)) {
          absorbOwn.current(res);
          continue;
        }
        adoptForeign.current(res);
      }
    };
    /**
     * AND ONCE AT MOUNT, for the boot that finished its replay before this surface existed — the answer waits in
     * `lateResults` precisely so a later reader can have it. GUARDED BY THE SAME QUESTION, and the guard is NOT
     * COVERED BY A TEST — recorded here rather than left to be discovered, because a comment in this file is the
     * claim under test. Removing the guard is GREEN across this suite, and the green has a reason: every harness
     * awaits `engine.start()` before it mounts, so the replay has already emptied the outbox and there is nothing
     * left for an unconditional pull to dispatch. The shipped shell does not await it.
     */

    /**
     * There, a mount can land mid-replay, and `flushPending()` DISPATCHES the queue as well as handing back late
     * answers — so an unconditional pull is a second dispatch road beside the replay's own, on the one seam where a
     * second road means a second mail. That is the property the guard defends and it is the whole reason it stays; it
     * is not evidence, and nobody should read it as covered. (The red that prompted it was a different defect —
     * releasing the send lock on adoption, in the `confirmed` arm below. That one IS measured, and it is why the
     * release is gone.)
     */
    if (engine.hasLateResults()) void collect();
    pullLate.current = collectNext;
    answerAhead.current = (res) => {
      if (res.status !== "confirmed" || undoTimers.current.has(res.key)) return;
      if (absorbOwn.current(res)) answeredAhead.current.add(res.key);
    };
    return () => {
      cancelled = true;
      off();
      answerAhead.current = () => undefined;
      pullLate.current = async () => undefined;
    };
  }, [engine]);

  /**
   * ANOTHER WINDOW'S SEND ENDS HERE TOO. The store follows the disk, so a row another engine owns is
   * read in this window, and leaving the outbox (dropped, or kept marked confirmed) is its confirmed
   * ending unless its owning engine said refused or withdrawn. A reply's or an inline forward's lane ends
   * as the live path ends it (its dock was held, so the words are the ones that went); a compose
   * ends only through its record, and only in the tab whose compose it is. Keys this engine holds
   * end through its own results.
   */
  useEffect(() => {
    let watched = new Map<string, string>();
    let stamp = -1;
    let pending = new Map<string, string>();
    const look = (): void => {
      const reader = typeof engine.read === "function" ? engine.read() : null;
      if (reader === null) return;
      const at = typeof reader.stampOf === "function" ? reader.stampOf(OUTBOX_TYPE) : NaN;
      if (at !== stamp || Number.isNaN(at)) {
        stamp = at;
        pending = pendingSendLanes(reader);
      }
      const held = new Set<string>();
      const wire = typeof engine.inFlightMutations === "function" ? engine.inFlightMutations() : [];
      // A restored compose keeps only the remainder of its original window.
      for (const p of engine.pendingMutations()) {
        held.add(p.key);
        if (
          p.restored &&
          p.undoUntil &&
          p.undoUntil > Date.now() &&
          p.mutation.kind === "mail_send" &&
          p.mutation.inReplyTo === null &&
          !p.mutation.forwardOf &&
          !undoTimers.current.has(p.key)
        ) {
          armUndoRef.current(COMPOSE_SEND_KEY, p.key, p.undoUntil);
          bumpLine();
        }
      }
      for (const p of wire) held.add(p.key);
      for (const [key, lane] of watched) {
        if (pending.has(key) || held.has(key) || !endedAsSent(engine, key)) continue;
        if (lane !== COMPOSE_SEND_KEY) {
          endedElsewhere.current(lane);
          continue;
        }
        const record = recordForEndedSend(key, owner.current);
        if (record !== null && record.session === composeSessionId(owner.current)) {
          adoptForeign.current({ id: key, key, status: "confirmed", seq: null });
        }
      }
      watched = new Map([...pending].filter(([k]) => !held.has(k)));
    };
    look();
    return engine.subscribe(look);
  }, [engine, bumpLine]);

  /** A reply's or an inline forward's send that went from another window: the lane ends as `settle` ends it. */
  const endedElsewhere = useRef<(lane: string) => void>(() => {});
  endedElsewhere.current = (lane: string): void => {
    const m = {
      kind: "mail_send",
      inReplyTo: lane.startsWith("fwd:") ? null : lane,
      draftId: null,
    } as unknown as MailSend;
    clearLaneScratch(lane, m, owner.current, true);
    setPhase(lane, IDLE);
    settledRef.current(lane, m, true);
  };

  // `timer.current` is non-null exactly while a timer is live.
  const arm = useCallback(() => {
    if (timer.current !== null) return; // one timer for the whole queue
    const wait = BACKOFF_MS[Math.min(attempt.current, BACKOFF_MS.length - 1)]!;
    attempt.current += 1;
    timer.current = setTimeout(() => void flushRef.current(), wait);
  }, []);

  // Coming back online is better news than any timer, so take it immediately. Set up once per mount.
  useEffect(() => {
    const onOnline = (): void => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      attempt.current = 0;
      if (
        queued.current.size === 0 &&
        engine.pendingMutations().some((p) => p.restored && p.mutation.kind === "mail_send")
      )
        void pullLate.current();
      else void flushRef.current();
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [engine]);

  /**
   * WHAT THIS LANE'S STATE IS, ONCE, FOR EVERY READER: `stateOf` and the refusal inside `send` are the same question,
   * and they used to read two different sources: `stateOf` consulted the durable record, `send` read `states[key]`
   * alone. The file's own comment beside that line claims `canSend` there "applies the SAME rule the button's
   * `disabled` uses" — which was false for exactly the durable half, because React state starts empty on every mount
   * and the record is what survives one. So a press that did not come through the button could get past something the
   * button enforces. The durable intents ride on whatever phase this answers rather than replacing it: a live
   * `sending` or `queued` must still refuse the press it is about, and an unresolved send from another tab or an
   * earlier session must still lock the message it belongs to.
   */
  const stateFor = useCallback(
    (key: string): SendState => {
      const held = states[key];
      const unresolved = unverifiedSendIntents(key, owner.current);
      const live =
        held !== undefined && held.phase !== "idle"
          ? held
          : unresolved.length > 0
            ? { phase: "unverified" as const }
            : (held ?? IDLE);
      /* A queued send past its window that the engine holds for the person's word says so, not that it is tried. */
      const base =
        live.phase === "queued" &&
        live.undoUntil === undefined &&
        live.accepted !== true &&
        laneAsks(engine, queued.current, key)
          ? { ...live, asks: true as const }
          : live;
      // Union rather than replace: `absorb` names the intent it just observed, and the record
      // holds every one this owner still has open, including sends this mount never saw.
      const named = [...(base.unresolved ?? [])];
      for (const i of unresolved) if (!named.some((x) => x.fp === i.fp)) named.push(i);
      if (named.length === 0) return base;
      // The lane's own subject rides along, because the compose surface's message cannot name
      // itself until autosave gives it a row — see `SendState.session`.
      const session = key === COMPOSE_SEND_KEY ? composeSessionId(owner.current) : null;
      return session === null ? { ...base, unresolved: named } : { ...base, unresolved: named, session };
    },
    [states, engine],
  );

  /**
   * EVERY IDEMPOTENCY-KEY THIS MOUNT HAS PRESSED UNDER — the discriminator for "inherited".
   *
   * A record is written by a press, so "a live record on this lane" cannot mean "a send from the
   * last session": it is also every send this session just made, and refusing those refuses the
   * resume the record exists for.
   */
  const ownKeys = useRef(new Set<string>());

  useEffect(() => {
    let live = true;
    let composerReady = false;
    let scanning = false;
    const recover = async (): Promise<void> => {
      if (!live || !composerReady || scanning || (engine.drainsCompleted?.() ?? 0) === 0) return;
      scanning = true;
      try {
        for (const record of allSendLocks(Date.now(), sendLockOwed(engine), owner.current, {
          prune: false,
        })) {
          if (!record.beforeOutbox || ownKeys.current.has(record.key)) continue;
          await recoverComposePress(record.beforeOutbox.composer, async () => {
            if (!live) return;
            const receipt: SendPress | undefined = recordForEndedSend(
              record.key,
              owner.current,
            )?.beforeOutbox;
            if (receipt?.tooLarge) {
              if (!engine.outboxKnown()) return;
              const { key, lane, draftId, fp } = record;
              const owed = sendLockOwed(engine);
              if (owed(key)) return writeBeforeOutbox(key, undefined, owed, owner.current);
              if (!windowLookedAt()) return;
              const result = await engine.interruptedSend(key, draftId, receipt.createKey);
              const current = () =>
                live &&
                !sendLockOwed(engine)(key) &&
                recordForEndedSend(key, owner.current)?.beforeOutbox?.tooLarge;
              if (!current() || result === undefined) return;
              const drop = () => releaseSendLock(lane, fp, sendLockOwed(engine), owner.current, key);
              if (result === "taken") return void drop();
              if (!windowLookedAt()) return;
              if (result === "missing") toast(t("frame.notice.sendFailed"));
              else {
                const row = refusedDraft(result.id);
                if (!row || row.sendAt || row.contentRevision !== result.contentRevision) return;
                const left = { rowId: row.id, aboutThisCompose: false };
                const held = { draftId: row.id, session: record.session ?? null };
                const ended: SendState = { phase: "failed" };
                // Only this window says it. The draft keeps the same ending through reloads.
                keepRefusal(lane, ended, left, true, true, key);
                noteEnding(lane, undefined, ended, left, held, true);
                if (unstoredRefusals.current.has(row.id)) return;
              }
              // A close before the first paint leaves the press for the next window.
              await new Promise<void>((done) => afterUndoPaint(windowDocument() ?? undefined, done));
              if (current() && windowLookedAt()) drop();
              return;
            }
            const m = receipt?.mutation;
            const surface = record.lane === COMPOSE_SEND_KEY ? "compose" : "inline";
            if (
              m?.kind !== "mail_send" ||
              sendKeyOf(m, surface) !== record.lane ||
              sendFingerprint(m) !== record.fp
            )
              return;
            const owed = sendLockOwed(engine);
            if (owed(record.key)) {
              writeBeforeOutbox(record.key, undefined, owed, owner.current);
              return;
            }
            const remaining =
              typeof receipt?.undoUntil === "number"
                ? Math.min(UNDO_SEND_MS, receipt.undoUntil - Math.max(record.at, Date.now()))
                : 0;
            const andDone = asSendAndDoneIntent(receipt?.andDone);
            const result = await engine.mutate(m, {
              key: record.key,
              restored: true,
              ...(andDone?.source === record.lane ? { andDone } : {}),
              ...(remaining > 0 ? { undoMs: remaining } : {}),
              onDurable: () => writeBeforeOutbox(record.key, undefined, sendLockOwed(engine), owner.current),
            });
            if (live && result.status !== "queued") adoptForeign.current(result);
          });
        }
      } finally {
        scanning = false;
      }
    };
    const scan = (): void => {
      void recover().catch(() => {
        /* leave the press for the next drain */
      });
    };
    const off = engine.subscribe(scan);
    const unwatch = watchVisibleReturn(scan);
    const stop = whenComposerReady(() => {
      composerReady = true;
      scan();
    }, owner.current);
    return () => {
      live = false;
      off();
      unwatch();
      stop();
    };
  }, [engine, keepRefusal, noteEnding, refusedDraft, t, toast]);

  /**
   * The latch: which message this compose was holding when the session began. Taken when a compose session first
   * becomes visible to this hook and NOT re-derived while it lasts — the whole mechanism, not an optimisation: at
   * that moment the buffer holds exactly what was pressed Send on, and every later read is of a buffer somebody may
   * have edited. A hold that re-derived its subject from the edited text would unlock itself the instant it was
   * needed — the first shape of this, measured: the trace still delivered twice with the guard "working". Per
   * SESSION, not per shell mount — latched for the life of the mount, a hold taken for a restored message followed
   * the composer onto whatever came next, with no exit but a reload. An edit keeps the session (the hold survives, as
   * it must); a contact's Write, a mail link or another draft re-mints it.
   */

  /**
   * Read during render rather than in an effect: an effect runs AFTER the first render, where the compose decides
   * whether it is editable, and a hold arriving one paint late is a hold somebody can type past.
   */
  const latch = useRef<{ fp: string | null; session: string | null } | null>(null);
  {
    const live = composeSessionId(owner.current);
    if (latch.current === null || latch.current.session !== live) {
      latch.current = { fp: composeBufferFingerprint(owner.current), session: live };
    }
  }

  const send = useCallback(
    (m: MailSend, opts?: SendOpts): boolean => {
      const key = sendKeyOf(m, opts?.surface ?? "compose");
      // THE LOCK FIRST, off the ref, because it is the only check that is correct within one
      // tick. `canSend` then applies the SAME rule the button's `disabled` uses — through the
      // SAME derivation, see `stateFor` — so a caller that is not the button (a keyboard
      // shortcut, a future Reply Run step) cannot get past something the button enforces.
      if (locked.current.has(key)) return false;
      if (m.inReplyTo) {
        const later = `later:${m.inReplyTo}`;
        if (locked.current.has(later) && !handedOff.current.has(later)) return false;
        if (composeRowWaits(engine, m.draftId ?? null)) return false;
        if (m.sendAt && (standingSendKey(engine, key) || sendRefusal(stateFor(m.inReplyTo), m))) return false;
      }
      /**
       * THE HOLD, ASKED AT THE PRESS AND NOT ONLY AT THE BUTTON: `canSend` below reads the durable RECORD through
       * `stateFor`. It does not read the row's status, and the row's status is the only witness for a send whose row
       * this browser never learned the id of — so the surface's own `heldRowUnverified` (applied where the button is
       * rendered) refused a press the button could see while THIS door, which a keyboard shortcut and every
       * non-button caller comes through, let it past. `parked` refuses. `unknown` does NOT: a browser that will not
       * let this app read its own storage must still be able to send, and the key it sends under is session-only
       * (invariant S(4)). The row is written onto whatever record does exist on the way out, for the same reason the
       * `canSend` refusal below does it.
       */
      /* `opts.heldRow` IS THE INLINE REPLY'S ONLY NAME FOR A ROW. Its mutation carries no
         `draftId` — the reply's row is the adapter's — and its editor is a per-message scratch
         buffer, so this door asked about `null` and got `free` while the row the previous press
         created sat unconfirmed. The surface knows the row; it hands it in. */
      const hold = holdOf(
        engine,
        {
          lane: key,
          draftId:
            m.draftId ?? opts?.heldRow ?? (key === COMPOSE_SEND_KEY ? readComposeRow(owner.current) : null),
          session: sessionOf(key),
        },
        owner.current,
      );
      if (hold.kind === "parked") {
        attachSendLockDraft(key, sendSubjects(m, sessionOf(key)), m.draftId ?? null, owner.current);
        return false;
      }

      /**
       * HELD FOR A SEND FROM THE LAST SESSION: The compose came up holding a message a send is still carrying. The
       * surface renders that as a read-only form with a sentence, and this is the same refusal at the layer the wire
       * is actually reached from — a caller that is not the button (a keyboard shortcut, a future Reply Run step)
       * must not get past what the button enforces. It refuses the EDITED text as well as the identical one, and that
       * is the point: an identical press resumes the key through `resumeSendLock` below and is harmless, while an
       * edited one is a fingerprint mismatch, a fresh key, and a second copy at the recipient. The hold is keyed on
       * WHICH MESSAGE, so a different message never reaches this line.
       */
      if (
        key === COMPOSE_SEND_KEY &&
        sendUnsettledFromLastSession(
          key,
          latch.current ?? { fp: null, session: null },
          ownKeys.current,
          sendPendingInDurableOutbox(engine, key),
          owner.current,
          standingOf(engine),
        )
      ) {
        attachSendLockDraft(key, sendSubjects(m, sessionOf(key)), m.draftId ?? null, owner.current);
        return false;
      }

      const refused = sendRefusal(stateFor(key), m);
      if (refused !== null) {
        /**
         * REFUSED — and the row this message has since acquired is written down on the way out.
         *
         * The record's identity does not move (that is what the session field is for), but the
         * draft row it names is a diagnostic and goes stale the moment autosave creates one: a
         * parked send recorded `draftId: null` while the account holds a row for the very
         * message nobody knows the fate of. Anybody reading the jar, or the account's Drafts
         * list, beside a refusal needs the two connected. Nothing branches on it — see
         * `attachSendLockDraft`.
         */
        attachSendLockDraft(key, sendSubjects(m, sessionOf(key)), m.draftId ?? null, owner.current);
        /* PAST THE DRAFT LIMIT AS IT WOULD GO — the signature sealed in, which the surfaces' own
           judgement leaves out. Said in place on the lane for every caller, a chord as much as the
           button: nothing dispatched, no lock taken, so the press after a trim goes. */
        if (refused === "too_long") setPhase(key, { phase: "failed", code: "draft_too_large" });
        return false;
      }

      /**
       * THE DURABLE HALF, AND IT DOES NOT REFUSE THE PRESS: A stored key means this lane has an unsettled send. The
       * press is allowed through and RESUMES that key, rather than being refused, and the difference matters:
       * refusing would leave the reader holding a message the product will not send and cannot explain, with the only
       * exit being a reload that produces the very second key this exists to prevent. Resuming makes the SERVER the
       * authority instead — `SendService.resumeExisting` replays a `sent` row's stored result without re-sending,
       * reports a `failed` one, answers `in_flight` while the first attempt may still be running, and never sends
       * again under a key it has already reserved. One press, one delivery, decided where the delivery lives. The
       * claim is written BEFORE `engine.mutate`, synchronously.
       */

      /**
       * A key persisted afterwards would leave the window this whole file is about: a process killed between the POST
       * and the write comes back with the mail possibly sent and no record of the key it went under.
       */
      const now = Date.now();
      const session = sessionOf(key);
      /* WHICH MESSAGE THIS IS, RECORDED NOW — see {@link sentFor}. Taken before the wire for the
         same reason the durable claim is: what is written down has to describe the message that
         went, not the surface as it stands when the answer comes back. */
      if (key === COMPOSE_SEND_KEY) {
        const names = { draftId: m.draftId ?? readComposeRow(owner.current), session };
        sentFor.current.set(key, names);
        pressedHeld.current.set(key, names);
      }
      // ONE ASSEMBLY, because `sendFingerprint` hashes every attachment's contents and the resume
      // and the claim both need it — see `sendIdentity`.
      const id = sendIdentity(m, session);
      const fp = id.fp;
      /* Read HERE, at the press, from the same helper the later mount reads — see `SendLock.bfp`.
         Taken before `engine.mutate` for the same reason the claim is: what is written down has to
         describe the message that went, not the buffer as it stands some time afterwards. */
      const bufferFp = key === COMPOSE_SEND_KEY ? composeBufferFingerprint(owner.current) : null;
      const subject = id.subjects[0];
      /* THROUGH THE IDENTITY, not the fingerprint alone: the session and the subjects scope the resume. */
      const owed = sendLockOwed(engine);
      const resumed = resumeSendLock(key, id, now, owed, owner.current);
      const standing = standingSendKey(engine, key);
      const sendKey = standing ?? resumed ?? crypto.randomUUID();
      pressKey.current.set(key, { key: sendKey, minted: standing === null && resumed === null });
      if (sendKey !== resumed) {
        const source = key === COMPOSE_SEND_KEY && m.draftId ? engine.confirmedDraft?.(m.draftId) : undefined;
        const savedDraft =
          source?.status === "draft" &&
          source.contentRevision &&
          source.contentRevision === m.ifContentRevision
            ? { id: source.id, mailboxId: source.mailboxId, contentRevision: source.contentRevision }
            : undefined;
        claimSendLock(
          {
            v: SEND_LOCK_FORMAT,
            lane: key,
            key: sendKey,
            at: now,
            draftId: m.draftId ?? null,
            fp,
            ...(savedDraft ? { savedDraft } : {}),
            // Recorded at the press, from the mutation AS SENT — the same value `canSend` compares
            // against, so the UI and the wire cannot come to disagree about which message this is.
            ...(subject !== undefined ? { subject } : {}),
            // AND THE LANE'S SESSION BESIDE IT, unconditionally for the compose surface. The
            // subject can be re-computed to a different string later in this message's life (the
            // draft row appears); the session cannot, so it is the identity that survives the
            // window in which a duplicate delivery was reachable — see `SendLock.session`.
            ...(session !== null ? { session } : {}),
            // AND THE BUFFER'S OWN FINGERPRINT for the compose lane — the identity a mount after a
            // reload can recompute. See `SendLock.bfp`; `fp` above is not recomputable there.
            ...(key === COMPOSE_SEND_KEY && bufferFp !== null ? { bfp: bufferFp } : {}),
          },
          owed,
          owner.current,
        );
      }
      const undoMs = !m.sendAt && opts?.undoMs !== undefined && opts.undoMs > 0 ? opts.undoMs : undefined;
      // Closing can interrupt the IndexedDB transaction. Keep the sealed press until it commits.
      const receipt: SendPress = {
        composer: composeOrigin(),
        mutation: m,
        ...(opts?.andDone ? { andDone: opts.andDone } : {}),
        ...(key === COMPOSE_SEND_KEY && undoMs && !m.forwardOf ? { undoUntil: now + undoMs } : {}),
      };
      writeBeforeOutbox(sendKey, receipt, owed, owner.current);

      ownKeys.current.add(sendKey);
      if (opts?.signed) {
        const { text, html } = opts.signed;
        sealedPresses.current.set(sendKey, { sig: text, body: m.body, ...(html !== null ? { html } : {}) });
      }
      locked.current.add(key);
      // The letter of this row goes again: what its draft said of the last refusal ends with this press.
      /* The note it ends is remembered for the note this letter's next refusal leaves — one letter, one
         notice; the memory lives in this window only, and a close between press and refusal may lose it. */
      const pressRow =
        m.draftId ?? opts?.heldRow ?? (key === COMPOSE_SEND_KEY ? readComposeRow(owner.current) : null);
      const dropped = pressRow === null ? undefined : refusedRows().get(pressRow);
      dropRefusal(pressRow);
      if (pressRow !== null && dropped !== undefined) {
        const before = [
          ...(dropped.earlier ?? []),
          ...(dropped.key !== undefined ? [dropped.key] : []),
        ].slice(-8);
        if (before.length > 0) droppedRefusals.current.set(pressRow, before);
      }
      // The line's own record of this press: a new press ends what the line said about this message.
      pressed.current.set(key, m);
      handedOff.current.delete(key);
      endLaneOn(key, pressedHeld.current.get(key));
      const s = sentLine.current.get(key);
      if (s) {
        if (s.timer) clearTimeout(s.timer);
        sentLine.current.delete(key);
      }
      setPhase(key, { phase: "sending", since: Date.now() });
      const handOff = opts?.handOff;
      // ACKNOWLEDGE FIRST, WORK SECOND — see {@link afterPaint}. The lock and the durable claim
      // above are synchronous and stay that way: they are what make a second press impossible,
      // and a yield in front of either would open the window they exist to close.
      const persist = () =>
        engine.mutate(m, {
          key: sendKey,
          ...(opts?.andDone ? { andDone: opts.andDone } : {}),
          ...(undoMs !== undefined ? { undoMs, undoAfterPaint: opts?.undoAfterPaint } : {}),
          onSettled: (res) => answerAhead.current(res),
          // The editor lets go once the send is on disk; a refused write never calls it.
          onDurable: () => {
            writeBeforeOutbox(sendKey, undefined, owed, owner.current);
            if (handOff) {
              handedOff.current.add(key);
              bumpLine();
              handOff(m);
            }
          },
        });
      // A first-save dependency already delays dispatch. Record the press before the tab can close.
      let send: ReturnType<typeof persist>;
      try {
        send = m.draftCreateKey !== undefined ? persist() : afterPaint().then(persist);
      } catch (error) {
        send = Promise.reject(error);
      }
      let timedOutThisAttempt = false;
      const timeout = setTimeout(() => {
        sendTimeouts.current.delete(key);
        timedOutThisAttempt = true;
        // The durable key remains claimed. The visible lock is released so Retry can resume it.
        locked.current.delete(key);
        const ended: SendState = { phase: "failed", code: "send_timeout" };
        const held = sentFor.current.get(key) ?? { draftId: m.draftId ?? null, session: null };
        const about = key !== COMPOSE_SEND_KEY || stillHolds(held);
        const shown = shownNow(key) && about;
        const line =
          !shown &&
          noteEnding(
            key,
            m,
            ended,
            undefined,
            key === COMPOSE_SEND_KEY ? held : undefined,
            handedOff.current.has(key),
          );
        outcomeRef.current?.(key, m, false, "failed", { ended, shown, ...(line ? { line } : {}) });
        setPhase(key, ended);
      }, SEND_SETTLE_TIMEOUT_MS);
      sendTimeouts.current.set(key, timeout);
      const answered = send
        .then((res) => {
          const timer = sendTimeouts.current.get(key);
          if (timer === timeout) {
            clearTimeout(timer);
            sendTimeouts.current.delete(key);
          }
          absorb(key, m, res);
          if (res.status === "queued" && res.undoUntil === undefined) arm();
        })
        .catch((err: unknown) => {
          const timer = sendTimeouts.current.get(key);
          if (timer === timeout) {
            clearTimeout(timer);
            sendTimeouts.current.delete(key);
          }
          if (timedOutThisAttempt) return;
          // `mutate` resolves rather than throws for every outcome it models; anything that
          // gets here is a bug in the engine, and swallowing it would leave the editor stuck
          // on "Sending…" with no way out.
          //
          // THE DURABLE CLAIM IS NOT RELEASED HERE, and that is the safe direction rather than an
          // omission: an engine that threw may or may not have persisted and posted the verb, so
          // the next press resuming this key is exactly right — the server decides whether it has
          // seen it. Releasing would mint a fresh key over an outcome nobody can name.
          locked.current.delete(key);
          setPhase(key, { phase: "failed", reason: String(err) });
        });
      // On the outbox, or refused, from here: a door that sends everything first waits for this press.
      pressing.current.add(answered);
      void answered.then(() => pressing.current.delete(answered));
      return true;
    },
    [
      engine,
      stateFor,
      setPhase,
      absorb,
      arm,
      sessionOf,
      bumpLine,
      endLaneOn,
      stillHolds,
      shownNow,
      noteEnding,
      dropRefusal,
      refusedRows,
    ],
  );

  const withdrawSend = useCallback(
    async (key: string) => {
      const outcome = await engine.withdrawQueued(key);
      if (outcome === "withdrawn") {
        dropUndo(key);
        finishQueuedSend(sentCopyNotesKey(owner.current), key, "withdrawn");
      }
      return outcome;
    },
    [engine, dropUndo],
  );

  /**
   * CANCEL CANCELS — see {@link MailSendApi.withdraw}. The lane's Idempotency-Key is the handle:
   * {@link queued} holds it from the engine's `queued` answer and the lock refuses a second
   * press, so a lane has at most one. The engine marks the key in memory AND the outbox row on
   * disk, which is what stops this session's flush and a later boot alike.
   *
   * Everything this lane held goes with the intent. The durable claim is released BY FINGERPRINT,
   * so an unresolved record for a different message on the same lane is untouched.
   */
  const takeLane = useCallback(
    async (lane: string, exact: boolean): Promise<CancelSaid> => {
      let key: string | null = null;
      for (const [k, l] of queued.current) {
        if (l === lane) {
          key = k;
          break;
        }
      }
      /* A SEND THIS MOUNT NEVER PRESSED IS WITHDRAWN TOO: a reply or forward restored after a restart,
       or one another window owns, holds its dock as queued (`replyDockState`), so Cancel means what
       it means on the live path. The engine withdraws its own row, or marks another window's on disk
       and asks its owner; `gone` is a send that already ended there, whose record is not this
       Cancel's to release. */
      if (key === null) {
        const restored = standingSendKey(engine, lane);
        // Nothing out on this lane: the ordinary case for Cancel, not a refusal.
        if (restored === null) return "close";
        // Another window's send from an older build: no Cancel from here, said rather than faked.
        if (typeof engine.foreignCancelRefused === "function" && engine.foreignCancelRefused(restored))
          return "elsewhere";
        const outcome = await withdrawSend(restored);
        // On its way, or nothing cancelled (the disk refused, or the server could not be asked about a
        // send that may have left): nothing is released or closed.
        if (outcome === "on_the_wire" || outcome === "unknown")
          return cancelSaidOf(engine, restored, outcome);
        // Words only go back to an editor for a send the engine took back ({@link MailSendApi.takeBack}).
        if (exact && outcome === "gone") return "already_sent";
        const record = outcome === "gone" ? null : recordForEndedSend(restored, owner.current);
        if (record !== null && record.lane === lane) {
          releaseSendLock(record.lane, record.fp, sendLockOwed(engine), owner.current);
        }
        setPhase(lane, IDLE);
        return "close";
      }
      const outcome = await withdrawSend(key);
      /* THE SERVER HOLDS THE SEND, OR COULD NOT ANSWER FOR ONE THAT MAY HAVE LEFT. Nothing is released:
       the send is still owed an ending and the lane stays locked until it has one. A disk that did
       not take the Cancel is the same: the send stands, and pressing again asks again. */
      if (outcome === "on_the_wire" || outcome === "unknown") return cancelSaidOf(engine, key, outcome);
      /* `gone` IS NOT "TAKEN BACK" WHERE THE WORDS GO BACK TO THEIR EDITOR. The queue no longer holding
       the key is also how a send looks that was lifted, delivered and confirmed while its answer has
       not reached this mount yet (a flush still dispatching the rest of its batch). Undo and Edit
       answer `already_sent` there and leave the lane to that answer. */
      if (exact && outcome === "gone") return "already_sent";
      /* `withdrawn` is the cancellation; `gone` is a key the queue no longer holds, which the
       engine has already settled elsewhere — either way nothing will be delivered under it, and
       the withdrawal mark refuses it at the wire if a flush is mid-lift. */
      /**
       * AND THE LANE IS ENDED HERE, WHICH IS WHY NOTHING DOWNSTREAM NEEDS A WITHDRAWN ARM. A result
       * for this key can only reach {@link absorb} through `queued`, and `queued` no longer holds
       * it a line below; the one window where it still does is this call's own await, where the
       * phase it would set is overwritten by the `IDLE` at the end of this function before anything
       * renders. A branch nothing can reach is a guard nobody can watch fail, so there is none.
       */
      const m = inFlight.current.get(key);
      // Its window goes with it: a timer left standing would end the window of the lane's next press.
      dropUndo(key);
      queued.current.delete(key);
      inFlight.current.delete(key);
      locked.current.delete(lane);
      accepted.current.delete(lane);
      sentFor.current.delete(lane);
      if (m !== undefined) releaseSendLock(lane, sendFingerprint(m), sendLockOwed(engine), owner.current);
      setPhase(lane, IDLE);
      return "close";
    },
    [engine, setPhase, withdrawSend, dropUndo],
  );
  const withdraw = useCallback((lane: string): Promise<CancelSaid> => takeLane(lane, false), [takeLane]);
  /** {@link takeBack}, which is written below the doors that read it at a press. */
  const takeBackRef = useRef<(lane: string) => Promise<CancelSaid>>(withdraw);

  const withdrawKey = useCallback(
    async (key: string, wordsBack = false): Promise<CancelSaid> => {
      const lane = queued.current.get(key);
      if (lane !== undefined) return wordsBack ? takeBackRef.current(lane) : withdraw(lane);
      if (typeof engine.foreignCancelRefused === "function" && engine.foreignCancelRefused(key))
        return "elsewhere";
      const outcome = await withdrawSend(key);
      if (outcome === "on_the_wire" || outcome === "unknown") return cancelSaidOf(engine, key, outcome);
      // Words only go back to an editor for a send the engine took back ({@link MailSendApi.takeBack}).
      if (wordsBack && outcome === "gone") return "already_sent";
      // `gone` ended elsewhere: its record is not this Cancel's to release (`withdraw`'s rule).
      const record = outcome === "gone" ? null : recordForEndedSend(key, owner.current);
      if (record !== null) {
        releaseSendLock(record.lane, record.fp, sendLockOwed(engine), owner.current);
        setPhase(record.lane, IDLE);
      }
      return "close";
    },
    [engine, withdraw, setPhase, withdrawSend],
  );
  /** The key of the send this mount pressed on the lane and still holds as waiting, or null. */
  const waitingKeyOf = (lane: string): string | null => {
    for (const [k, l] of queued.current) if (l === lane) return k;
    return null;
  };
  /** The lanes whose send is being taken back now, each with the answer on its way. */
  const takingBack = useRef(new Map<string, Promise<CancelSaid>>());
  /** See {@link MailSendApi.takeBack}. */
  const takeBack = useCallback(
    (lane: string): Promise<CancelSaid> => {
      const under = takingBack.current.get(lane);
      if (under !== undefined) return under;
      const sendKey = waitingKeyOf(lane);
      const window = sendKey === null ? undefined : undoTimers.current.get(sendKey);
      // The timer stops first: the window cannot end between the press and the engine's answer.
      if (sendKey !== null) dropUndo(sendKey);
      const run = (async (): Promise<CancelSaid> => {
        const said = await takeLane(lane, true);
        if (said === "close" || sendKey === null || queued.current.get(sendKey) !== lane) return said;
        if (said === "already_sent") {
          /* The send is the wire's: its window is over whatever the clock says, Undo is no longer
           offered, and one flush collects the answer if it is not already on its way here. */
          engine.endUndoWindow?.(sendKey);
          windowOver(lane);
          void flushRef.current();
        } else if (window !== undefined) {
          // Not taken back (the disk refused the mark): the send still waits and its window runs on, so
          // Undo can be pressed again and nothing goes before the instant the person was shown.
          armUndoRef.current(lane, sendKey, window.until, window.beforePaint);
          // A refused press before the second frame cancelled the paint callback too.
          if (window.beforePaint !== undefined) setStates((prev) => ({ ...prev }));
        }
        return said;
      })();
      takingBack.current.set(lane, run);
      const done = (): void => {
        if (takingBack.current.get(lane) === run) takingBack.current.delete(lane);
      };
      void run.then(done, done);
      return run;
    },
    [engine, takeLane, dropUndo, windowOver],
  );
  takeBackRef.current = takeBack;

  /** UNDO SEND — see {@link MailSendApi.undo}. Only a send still in its window is taken back. */
  const undo = useCallback(
    async (lane: string): Promise<CancelSaid> => {
      // Pressed again (a held key repeats) while the first press is being answered: the same answer.
      const under = takingBack.current.get(lane);
      if (under !== undefined) return under;
      const sendKey = waitingKeyOf(lane);
      // The window is over (or was never open): the send is the wire's, and Cancel's rules apply.
      const held = sendKey === null ? undefined : undoTimers.current.get(sendKey);
      if (!held || (held.beforePaint === undefined && Date.now() >= held.until)) return "already_sent";
      return takeBack(lane);
    },
    [takeBack],
  );

  /**
   * A DRAFT WHOSE LAST PRESS WAS REFUSED, as its own notes keep it, for the line: in a window that never heard
   * the refusal it stands as the ending it was, with the way back to the letter, until the person was shown it.
   * Not while the letter's own editor is on screen.
   */
  const keptRefusals = useCallback((): SendLineItem[] => {
    const kept: SendLineItem[] = [];
    for (const [rowId, note] of refusedRows()) {
      if (note.told === true || heardRefusals.current.has(rowId)) continue;
      // The frame's report is saying this refusal for its stand: the note yields while it does (reportSays).
      if (reportedRefusals.current.has(rowId)) continue;
      const row = refusedDraft(rowId);
      if (row === undefined) continue;
      const held = note.lane !== COMPOSE_SEND_KEY || mountedRow.current?.() === rowId;
      if (held && shownNow(note.lane)) continue;
      const m = pressOfRow(row);
      kept.push({
        id: `kept:${rowId}`,
        key: note.lane,
        state: "ended",
        to: firstRecipient(engine, m),
        subject: pressSubject(engine, m),
        ended: endingOf(note),
        left: { rowId, aboutThisCompose: false },
      });
    }
    return kept;
  }, [engine, shownNow, refusedRows, refusedDraft]);
  /**
   * The foot line's items — see {@link SendLineItem}. Every one stands on its own: the line shows each
   * kind present (`SendingLine.lineRows`), so a standing ending hides no later send. A lane an editor
   * shows is the editor's to say — for the compose lane, only while the composer holds that message.
   * A letter's copy note is its own and stands whatever shows its lane, hiding nothing else.
   */
  const line = useCallback(
    (includeShown = false) => {
      const copyNotes = notes.current ?? [];
      const out: SendLineItem[] = [...recovered.current]
        .filter(([key]) => !copyNotes.some((note) => note.key === key))
        .map(([, item]) => item);
      const lanes = new Set<string>();
      const add = (item: SendLineItem): void => {
        lanes.add(item.key);
        out.push(item);
      };
      for (const n of copyNotes) {
        const mailboxId = noteMailboxes.current.get(n.key);
        // When the warning also shows delivery, its presentation acknowledges the recovered send.
        const onPresented = recovered.current.get(n.key)?.onPresented;
        out.push({
          id: `note:${n.key}`,
          key: n.lane,
          state: "sent",
          to: n.to,
          subject: n.subject,
          copy: n.note,
          ...(mailboxId ? { mailboxId } : {}),
          ...(onPresented ? { onPresented } : {}),
        });
      }
      /* The draft's own notes that stand now, and the rows the frame's report is saying: one notice for
         each refused row, carried by one of the two, and never beside the report that says it. */
      const kept = keptRefusals();
      const keptRows = new Set(kept.map((item) => item.id.slice("kept:".length)));
      for (const [id, e] of endedLine.current) {
        if (shownHolding(e.lane, e.held)) continue;
        // Another window sent it since: this device holds the receipt, so nothing here says it did not go.
        if (e.left !== undefined && engine.draftDeliveryConfirmed?.(e.left.rowId) === true) continue;
        // The frame's report is saying this refusal for its stand: the line does not say it a second time.
        if (e.left !== undefined && reportedRefusals.current.has(e.left.rowId)) continue;
        // The draft's own note stands for this row: the ending does not stand beside it, as a second notice.
        if (e.left !== undefined && keptRows.has(e.left.rowId)) continue;
        /* A restored refusal can end with no known press — no reading of the line filled the name before
           the answer came. The row it names says whom and what it was, as the later start's loop over the
           kept refusals says it: the same press of the row, for the line item's names only. */
        const row = e.m === undefined && e.left !== undefined ? confirmedRow(e.left.rowId) : undefined;
        const named = e.m ?? (row === undefined ? undefined : pressOfRow(row));
        add({
          id,
          key: e.lane,
          state: "ended",
          to: firstRecipient(engine, named),
          subject: pressSubject(engine, named),
          ended: e.ended,
          ...(e.left ? { left: e.left } : {}),
          ...(e.m ? { m: e.m } : {}),
        });
      }
      out.push(...kept);
      for (const [key, st] of Object.entries(statesRef.current)) {
        if (!handedOff.current.has(key) || shownHolding(key, pressedHeld.current.get(key))) continue;
        const m = pressed.current.get(key);
        if (m?.sendAt) continue;
        const named = {
          to: firstRecipient(engine, m),
          subject: pressSubject(engine, m),
          ...(m ? { m } : {}),
        };
        if (st.phase === "sending")
          add({
            id: `live:${key}`,
            key,
            state: "sending",
            ...named,
            ...(st.since !== undefined ? { since: st.since } : {}),
          });
        else if (st.phase === "queued")
          add({ id: `live:${key}`, key, state: st.accepted === true ? "sending" : "queued", ...named });
      }
      for (const [key, s] of sentLine.current) {
        if (shownHolding(key, s.held)) continue;
        add({
          id: `sent:${key}`,
          key,
          state: "sent",
          to: firstRecipient(engine, s.m),
          subject: pressSubject(engine, s.m),
        });
      }
      // A send restored from the last session (or another window's): the outbox carries it.
      if (typeof engine.read === "function") {
        const abandoned =
          typeof engine.abandoned === "function"
            ? new Set(engine.abandoned().map((a) => a.key))
            : new Set<string>();
        /* A send that asks before it goes is not on its way: its own notice says it, with its answers, and it
         holds no restart (it is on the disk, and asks again after one). */
        const waiting = new Map<string, WaitingSend>();
        for (const w of typeof engine.waitingSends === "function" ? engine.waitingSends() : [])
          waiting.set(w.key, w);
        for (const r of pendingSendRows(engine.read())) {
          if (ownKeys.current.has(r.key) || abandoned.has(r.key)) continue;
          restoredPress.current.set(r.key, r.m);
          if (lanes.has(r.lane) || (!includeShown && shownNow(r.lane)) || r.m.sendAt) continue;
          const send = waiting.get(r.key);
          if (send?.asks) continue;
          const undo =
            r.lane === COMPOSE_SEND_KEY && (undoTimers.current.get(r.key)?.until ?? 0) > Date.now();
          const retry = r.lane === COMPOSE_SEND_KEY && r.retry && send && !undo;
          add({
            id: `out:${r.key}`,
            ...(undo ? { undoKey: r.key } : {}),
            ...(retry ? { restored: send } : {}),
            key: r.lane,
            state: retry ? "queued" : "sending",
            to: firstRecipient(engine, r.m),
            subject: pressSubject(engine, r.m),
            m: r.m,
          });
        }
      }
      return out;
    },
    [engine, shownNow, shownHolding, keptRefusals, confirmedRow],
  );
  /** See {@link MailSendApi.refused}. The same map until what it says changes, so a reader may hold it. */
  const refusedAt = useRef<{ said: string; rows: ReadonlyMap<string, RefusedHere> }>({
    said: "",
    rows: new Map(),
  });
  const refused = useCallback((): ReadonlyMap<string, RefusedHere> => {
    const rows = new Map<string, RefusedHere>();
    for (const [rowId, note] of refusedRows()) {
      if (refusedDraft(rowId) !== undefined)
        rows.set(rowId, {
          lane: note.lane,
          ended: endingOf(note),
          ...(note.sealed !== undefined ? { sealed: note.sealed } : {}),
          ...(note.key ? { key: note.key } : {}),
          ...(note.earlier !== undefined && note.earlier.length > 0 ? { earlier: note.earlier } : {}),
        });
    }
    const said = JSON.stringify([...rows]);
    if (said !== refusedAt.current.said) refusedAt.current = { said, rows };
    return refusedAt.current.rows;
  }, [refusedRows, refusedDraft]);
  /**
   * THE KEPT REFUSALS FOLLOW THEIR DRAFTS. A note ends with the fact it states: the row was sent or thrown away, was
   * given a time to go at, or holds other words than the ones that were refused ({@link RefusedNote.rev}). Looked at
   * when the account's copy moves, never while nothing is kept.
   */
  const stood = useRef("");
  useEffect(() => {
    if (typeof engine.subscribe !== "function") return undefined;
    const review = (): void => {
      if (refusedRows().size === 0) return;
      for (const [rowId, note] of [...refusedRows()]) {
        const row = confirmedRow(rowId);
        if (row === undefined) {
          if (engine.store?.isTombstoned?.("draft", rowId) === true) dropRefusal(rowId);
          continue;
        }
        if (REFUSAL_OVER.has(row.status) || engine.draftDeliveryConfirmed?.(rowId) === true) {
          dropRefusal(rowId);
          continue;
        }
        const draft = refusedDraft(rowId);
        if (draft === undefined || typeof draft.contentRevision !== "string") continue;
        const synced =
          note.synced === true ||
          (engine.lastSettledDrain?.() ?? 0) > (syncsAtRefusal.current.get(rowId) ?? 0);
        if (note.rev === draft.contentRevision && (note.synced === true || !synced)) continue;
        const since = Date.now() - Date.parse(note.at);
        if (
          note.rev === draft.contentRevision ||
          note.rev === undefined ||
          note.synced !== true ||
          !(since >= REFUSAL_SETTLES_MS)
        ) {
          const bound = {
            ...note,
            rev: draft.contentRevision,
            ...(synced ? { synced: true as const } : {}),
          };
          refusedRows().set(rowId, bound);
          rememberNoteWrite(rowId, writeRefusedNote(rowId, bound, owner.current));
        } else dropRefusal(rowId);
      }
      // A row that arrived in this device's copy, or left Drafts, changes what the line and the rows say.
      const stands = [...refusedRows().keys()].filter((rowId) => refusedDraft(rowId) !== undefined).join(" ");
      if (stands === stood.current) return;
      stood.current = stands;
      bumpLine();
    };
    review();
    return engine.subscribe(review);
  }, [engine, refusedRows, confirmedRow, refusedDraft, dropRefusal, rememberNoteWrite, bumpLine]);
  /**
   * ANOTHER WINDOW'S WRITING OF THE NOTES REACHES THIS ONE AT ONCE. The storage event says a key changed in
   * another window (never this one's own writes), or the storage was cleared (`key` null): the notes are read
   * again — the live storage, never the event's own value, so an ending made here is not undone by an older
   * state — and the line is told, as after a reload. A note this window wrote and the storage refused stays;
   * a row the storage no longer holds ended here at once. Another account's keys, and every key that is not
   * a note's: nothing.
   */
  useEffect(
    () =>
      hearNotes((key) => {
        // A draft's own notes alone: what a reply's editor keeps beside its lane changes while the person types.
        if (key !== null && !key.startsWith(replyMetaKey(draftNotesLane(""), owner.current))) return;
        const fresh = readRefusedNotes(owner.current);
        const kept = refusals.current;
        if (kept === null) {
          refusals.current = fresh;
        } else {
          for (const rowId of [...kept.keys()])
            if (!fresh.has(rowId) && !unstoredRefusals.current.has(rowId)) endRefusalHere(rowId);
          for (const [rowId, note] of fresh) {
            if (unstoredRefusals.current.has(rowId)) continue;
            kept.set(rowId, note);
          }
        }
        bumpLine();
      }),
    [owner, endRefusalHere, bumpLine],
  );
  /** See {@link MailSendApi.waits}. */
  const waits = useCallback(
    (): boolean => pressing.current.size > 0 || durableSends(engine).keys.size > 0,
    [engine],
  );
  const subscribeLine = useCallback(
    (cb: () => void): (() => void) => {
      lineSubs.current.add(cb);
      /* The outbox moves with the engine: a restored send leaving it ends its item. ONLY ITS MOVES are
       the line's — every other notify (a sync page, a body) re-rendered each mounted copy of the line
       for nothing, which a first import's walk counted in hundreds of commits. A reader with no stamp
       is asked on every notify, as before. */
      const stamp = (): number => {
        const reader = typeof engine.read === "function" ? engine.read() : null;
        return reader !== null && typeof reader.stampOf === "function" ? reader.stampOf(OUTBOX_TYPE) : NaN;
      };
      let at = stamp();
      const off =
        typeof engine.subscribe === "function"
          ? engine.subscribe(() => {
              const now = stamp();
              if (!Number.isNaN(now) && now === at) return;
              at = now;
              bumpLine();
            })
          : () => {};
      return () => {
        lineSubs.current.delete(cb);
        off();
      };
    },
    [engine, bumpLine],
  );
  const lineVersion = useCallback((): number => lineVer.current, []);
  const mountLine = useCallback((seen?: () => boolean): (() => void) => {
    const probe = (): boolean => (seen ? seen() : true);
    lineProbes.current.add(probe);
    return () => {
      lineProbes.current.delete(probe);
    };
  }, []);
  const dismissLine = useCallback(
    (id: string): void => {
      const copyNote = id.startsWith("note:");
      if (copyNote || id.startsWith("recovered:")) {
        const key = id.slice(id.indexOf(":") + 1);
        const removed = recovered.current.delete(key);
        if (removed) finishQueuedSend(sentCopyNotesKey(owner.current), key);
        if (copyNote) changeNotes((was) => was.filter((n) => n.key !== key));
        else if (removed) bumpLine();
        return;
      }
      /* An ending the person opened or put away was shown to them: what its draft keeps of it does not stand on
         the line again, here or after a start. The Drafts row goes on saying it. */
      const answered = id.startsWith("kept:") ? id.slice(5) : endedLine.current.get(id)?.left?.rowId;
      if (answered !== undefined) toldRefused(answered);
      if (endedLine.current.delete(id)) bumpLine();
      const sent = id.startsWith("sent:") ? sentLine.current.get(id.slice(5)) : undefined;
      if (sent) {
        if (sent.timer) clearTimeout(sent.timer);
        sentLine.current.delete(id.slice(5));
        bumpLine();
      }
    },
    [bumpLine, changeNotes, toldRefused],
  );
  /** See {@link MailSendApi.pressHere}: in a sent beat, the confirmation's own verdict while the mark holds. */
  const pressHere = useCallback(
    (lane: string): boolean => {
      if (lane !== COMPOSE_SEND_KEY) return true;
      const b = beatAbout.current.get(lane);
      if (b !== undefined) return b.about && Object.is(markRef.current?.(lane), b.mark);
      const held = pressedHeld.current.get(lane);
      return held === undefined || stillHolds(held);
    },
    [stillHolds],
  );

  return useMemo(
    () => ({
      /**
       * THE DURABLE UNVERIFIED FACT OUTLIVES THE COMPONENT'S OWN PHASE — see {@link stateFor},
       * which the hook's own refusal reads through as well.
       *
       * `states` is React state and starts empty on every mount. Reopening the draft therefore
       * presented a fresh `idle` composer for a send that had come back unverified — Send live,
       * and the next press a new key for a message that may already be in somebody's inbox. The
       * record is consulted so the parked state survives the remount that used to clear it, and
       * it names WHICH messages are parked so the surface is not parked with them.
       */
      stateOf: stateFor,
      answeredReply,
      send,
      withdraw,
      withdrawKey,
      takeBack,
      undo,
      sendNow,
      sendAllNow,
      sendAsked,
      showing,
      waits,
      line,
      subscribeLine,
      lineVersion,
      mountLine,
      dismissLine,
      refused,
      toldRefused,
      reportSays,
      pressHere,
      reportRestoredSent,
      /** See {@link sendUnsettledFromLastSession} — the mount's own keys are what it excludes. */
      /** See {@link sendUnsettledFromLastSession} — the identity latched at mount is the key. */
      restoredPending: (lane: string) =>
        lane === COMPOSE_SEND_KEY &&
        sendUnsettledFromLastSession(
          lane,
          latch.current ?? { fp: null, session: null },
          ownKeys.current,
          sendPendingInDurableOutbox(engine, lane),
          owner.current,
          standingOf(engine),
        ),
    }),
    [
      stateFor,
      answeredReply,
      send,
      withdraw,
      withdrawKey,
      takeBack,
      undo,
      sendNow,
      sendAllNow,
      sendAsked,
      showing,
      waits,
      line,
      subscribeLine,
      lineVersion,
      mountLine,
      dismissLine,
      refused,
      toldRefused,
      reportSays,
      pressHere,
      reportRestoredSent,
    ],
  );
}
