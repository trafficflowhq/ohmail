"use client";

/**
 * The compose form becomes a row on the account. The scratch buffer stays and is not a duplicate: it is written
 * per keystroke and restores instantly on reload; this writes to the account on a two-second pause — a crashed
 * tab loses at most the buffer's last keystroke and the account's last two seconds. One row, first keystroke to
 * delivery: the first meaningful edit creates a `drafts` row and this hook adopts its server id; later saves
 * PUT it; Send carries the same `draftId`; Discard deletes it — no path leaves an abandoned row. A meaningful
 * edit includes a file or text in a recipient field, subject or body (`html` does not count — an
 * empty document serialises to `<p></p>`). Debounced AND deduped: React re-renders for reasons unrelated to
 * typing, so the last saved value is remembered and an identical form writes nothing.
 */

import type { DraftForwardSource, DraftReplyAlternate, EmailAddress, EngineDraft } from "@ohmail/wire";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { afterDraftSwitch, DraftUpdates, type FileDiscard } from "./draft-updates.js";
import { subscribeBrowserNetwork } from "../session/browser-online.js";
import { usePinnedScope, type StorageScope } from "../storage/scope.js";
import { localStorageDoor } from "../storage/durable.js";
import { draftOverCeiling } from "@trafficflow/core/outbound-text";
import type { KeptAsNewDraft, MutationResult, OhmailEngine } from "@ohmail/client-engine";
import type { ComposeFields, ComposeRowHolds, ReadSavedDraftBody, SwitchCopy } from "./compose.js";
import { forwardSourceOf, forwardSourcesForSave } from "./forward-selection.js";
import {
  COMPOSE_SEND_KEY,
  composeBufferFingerprint,
  pressedWordsOwed,
  replyLanesOf,
  sendLockOwed,
  sendNamesRow,
  sentCopyNotesKey,
  writeReplyMeta,
} from "./mail-send.js";
import { queuedSendForDraft } from "./queued-send-notices.js";
import {
  holdOf,
  recordForEndedSend,
  releaseSendLockForRow,
  sendRecordNames,
  sendRecordsNaming,
  type Hold,
} from "./send-lock.js";
import {
  alternateOf,
  clearComposeDraft,
  clearKnownComposeCopies,
  clearSavedComposeCopies,
  clearEndedComposeCopies,
  clearSupersededComposeCopies,
  composeBufferMatchesRevision,
  composeDraftKey,
  composeOrigin,
  composeSessionId,
  composeWordsFingerprint,
  forwardSourceShape,
  hasComposeRecoveryDetails,
  hasLocalDeletedDraftEdits,
  holdsSig,
  markComposeRowHolds,
  parseRecipients,
  readComposeCreates,
  readComposeDraft,
  missingComposeFiles,
  readComposeRow,
  readComposeRowHolds,
  readComposeSession,
  sameRecipientList,
  storedComposeDraft,
  whenComposerReady,
  signatureOf,
  versionsOf,
  worthSaving,
  writeComposeCreates,
  writeComposeRow,
} from "./compose.js";
import {
  STORED_CREATES,
  copyGoes,
  createLive,
  dropCopy,
  landedOf,
  landingOf,
  waitingCreate,
  type CreateClaim,
} from "./draft-creates.js";

/** How long the form must be still before it is written to the account. */
export const AUTOSAVE_DELAY_MS = 2_000;

/** An effect body run once the composer is settled; its cleanup ends the wait and the body. */
function afterComposerReady(body: () => (() => void) | void, scope: StorageScope): () => void {
  let stop: (() => void) | void;
  const off = whenComposerReady(() => {
    stop = body();
  }, scope);
  return () => {
    off();
    if (typeof stop === "function") stop();
  };
}

export { worthSaving } from "./compose.js";

// The saved signature already compares file reminders and forwarded originals.
// Only files picked here have local bytes to protect when a draft is deleted.
function hasLocalDetailsAfterDelete(fields: ComposeFields): boolean {
  return hasComposeRecoveryDetails({
    ...fields,
    missingAttachmentNames: undefined,
    attachments: fields.attachments?.filter((file) => !forwardSourceOf(file)),
  });
}

// Picking a file in place of its reminder leaves the saved filename unchanged.
function editorSignature(fields: ComposeFields, signature = signatureOf(fields)): string {
  return fields.attachments?.some((file) => !forwardSourceOf(file)) ? `picked:${signature}` : signature;
}

/** An empty list explicitly removes the last originals from an existing draft. */
function hasContentToSave(fields: ComposeFields): boolean {
  return worthSaving(fields) || fields.forwardSources !== undefined;
}

/**
 * WHICH SENTENCE THE COMPOSE SURFACE OWES THE READER ABOUT SAVING — the promise, or the refusal.
 *
 * A named unit rather than a ternary in the view, because the two halves are a CLAIM and its
 * enforcement and they may not be able to disagree: "Saved to your drafts after a moment" stops
 * being true at exactly the byte the save door below stops writing, and a false promise beside a
 * silent refusal is the shape where a person loses what they wrote believing it was kept.
 * `compose-autosave.test.tsx` drives this and the door from one input and asserts they agree.
 */
export function draftNoteKey(
  fields: Pick<ComposeFields, "body" | "html">,
  saveRefused = false,
): "draftNote" | "bodyTooLong" | "draftNotSaved" {
  if (draftOverCeiling(fields.body, fields.html)) return "bodyTooLong";
  // The account refused the last save: what is on screen is not in Drafts.
  return saveRefused ? "draftNotSaved" : "draftNote";
}

/**
 * Would reopening a row write over what is on screen? The reopen writes the
 * row's stored fields over the form and the scratch buffer, and for a
 * PARKED message that buffer is the only copy of anything typed since (its
 * saves are refused). The old question — "is a DIFFERENT row on screen" —
 * answered no for the held message's own row, so its text went. This asks
 * about the buffer's DRIFT from the row instead. Recipients compare as
 * ADDRESSES, never chip text: the row stores parsed addresses, the buffer
 * holds what somebody typed, and a formatting round-trip is not an edit.
 */
export function reopenWouldOverwrite(buffer: ComposeFields, seeded: ComposeFields): boolean {
  const files = buffer.attachments?.length ?? 0;
  if (!hasContentToSave(buffer) && files === 0) return false;
  if (files > (seeded.attachments?.length ?? 0)) return true;
  if (
    JSON.stringify(forwardSourceShape(buffer.forwardSources) ?? []) !==
    JSON.stringify(forwardSourceShape(seeded.forwardSources) ?? [])
  )
    return true;
  if (buffer.subject.trim() !== seeded.subject.trim()) return true;
  if (buffer.body.trim() !== seeded.body.trim()) return true;
  const alternate = alternateOf(buffer.draftVersions);
  if (alternate && JSON.stringify(alternate) !== JSON.stringify(alternateOf(seeded.draftVersions)))
    return true;
  /* The parsed addresses AND what did not parse. A half-typed address lives in `invalid`, and it
     is text somebody typed: dropping it silently is the loss this predicate exists to refuse. */
  const addresses = (s: string): string => {
    const parsed = parseRecipients(s);
    return [...parsed.addresses.map((a) => a.address.toLowerCase()), ...parsed.invalid.map((v) => v.trim())]
      .sort()
      .join(",");
  };
  return (["to", "cc", "bcc"] as const).some(
    (k) => addresses(buffer[k] ?? "") !== addresses(seeded[k] ?? ""),
  );
}

/**
 * What is worth CREATING a row for — not the same question as {@link worthSaving}. A recipient is
 * not a message: every door that opens a compose with somebody in the To line (a contact's Write, a
 * `mailto:`) seeds a form `worthSaving` accepts, so the first pause POSTed a row with no subject
 * and no body — measured on the release candidate, the Drafts list filled with "(no subject)" rows.
 * A CREATE requires a file, a forwarded original, a subject, a body, or a recipient they
 * typed into the composer themselves (`recipientsTyped`) that parses. The UPDATE arm
 * keeps `worthSaving` unchanged — clearing the subject and body out of an existing row is an edit
 * to store — and that asymmetry is the whole rule (invariant S(1): a door-minted row is a second
 * row for an unstarted message). `html` is not counted: `<p></p>` would restore the write storm.
 */
export function worthCreating(f: ComposeFields): boolean {
  if (f.subject.trim() !== "" || f.body.trim() !== "" || f.forwardSources?.length) return true;
  if (missingComposeFiles(f).length) return true;
  // Recipients the person typed are typed text; a row holds only those that parse.
  return (
    f.recipientsTyped === true &&
    [f.to, f.cc ?? "", f.bcc ?? ""].some((line) => parseRecipients(line).addresses.length > 0)
  );
}

/** A matching save only covers parsed addresses. Keep the editor until every recipient can be saved. */
export function hasUnfinishedRecipient(f: ComposeFields): boolean {
  return [f.to, f.cc ?? "", f.bcc ?? ""].some((line) => parseRecipients(line).invalid.length > 0);
}

/**
 * WORDS SOMEBODY WROTE, as against a letter a door only addressed: what a create keeps, a file, the
 * other version's words, or a recipient typed by hand that does not parse. A recipient a contact's
 * Write or a mail link put in is not a letter ({@link worthCreating}), and nothing of it is lost when
 * another letter takes the composer.
 */
export function somethingWritten(f: ComposeFields): boolean {
  if (worthCreating(f) || (f.attachments?.length ?? 0) > 0) return true;
  const versions = f.draftVersions;
  if (versions && (versions.yours.text.trim() !== "" || versions.draft.text.trim() !== "")) return true;
  return f.recipientsTyped === true && hasUnfinishedRecipient(f);
}

export { holdsSig, sigOf } from "./compose.js";

/** The fields a save writes, as the row holds them: a queued save has landed when the row reads the same. */
function rowShapeOf(
  r: {
    subject: string;
    body: string | null;
    html?: string | null;
    to: EmailAddress[];
    cc: EmailAddress[];
    bcc: EmailAddress[];
    attachmentNames?: string[];
  },
  parts?: readonly string[] | null,
  forwardSources?: DraftForwardSource[],
  alternate?: DraftReplyAlternate | null,
): string {
  const who = (xs: EmailAddress[]): string => xs.map((a) => a.address.toLowerCase()).join(",");
  // The kept files, when the save wrote a list: the row holds it only once that save landed.
  return JSON.stringify([
    r.subject,
    r.body,
    r.html || null,
    who(r.to),
    who(r.cc),
    who(r.bcc),
    r.attachmentNames ?? [],
    ...(parts === undefined ? [] : [parts === null ? null : [...parts].sort()]),
    ...(forwardSources === undefined ? [] : [forwardSourceShape(forwardSources)]),
    ...(alternate ? [[alternate.shown, alternate.text, alternate.html]] : []),
  ]);
}

/**
 * ROWS THIS PAGE ASKED THE SERVER TO DELETE. Their tombstone is this page's own act arriving, never
 * "deleted on another device": the Drafts list can delete the row the editor holds, and the delta
 * lands before the list's answer lets go of the binding. `asked: false` when the delete was refused.
 */
const ownDiscards = new Set<string>();
export function ownDraftDiscard(draftId: string, asked: boolean): void {
  if (asked) ownDiscards.add(draftId);
  else ownDiscards.delete(draftId);
}

/** The engine's kept-as-new-draft entries already said, by the edit's key: each is said once. */
const keptSaid = new Set<string>();

/** The mirror put this row down on a delta — the authoritative delete. Absence alone is never one. */
function tombstoned(engine: OhmailEngine, draftId: string): boolean {
  try {
    return engine.store?.isTombstoned?.("draft", draftId) === true;
  } catch {
    return false;
  }
}

/** Reconcile recovery storage with confirmed mirror facts, even when no editor owns the row. */
export function reconcileComposeRecovery(
  engine: OhmailEngine,
  owner: StorageScope,
  {
    includeCurrent = false,
    discarded,
    recoveredSession,
    readSavedDraftBody,
  }: {
    includeCurrent?: boolean;
    discarded?: string;
    recoveredSession?: string | null;
    readSavedDraftBody?: ReadSavedDraftBody;
  } = {},
): boolean {
  clearKnownComposeCopies(
    owner,
    (id, session) => {
      const row = engine.confirmedDraft?.(id);
      if (row?.status !== "sent") return id === discarded || tombstoned(engine, id) ? {} : undefined;
      const press =
        session === null
          ? undefined
          : sendRecordsNaming(COMPOSE_SEND_KEY, id, null, owner)
              .map(({ key }) => recordForEndedSend(key, owner))
              .find((candidate) => candidate?.session === session);
      return { mailboxId: row.mailboxId, fingerprint: press?.bfp };
    },
    includeCurrent,
  );
  const cleared = clearSupersededComposeCopies(
    owner,
    (id) => {
      const row = engine.confirmedDraft?.(id);
      if (row?.status !== "draft" || sendNamesRow(engine, COMPOSE_SEND_KEY, id)) return undefined;
      return { ...row, seq: engine.store?.record?.("draft", id)?.seq };
    },
    includeCurrent,
    recoveredSession,
    readSavedDraftBody,
  );
  for (const lane of replyLanesOf(owner, "meta")) {
    if (!lane.startsWith("draft:")) continue;
    const id = lane.slice("draft:".length);
    if (id === discarded || engine.confirmedDraft?.(id)?.status === "sent" || tombstoned(engine, id)) {
      writeReplyMeta(lane, {}, owner);
    }
  }
  return cleared;
}

function confirmedComposeSeq(engine: OhmailEngine, id: string, revision?: string | null): number | undefined {
  if (!revision || engine.confirmedDraft?.(id)?.contentRevision !== revision) return undefined;
  const seq = engine.store?.record?.("draft", id)?.seq;
  return seq !== undefined && seq > 0 ? seq : undefined;
}

/** Find the confirmed delivery named by this session whose metadata matches the saved copy. */
function earlierDraftOfSend(engine: OhmailEngine, scope: StorageScope, row: string, session: string) {
  const copy = engine.confirmedDraft?.(row);
  if (copy?.status !== "draft" || !copy.contentRevision) return null;
  const fields = readComposeDraft(scope);
  if (!composeBufferMatchesRevision(fields, readComposeRowHolds(scope), copy)) return null;

  const sameRecipients = (before: EmailAddress[], after: EmailAddress[]): boolean =>
    before.length === 0 || sameRecipientList(before, after);
  for (const { key } of sendRecordsNaming(COMPOSE_SEND_KEY, null, session, scope)) {
    const record = recordForEndedSend(key, scope);
    if (record?.session !== session || !record.draftId || record.draftId === row) continue;
    const sent = engine.confirmedDraft?.(record.draftId);
    if (sent?.status !== "sent" || !sent.contentRevision) continue;
    if (
      copy.contentRevision !== sent.contentRevision &&
      (copy.subject !== sent.subject ||
        copy.mailboxId !== sent.mailboxId ||
        copy.inReplyToMessageId !== sent.inReplyToMessageId ||
        (copy.forwardOfMessageId ?? null) !== (sent.forwardOfMessageId ?? null) ||
        JSON.stringify(copy.forwardParts ?? null) !== JSON.stringify(sent.forwardParts ?? null) ||
        !sameRecipients(copy.to, sent.to) ||
        !sameRecipients(copy.cc, sent.cc) ||
        !sameRecipients(copy.bcc, sent.bcc))
    )
      continue;
    return { sent, row: copy };
  }
  return null;
}

/** Snapshots omit sent text. If revisions differ, use both encodings from the exact sent version. */
async function matchesDeliveredWords(
  engine: OhmailEngine,
  row: EngineDraft,
  sent: EngineDraft,
): Promise<boolean> {
  if (row.contentRevision === sent.contentRevision) return true;
  const text = typeof sent.body === "string" ? sent : await engine.readDraftBody(sent.id);
  return (
    typeof text === "object" &&
    text !== null &&
    text.contentRevision === sent.contentRevision &&
    text.body === row.body &&
    (text.html ?? null) === (row.html ?? null)
  );
}

/**
 * How a bound compose's message ended — the input to {@link ComposeAutosave.settleCompose}. Two
 * arms are built; the third that invariant T names — the durable outbox settling a `mail_send`
 * whose owner died — is NOT here, deliberately and recorded: the engine keeps no settled-mutation
 * stream a later mount can read (`replayOutboxInner` discards results; `lateResults` is written
 * only on the timeout path; `flushPending()` is a destructive pull owned by `useMailSend.flush`).
 * Polling cannot recover a result that was never retained, so the seam is reported rather than
 * worked around.
 */
/**
 * WHAT THE COMPOSER'S DISCARD WILL DO WITH ITS ROW — `null` deletes it; otherwise the row is kept
 * for the hold and the answer names why. The same test {@link ComposeAutosave.discard} applies,
 * read before the press so the question and the press say what the discard does.
 */
export function discardKeepsRow(hold: Hold, row: string | null): "held" | "unknown" | null {
  if (row === null || hold.kind === "free") return null;
  return hold.kind === "parked" ? "held" : "unknown";
}

/** `kept`: for `changed`, the words on screen reached a new draft (its create confirmed or queued). */
export interface ComposeElsewhere {
  why: "sent" | "deleted" | "changed";
  typedSince: boolean;
  earlier: boolean;
  kept: boolean;
}

export type ComposeFate =
  /**
   * The mirror shows the bound row `sent`. The server's terminal word, arriving on a mount that
   * did not issue the send — the tab that owned the answer died before it could clear anything.
   */
  | {
      kind: "sentByMirror";
      rowId: string | null;
      toList?: "ohbox" | "drafts";
      /**
       * IS THIS SETTLEMENT ABOUT THE MESSAGE THIS COMPOSER IS HOLDING? Decided by the road that
       * carries it, where the surface's names are still readable — the live path asks
       * {@link composeStillHolds} at the confirmation, before the clear that spends the session;
       * the reload path reads the row it is settling straight out of storage. Required rather than
       * optional: "nobody asked" and "no" are different statements, and reading the first as the
       * second is what let this arm clear a surface it was never about.
       */
      aboutThisCompose: boolean;
    }
  /**
   * A send was refused for good and its refusal names the row it was sent from — the adapter's own,
   * for a press that carried none. Nothing was delivered, so the row is an ordinary draft again and
   * this composer takes it, rather than its next pause writing a second row for the same message.
   */
  | { kind: "refusedWithRow"; rowId: string; aboutThisCompose: boolean }
  /**
   * A send's save was refused because the row moved off the version these words were written on
   * (another window or device saved since). The row is the other version's: let go, never
   * overwritten, and what is on screen becomes a new draft.
   */
  | { kind: "changedElsewhere"; rowId: string; aboutThisCompose: boolean };

/**
 * WHAT A FLUSH DID — {@link ComposeAutosave.flush}'s answer. `nothing` covers empty, unchanged,
 * and the refusals the composer states for as long as they stand (no mailbox to send from, a
 * parked message), so the close goes on. `saved` is the account holding it, or the outbox holding
 * it and on its way. `failed` is the write that was tried and did not land, and `tooLong` a body
 * past the ceiling the account refuses: a close stays on either, with the text and a sentence.
 */
export type ComposeFlush =
  | { kind: "nothing" }
  | { kind: "saved" }
  /** The row had moved elsewhere: what is on screen was saved as a new draft beside it. */
  | { kind: "forked" }
  | { kind: "tooLong" }
  | { kind: "failed"; reason: string | null };

interface RestoreDiscardedCompose {
  draftId: string | null;
  bind: (fields: ComposeFields) => void;
}

interface SavedCompose {
  signature: string | null;
  hash: string | null;
  mailbox: string | null;
}

export interface ComposeAutosave {
  /**
   * The row this compose IS, or `null` before the first save. Handed to `composePlan` so the
   * send reuses it, and to Discard so there is something to delete.
   */
  draftId: string | null;
  /**
   * Take over an existing draft — opening one from the Drafts list. The
   * caller sets the form fields; this adopts the id and marks the current
   * text as already-saved, so opening and closing a draft writes nothing.
   * The row must be in the mirror: `mutationEffects` answers no effects for
   * an unknown id and the engine reports `not_found` without touching the
   * wire — the right refusal (a draft another device deleted must not be
   * resurrected by a PUT), and safe only because the one caller is the
   * Drafts list, built from that same mirror. Deliberately no other caller.
   */
  adopt: (draftId: string, fields: ComposeFields, revision?: string | null) => void;
  /**
   * Forget the row without deleting it — after a send, when the row has become a sent message.
   * The next compose starts a new one.
   */
  release: () => void;
  restoringFiles: boolean;
  /** Delete the row. A queued delete can be withdrawn and its row rebound after the editor is restored. */
  discard: (guard?: FileDiscard) => Promise<(() => Promise<RestoreDiscardedCompose | null>) | undefined>;
  /**
   * M's fate became known — invariant T's one function. Every ending of a bound compose comes
   * through here, because three endings did not, each arriving at the same wrong state: fate
   * resolved, durable record tidied, compose still POPULATED behind an `idle` projection — after
   * which an ordinary press minted a fresh Idempotency-Key for a delivered message, or an ordinary
   * pause wrote a second row. `sentByMirror` IS the live confirmed path, not a second
   * implementation: `onSendSettled` calls this same function, so the reload arm cannot drift from
   * the live one again. It shows no "sent" beat; the live path does not either.
   */
  settleCompose: (fate: ComposeFate) => void;
  /**
   * WRITE WHAT IS PENDING, NOW — the debounce's own save, run early because the composer is
   * closing. It IS that save ({@link useComposeAutosave} has one write), so every refusal applies
   * unchanged; a close awaits the answer and stays put on `failed` and `tooLong`.
   */
  flush: () => Promise<ComposeFlush>;
  switchAway: (fields: ComposeFields) => boolean;
  /** A first save already on the wire can still supply the row for Send. */
  firstSave: () => { key: string; at?: number } | null;
  /** The latest binding, including an answer that arrived before React rendered it. */
  rowNow: () => string | null;
  /**
   * Keep the first save that Send depends on. Withdraw other queued creates of this letter so
   * they cannot land alongside it on reconnect.
   */
  sending: (firstSaveKey?: string) => void;
  /**
   * The message's send was refused or withdrawn: a create its press took back too late is the
   * message's row again, or a second copy beside the row it now holds.
   */
  notSent: () => void;
  /** `key` is a create this composer claims for the message on screen. */
  holdsCreate: (key: string) => boolean;
  /**
   * A door opened a letter whose first save is still on its way (`key`): the composer binds that
   * create as a new message, and takes its row when it lands. `fields` is what the create carries.
   */
  awaitCreate: (key: string, fields: ComposeFields) => void;
  /**
   * The form was just restored from this browser's unit, which the account may not hold — a tab
   * closed inside the pause, or one that died. Written once at this open, wherever it landed, with
   * every refusal of the ordinary save; a door that replaces the form ends it.
   */
  restored: () => void;
  /**
   * A compose send confirmed — release the row if the send used it, DELETE it if the send made its
   * own. `sentDraftId` is the settled mutation's `draftId`: naming this hook's row, the row became
   * the sent message and is released. When the send carried NO id while this hook holds one, the
   * press beat the first save's round trip — the adapter made a second row and sent that, so the
   * row adopted here belongs to a delivered message: releasing it leaves a phantom in Drafts,
   * reopenable with Send live — a double-send invite no sync can detect. The window is real: press
   * Send inside the create's round trip. A create confirming AFTER the settle is the epoch guard's
   * case; this handles the one that confirmed BEFORE.
   */
  settled: (sentDraftId: string | null) => void;
  /**
   * THE ROW THIS COMPOSER HELD WAS SENT OR DELETED ON ANOTHER DEVICE — the mirror's `sent` with no
   * send of this browser's on record, or a delete the server stated (a `/sync` tombstone, or a 404
   * to this editor's own save). The row is let go of, so nothing is written to it again, and
   * `typedSince` says whether the form has moved off what the row held: that is saved as a NEW
   * draft by the ordinary pause. `earlier`: the words were typed before this page learned of it
   * (a tab closed or offline at the time), and are kept rather than cleared.
   */
  elsewhere: ComposeElsewhere | null;
  /** An edit to a deleted draft is still held in the local composer. */
  recoverDeletedDraft: boolean;
  /**
   * The account refused the last save (`rolled_back`, not the row's own end): what is on screen is
   * not what Drafts holds, so the surface may not promise it is. Cleared by a save that lands or
   * queues, and by every door that takes or lets go of the row.
   */
  saveRefused: boolean;
  /**
   * WHICH MESSAGE THIS COMPOSER IS BOUND TO, as a number that moves whenever it takes or lets go of
   * one (`adopt`, `release` and the mount's adoption — the epoch a save in flight is judged by). A
   * send's settlement compares it across its sent beat (`useMailSend`'s `markOf`): moved means the
   * composer holds another message now, and nothing about it is the settlement's to clear.
   */
  epochNow: () => number;
  /** The editor keeps its document and selection when a remote deletion only changes the save binding. */
  editorEpochNow: () => number;
  /** The row version the text on screen is based on, for the send's save; `null` = not known. */
  baseNow: () => string | null;
  /**
   * A save holds the words on screen: the row's, a create's, one waiting on the outbox, or a parked
   * send's (its row unchanged since, or the words its press carried, unchanged since).
   */
  holdsOnScreen: () => boolean;
  /**
   * THE LETTER OFF SCREEN GIVES WAY WITHOUT LOSS: `true` once a save holds its words (kept as a draft
   * of their own when its row could not take them) or nothing in it was written; `false` while only
   * this browser holds them (no mailbox, a refused create, files, a send waiting on it).
   */
  putAside: () => Promise<boolean>;
  /** The mount's adoption of the row the last session held has answered (or there was none). */
  adoptionAnswered: () => boolean;
  /**
   * The composer's own confirmed save of the row it holds is exactly the words on screen. Claims,
   * an update on the outbox and a letter let go do not count: only a row the account holds.
   */
  rowHoldsOnScreen: () => boolean;
  /**
   * The letter on screen, whose send is on its way, is let go of: its binding ends, so a create its
   * press took back is dropped when it lands, as after a confirmed send.
   */
  endWaiting: () => void;
  /**
   * The engine's kept-as-new-draft list ({@link OhmailEngine.keptAsNewDrafts}), handed in by the surface
   * on each change: this composer takes its own, and each is said once.
   */
  keptAsNew: (entries: readonly KeptAsNewDraft[]) => void;
}

/**
 * @param active `false` whenever the compose form is not the thing the user is working on, which
 * is what stops a background timer writing a draft after the form has been cleared by a send.
 */
export function useComposeAutosave(opts: {
  engine: OhmailEngine;
  fields: ComposeFields;
  /** The resolved sending mailbox — a create with no mailbox is refused by the server. */
  mailboxId: string | null;
  /**
   * `mailboxId` is a SUBSTITUTE for the row's own mailbox, which can no longer send (a removed
   * mailbox keeps its drafts). An existing row keeps its mailbox: only Send or a pick moves it.
   * A create still carries the substitute, since there is no row to keep.
   */
  keepRowMailbox?: boolean;
  active: boolean;
  /**
   * IS A SEND OF THIS SURFACE'S MESSAGE ON THE WIRE RIGHT NOW?
   *
   * The press-before-first-autosave race, and it is a real window rather than a theoretical one:
   * the debounce is two seconds, a send takes a round trip, and a press at 1.9 s goes out carrying
   * no row at all. The adapter creates one and sends it; the armed save then fires and creates a
   * SECOND row for the same message. Only a CREATE is refused while this is `true` — see the
   * fire-time check — because an existing row is still this message's row.
   */
  sendInFlight?: boolean;
  /**
   * THE SURFACE HALF OF A CLEAR, injected because the hook does not own it.
   *
   * `settleCompose`'s `sentByMirror` arm is the live confirmed path, and that path empties the
   * form, drops the reading selection and returns to the list — none of which is this hook's
   * state. Passing them in as one callback keeps ONE implementation of "the compose is over"
   * without moving `setCompose`/`go` into a hook that has no business holding them.
   */
  onCleared?: (toList: "ohbox" | "drafts") => void;
  /** The surface empties its form: a restored letter whose row was deleted holds nothing new. */
  onEmptied?: () => void;
  onRestoredSent?: (id: string) => void;
  updates?: DraftUpdates;
  onDiscardRefused?: (id: string, result: MutationResult) => void;
  onSwitchRefused?: (copy: SwitchCopy) => void;
  /** A fork was tried: the row had moved elsewhere; `kept` = the words reached a new draft. */
  onForked?: (kept: boolean) => void;
  /** An edit that waited on the outbox was kept as a new draft, and no composer on screen says so. */
  onKeptAsNew?: (why: "sent" | "changed") => void;
  /** Words written after a letter sent elsewhere were put away in Drafts, and the composer emptied. */
  onKeptSent?: () => void;
  /** Whose compose keys these are: the mount's storage scope, kept for the life of the mount. */
  scope: StorageScope;
}): ComposeAutosave {
  const { engine, fields, mailboxId, active } = opts;
  const owner = useRef(usePinnedScope(opts.scope));
  const updates = useMemo(
    () => opts.updates ?? new DraftUpdates(engine, owner.current),
    [opts.updates, engine],
  );
  const sendInFlight = opts.sendInFlight ?? false;
  /* Through a ref: `settleCompose` is handed to callbacks that outlive the render they were made
     in, and naming the prop directly would pin that render's whole scope. */
  const onClearedRef = useRef(opts.onCleared);
  onClearedRef.current = opts.onCleared;
  const onEmptiedRef = useRef(opts.onEmptied);
  onEmptiedRef.current = opts.onEmptied;
  const onRestoredSentRef = useRef(opts.onRestoredSent);
  onRestoredSentRef.current = opts.onRestoredSent;
  const onDiscardRefused = useRef(opts.onDiscardRefused);
  onDiscardRefused.current = opts.onDiscardRefused;
  const onSwitchRefused = useRef(opts.onSwitchRefused);
  onSwitchRefused.current = opts.onSwitchRefused;
  const onForkedRef = useRef(opts.onForked);
  onForkedRef.current = opts.onForked;
  const onKeptAsNewRef = useRef(opts.onKeptAsNew);
  onKeptAsNewRef.current = opts.onKeptAsNew;
  const onKeptSentRef = useRef(opts.onKeptSent);
  onKeptSentRef.current = opts.onKeptSent;
  const activeRef = useRef(active);
  activeRef.current = active;
  /** The row version the form's words are based on — updates state it, so a moved row refuses them. */
  const base = useRef<string | null>(null);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [draftId, setDraftId] = useState<string | null>(null);
  const draftIdRef = useRef<string | null>(null);
  /** The signature of what the account holds. `null` = nothing has been written for this form. */
  const saved = useRef<string | null>(null);
  /**
   * THE MAILBOX THE ACCOUNT'S ROW HOLDS, as far as this tab knows — the identity half of
   * `saved`. Set by a successful save (the mailbox that rode it) and by `adopt` (the reopened
   * row's own, which `openDraft` seeds into `fromMailboxId`). A RESOLVED mailbox that has moved
   * off it is a change worth a write on its own: the pick otherwise lives only in this tab, the
   * row keeps the old identity, and that identity is what another device shows and what the
   * send dials if this tab never presses Send itself. `null` = unknown, and unknown deliberately
   * does not trigger — there is nothing to compare against, and the send-time PUT (which always
   * carries the current resolution) is the backstop.
   */
  const savedMailbox = useRef<string | null>(null);
  /**
   * WHAT THE ROW HOLDS AS A HASH ({@link holdsSig}) — the buffer's marker, and the one fact a reload
   * has when `saved` is unknown. `null` = not known.
   */
  const savedHash = useRef<string | null>(null);
  /** One save at a time: a second create while the first is in flight is a second row. */
  const inFlight = useRef(false);
  /**
   * Which form the in-flight save belongs to — bumped by `adopt`, `release` and `discard`. The
   * debounce is two seconds and a create takes a round trip, so a form can be abandoned WHILE its
   * first save is on the wire: press Discard or Send at 2.01 s, `release()` clears `draftId`, the
   * create then confirms, and the old code adopted its `entityId` — pointing the next compose at a
   * row nobody asked for, or leaving that row on the account with no surface that knows it (the
   * Drafts list grows a copy of a message you discarded). Cancel makes the window easy to hit,
   * which is why it is closed in the same slice.
   */
  const epoch = useRef(0);
  const editorEpoch = useRef(0);
  const restoreFiles = useRef<{ id: string; key?: string } | null>(null);
  const createdHere = useRef<string | null>(null);
  const moveBinding = useCallback((keepEditor = false) => {
    createdHere.current = null;
    restoreFiles.current = null;
    epoch.current += 1;
    if (!keepEditor) editorEpoch.current = epoch.current;
  }, []);

  /**
   * THE FORM AS IT STOOD WHEN THIS SURFACE LET GO OF ITS MESSAGE — {@link release} writes it,
   * {@link adopt} clears it. The close's flush races `cancelCompose`: the discard releases the
   * row first, and a flush reading the form before the emptying lands would CREATE a row for the
   * message somebody just threw away. Held as the SIGNATURE and not a flag because a form typed
   * into since is a different message, and that one is still worth saving.
   */
  const abandonedAt = useRef<string | null>(null);
  /**
   * See {@link ComposeAutosave.elsewhere}. `at` is the signature of what the row held when the word
   * arrived; `null` = nothing on screen is the row's (words typed before this page learned of it).
   */
  const [elsewhereAt, setElsewhereAt] = useState<{
    why: "sent" | "deleted" | "changed";
    rowId: string;
    at: string | null;
    earlier: boolean;
    kept?: boolean;
  } | null>(null);
  /** A restored form the account may not hold yet — see {@link ComposeAutosave.restored}. */
  const openWrite = useRef(false);
  /**
   * AN UPDATE THE OUTBOX TOOK (offline) for the bound row, until the row is seen holding it: then
   * it is what the row holds, as if it had been answered `confirmed`.
   */
  const pendingLand = useRef<{
    row: string;
    signature: string;
    hash: string;
    shape: string;
    parts?: boolean;
    sources?: boolean;
    alternate?: boolean;
  } | null>(null);
  /* THE ROW WAS DELETED ELSEWHERE WHILE A SAVE OF THESE WORDS WAITED UNSEEN: they may be the row's,
     so they are shown and not saved again until they change. Marked, so a reload does the same. */
  const keepUnsure = useCallback((rowId: string, f: ComposeFields, holds: ComposeRowHolds) => {
    const at = editorSignature(f);
    openWrite.current = false;
    abandonedAt.current = at;
    markComposeRowHolds({ ...holds, gone: true }, owner.current);
    setElsewhereAt({ why: "deleted", rowId, at, earlier: false });
  }, []);
  const adopted = useRef(false);
  const [restorePass, setRestorePass] = useState(0);
  /** Late-bound: the claims are declared below. */
  const restoreClaimsRef = useRef<() => void>(() => {});
  const restored = useCallback(() => {
    restoreClaimsRef.current();
    const buffer = readComposeDraft(owner.current);
    const holds = readComposeRowHolds(owner.current);
    if (adopted.current && readComposeRow(owner.current) !== null) {
      adopted.current = false;
      setRestorePass((pass) => pass + 1);
    }
    if (holds?.gone === true && holds.pending === holdsSig(buffer)) {
      keepUnsure(holds.row, buffer, holds);
      return;
    }
    // What the row held at this browser's last write is not written back over a newer version.
    if (holds !== null && holds.row === readComposeRow(owner.current) && holds.sig === holdsSig(buffer))
      return;
    openWrite.current = true;
  }, [keepUnsure]);
  const [saveRefused, setSaveRefused] = useState(false);
  /**
   * THE CREATES THIS COMPOSER CLAIMS ({@link CreateClaim}), by key: registered before the save's
   * await, kept while the outbox holds them, and decided by {@link landingOf} when they land. A Send
   * takes them back ({@link ComposeAutosave.sending}); one already on the wire waits for that send.
   */
  const claims = useRef(
    new Map<
      string,
      CreateClaim & { hash: string; mailbox: string | null; at?: number; createdHere?: true }
    >(),
  );
  /** This composer's saves of its row the outbox holds (answered `queued`), by key: what each carried. */
  const waitingUpdates = useRef(new Map<string, { sig: string; hash: string; mailbox: string | null }>());
  /** One of them the engine kept as a new draft the server has not made yet: taken when it does. */
  const keptPending = useRef<{ key: string; sig: string; hash: string; mailbox: string | null } | null>(null);
  const sendsPressed = useRef(0);
  /** The binding the last Send was pressed under, until it is refused or withdrawn. */
  const pressedAt = useRef<number | null>(null);
  /** Bindings a discard or a confirmed send ended: their creates are dropped when they land. */
  const ended = useRef(new Set<number>());
  /** The row the last confirmed send went from — never a copy to delete. */
  const sentRow = useRef<string | null>(null);
  /** Writes counted; `reached` is the last one confirmed onto the row the composer holds. */
  const writeSeq = useRef(0);
  const reached = useRef<number | null>(null);
  /** The create whose own save is still awaiting its answer: that save decides it. */
  const inAirKey = useRef<string | null>(null);
  /** The binding whose save waited for its first save's answer: written once that answer is known. */
  const saveOwed = useRef<number | null>(null);
  /** Keys a reload found stored, until this engine shows them live or a drain says they are not. */
  const storedKeys = useRef(new Set<string>());
  const resolveRef = useRef<() => void>(() => {});
  const createsOff = useRef<(() => void) | null>(null);
  const watchCreates = useCallback(() => {
    const waits = claims.current.size > 0 || storedKeys.current.size > 0;
    if (createsOff.current === null && waits) {
      // Only a recovered connection wakes the editor. Ordinary mutation notifications
      // (including the retry itself) still settle claims without driving another write.
      let drains = engine.drainsCompleted?.();
      const retrying = new Set<string>();
      const timers = new Map<string, ReturnType<typeof setTimeout>>();
      let live = true;
      const attempt = async (key: string) => {
        const claim = claims.current.get(key);
        if (!live || !claim || claim.held || ended.current.has(claim.binding) || key === inAirKey.current)
          return;
        if (retrying.has(key) || timers.has(key)) return;
        retrying.add(key);
        try {
          const wait = await engine.retryDraftCreate(key);
          if (live && wait !== null) {
            timers.set(
              key,
              setTimeout(() => {
                timers.delete(key);
                void attempt(key);
              }, wait),
            );
          }
        } catch {
          // A failed drain leaves the durable write for the next wake.
        } finally {
          retrying.delete(key);
        }
      };
      const retry = () => {
        for (const key of claims.current.keys()) void attempt(key);
      };
      const off = engine.subscribe(() => {
        resolveRef.current();
        const now = engine.drainsCompleted?.();
        if (live && now !== drains) {
          drains = now;
          retry();
        }
      });
      const stopNetwork = subscribeBrowserNetwork(retry, () => {});
      createsOff.current = () => {
        live = false;
        off();
        for (const timer of timers.values()) clearTimeout(timer);
        stopNetwork();
      };
    } else if (createsOff.current !== null && !waits) {
      createsOff.current();
      createsOff.current = null;
    }
  }, [engine]);
  /** The message's claims, by key, beside its row in storage: a reload claims them again. */
  const storeClaims = useCallback(() => {
    const keys = [...claims.current].filter(([, c]) => c.binding === epoch.current).map(([k]) => k);
    writeComposeCreates(keys.slice(-STORED_CREATES), owner.current);
  }, []);
  const unclaim = useCallback(
    (key: string) => {
      if (claims.current.delete(key)) storeClaims();
    },
    [storeClaims],
  );
  /** Take a create back; `hold`: for a Send, whose ending decides one already on the wire. */
  const takeBack = useCallback(
    (key: string, hold: boolean) => {
      const c = claims.current.get(key);
      if (c === undefined) return;
      if (hold) c.held = true;
      if (typeof engine.withdrawQueued !== "function") {
        unclaim(key);
        return;
      }
      void engine
        .withdrawQueued(key)
        .then((said) => {
          if (said === "withdrawn" || (said === "gone" && landedOf(engine, key) === null)) unclaim(key);
          resolveRef.current();
        })
        .catch(() => undefined);
    },
    [engine, unclaim],
  );
  const sending = useCallback(
    (firstSave?: string) => {
      sendsPressed.current += 1;
      pressedAt.current = epoch.current;
      // The first save named by this send still has to finish. Retire other creates of this message.
      for (const [key, c] of [...claims.current]) {
        if (c.binding !== epoch.current) continue;
        if (key === firstSave) c.sends = sendsPressed.current;
        else takeBack(key, true);
      }
    },
    [takeBack],
  );

  const adopt = useCallback(
    (id: string, f: ComposeFields, revision?: string | null, kept?: SavedCompose) => {
      moveBinding();
      reached.current = null;
      storeClaims();
      base.current = revision ?? null;
      pendingLand.current = null;
      waitingUpdates.current.clear();
      keptPending.current = null;
      openWrite.current = false;
      draftIdRef.current = id;
      setDraftId(id);
      // DURABLY, because this hook's state does not survive a reload and the scratch buffer holding
      // the same message's text does — see `composeRowKey`.
      writeComposeRow(id, owner.current);
      saved.current = kept ? kept.signature : signatureOf(f);
      savedHash.current = kept ? kept.hash : holdsSig(f);
      const seq = confirmedComposeSeq(engine, id, revision);
      const mailbox = kept ? kept.mailbox : f.fromMailboxId;
      if (savedHash.current !== null)
        markComposeRowHolds(
          {
            row: id,
            sig: savedHash.current,
            fromMailboxId: mailbox,
            ...(revision ? { rev: revision } : {}),
            ...(seq === undefined ? {} : { seq }),
          },
          owner.current,
        );
      savedMailbox.current = mailbox;
      // A row taken over is a message this surface holds again — see `abandonedAt`.
      abandonedAt.current = null;
      setElsewhereAt(null);
      setSaveRefused(false);
    },
    [engine, moveBinding],
  );

  /**
   * THE STANDING ADOPTION'S TEARDOWN, held so {@link release} can end it. The adoption below can
   * WAIT — on a reload the mirror is empty and the answer arrives with a notification — and that
   * wait used to outlive the composer that started it: released the row, opened another message,
   * and when the mirror finally spoke the old id was adopted into the new editor, whose next
   * autosave wrote its text over the old message.
   */
  const adoptOff = useRef<(() => void) | null>(null);

  const release = useCallback(
    (keepEditor = false) => {
      moveBinding(keepEditor);
      reached.current = null;
      storeClaims();
      pendingLand.current = null;
      waitingUpdates.current.clear();
      keptPending.current = null;
      openWrite.current = false;
      /* THE CLOSE'S FLUSH MAY NOT RESURRECT THIS — see `abandonedAt`. Recorded here rather than at
       the doors: `discard` releases before it deletes, and every door that lets a message go
       passes through this one function. */
      abandonedAt.current = editorSignature(fieldsRef.current);
      /* A RELEASED COMPOSER SUBSCRIBES TO NOTHING — see {@link adoptOff}. Ended here rather than
       only in the effect's cleanup, which runs on unmount and says nothing about a composer that
       let go of its row while staying on screen. `adopted` is set with it: the question this
       surface was waiting on has an answer now, and the answer is that there is nobody to adopt
       into. */
      adoptOff.current?.();
      adoptOff.current = null;
      adopted.current = true;
      draftIdRef.current = null;
      setDraftId(null);
      writeComposeRow(null, owner.current);
      saved.current = null;
      savedHash.current = null;
      savedMailbox.current = null;
      base.current = null;
      setElsewhereAt(null);
      setSaveRefused(false);
    },
    [moveBinding],
  );

  /**
   * LET GO OF A ROW ANOTHER DEVICE ENDED — sent or deleted. No delete, the form stays, the text the
   * row held is not written again, and anything typed after is the next pause's new row.
   */
  const letGo = useCallback(
    (why: "sent" | "deleted" | "changed", rowId: string, kept?: { at: string }) => {
      /* WHAT THE ROW HELD AS FAR AS THIS TAB KNOWS, never the form: words typed here that never
       reached the row (a pause not yet run, a save refused offline) are text after it ended, and
       they are kept as the new draft by the next pause rather than counted as the row's. After a
       reload only the marker's hash may be known; known by neither, the form is kept (`null`) —
       unless a record of this browser's names the message: then the send was its own. */
      const form = signatureOf(fieldsRef.current);
      const own =
        why === "sent" &&
        sendRecordNames(COMPOSE_SEND_KEY, rowId, composeSessionId(owner.current), owner.current);
      /* CHANGED: the row holds the other version now, never this tab's words, so nothing on screen is
       the row's and the buffer stays — unless those words were already kept as a new draft. */
      const recoveryDetails =
        why === "deleted"
          ? hasLocalDetailsAfterDelete(fieldsRef.current)
          : hasComposeRecoveryDetails(fieldsRef.current);
      const at =
        why === "changed"
          ? kept
            ? editorSignature(fieldsRef.current, kept.at)
            : null
          : recoveryDetails
            ? null
            : (saved.current ?? (own || savedHash.current === holdsSig(fieldsRef.current) ? form : null));
      const holds = readComposeRowHolds(owner.current);
      const unsure =
        why === "deleted" &&
        form !== at &&
        holds !== null &&
        holds.row === rowId &&
        holds.pending === holdsSig(fieldsRef.current);
      release(why === "deleted");
      if (unsure) {
        keepUnsure(rowId, fieldsRef.current, holds);
        return;
      }
      abandonedAt.current = at;
      // Nothing new on screen: the buffer is the row's letter, and a reload must not make it a draft.
      if (form === at && why !== "changed") clearComposeDraft(owner.current);
      // Off screen, a letter sent elsewhere is not left in the composer: Compose would open it.
      if (why === "sent" && !activeRef.current && !recoveryDetails) {
        void putAwayRef.current(rowId, at, null);
        return;
      }
      setElsewhereAt({
        why,
        rowId,
        at,
        earlier: at === null,
        ...(why === "changed" ? { kept: kept !== undefined } : {}),
      });
    },
    [release, keepUnsure],
  );
  /** Late-bound: the write it needs is declared below. */
  const putAwayRef = useRef<(rowId: string, at: string | null, from: ComposeFields | null) => Promise<void>>(
    async () => {},
  );
  /** The mount found a letter sent elsewhere off screen: its words go once a sending mailbox is known. */
  const owedAway = useRef<{ rowId: string; from: ComposeFields } | null>(null);

  /**
   * The row this surface was holding when the tab died, adopted on mount. A reload restored the TEXT and
   * nothing about the row, so the first pause created one — one message under two rows, which unlocked
   * Send for an unverified send. It adopts only what the mirror calls a draft: an unknown id answers
   * `not_found` off the wire, and a row past `draft` is one the server refuses to send. A parked message
   * is neither adopted nor dropped ({@link holdOf} first; dropping minted the measured duplicate — the
   * same predicate `openDraft`'s parked door reads). "Mirror not loaded" is not "no such row": the mirror
   * is EMPTY at mount on a reload, so `unknown` WAITS — the engine's notifications drive the retry, and
   * every form-replacing door clears the stored id. Once.
   */
  const settledRef = useRef<(sentDraftId: string | null) => void>(() => {});
  /* LATE-BOUND, and not decoration: the adoption effect below is declared ABOVE `settleCompose`
     and its dependency array is `[engine]`, so naming the callback directly would capture the
     FIRST render's copy for the life of the mount — the temporal-dead-zone shape `AppShell` warns
     about one file over. The ref is assigned on every render, so the effect calls the current one. */
  const settleComposeRef = useRef<(fate: ComposeFate) => void>(() => {});
  const restoredPressFor = useCallback((rowId: string, fields = fieldsRef.current): string | undefined => {
    const fingerprint = composeWordsFingerprint(fields);
    if (fingerprint === null) return;
    const ownerScope = owner.current;
    const receipt = queuedSendForDraft(sentCopyNotesKey(ownerScope), composeOrigin(), rowId, fingerprint);
    if (receipt !== undefined) return receipt;
    const session = composeSessionId(ownerScope);
    if (session === null) return;
    return sendRecordsNaming(COMPOSE_SEND_KEY, rowId, session, ownerScope).find(
      ({ key, bfp }) => bfp === fingerprint && recordForEndedSend(key, ownerScope)?.session === session,
    )?.key;
  }, []);
  const settleMirrorSend = useCallback((rowId: string, key?: string) => {
    settleComposeRef.current({ kind: "sentByMirror", rowId, aboutThisCompose: true });
    if (key !== undefined) onRestoredSentRef.current?.(key);
  }, []);
  /* Not before this page knows which composer it is: a duplicated tab would adopt the original's
     row, and a dead tab's unit is taken by the same wait. */
  useEffect(
    () =>
      afterComposerReady(() => {
        if (adopted.current) return;
        const held = readComposeRow(owner.current);
        if (held === null) {
          adopted.current = true;
          return;
        }
        let checkedEarlierCopy = false;
        async function discardEarlierCopy(
          session: string,
          row: EngineDraft,
          sent: EngineDraft,
        ): Promise<void> {
          checkedEarlierCopy = true;
          adopted.current = true;
          const stillHeld = () =>
            readComposeRow(owner.current) === row.id && readComposeSession(owner.current) === session;
          const stillMatches = () =>
            composeBufferMatchesRevision(
              readComposeDraft(owner.current),
              readComposeRowHolds(owner.current),
              row,
            );
          const proved = await matchesDeliveredWords(engine, row, sent);
          if (!stillHeld()) return;
          const result =
            proved && stillMatches()
              ? await dropCopy(engine, COMPOSE_SEND_KEY, row.id, sent.id, owner.current, row.contentRevision)
              : null;
          if (!stillHeld()) return;
          if (result?.status !== "confirmed") {
            adopted.current = false;
            settle();
            return;
          }
          clearSavedComposeCopies(row, owner.current);
          releaseSendLockForRow(COMPOSE_SEND_KEY, sent.id, session, sendLockOwed(engine), owner.current);
          if (!stillMatches()) {
            goneAtStart(true);
            return;
          }
          release();
          clearComposeDraft(owner.current);
          onEmptiedRef.current?.();
        }
        /** `true` = the question is answered, whichever way; `false` = the mirror cannot say yet. */
        const settle = (): boolean => {
          /**
           * ── ONE ADOPTER PER DRAFT ROW, AND THE REGISTRY IS `composeRowKey` ITSELF ─────────────
           *
           * `held` was read when the wait began. If this composer has since taken another row — or
           * let go of the one it had — then the id in hand belongs to a message nobody here is
           * holding, and adopting it would point every later save and every Discard at that message
           * while showing somebody else's text. Dropped BY NAME rather than retried: the question is
           * answered, and the answer is that this surface is not the one to answer it.
           */
          if (readComposeRow(owner.current) !== held) {
            adopted.current = true;
            return true;
          }
          const session = readComposeSession(owner.current);
          if (!checkedEarlierCopy && session !== null) {
            const copy = earlierDraftOfSend(engine, owner.current, held, session);
            if (copy) {
              void discardEarlierCopy(session, copy.row, copy.sent);
              return true;
            }
          }
          /* A message we are still waiting on is neither adopted nor dropped:
         the row is kept written down and the question left open. Dropping it
         let the next pause mint a second row for this one message (the
         measured duplicate); adopting it would point every PUT, and a
         Discard's DELETE, at a row the server may be sending right now. So
         this surface takes no row while the park lasts — the same thing
         `openDraft`'s parked door does, from the same predicate — and the
         send stays named by the session, which refuses the press. `false`
         for `unknown` too, so the engine's notifications ask again: the
         record can resolve while this compose is still on screen. */
          const hold = holdOf(
            engine,
            {
              lane: COMPOSE_SEND_KEY,
              draftId: held,
              session: composeSessionId(owner.current),
            },
            owner.current,
          );
          /* ── A ROW THE SERVER CALLS `sent` IS OVER, AND HOLDING IT IS THE FALSE STATE ──────────
         The one status that settles rather than parks. The send committed and `/sync` brought the
         row back; the tab that owned the answer died before it could release the record, so this
         mount arrives holding a delivered message. Keeping it would leave the surface parked on a
         send that is finished — and would put "we couldn't confirm this" over it. The row is let
         go of and the record is settled on the mirror's own word, which is what the confirmed path
         does with the answer it received. */
          // prettier-ignore
          if ((hold.kind === "parked" && hold.status === "sent") || engine.confirmedDraft?.(held)?.status === "sent") {
            /* ANOTHER DEVICE'S SEND — no record of this browser's names the message — AND WORDS THIS
           ROW NEVER HELD: a tab closed or offline inside the pause, reopened after the send. The
           buffer is not what the row held at this browser's last write (or that is not known), so
           the words are kept as a new draft and said. This browser's own send settles below. */
            const buffer = readComposeDraft(owner.current);
            const holds = readComposeRowHolds(owner.current);
            const press = restoredPressFor(held, buffer);
            const recoveryDetails = hasComposeRecoveryDetails(buffer);
            const differsFromSaved = recoveryDetails || holds?.row !== held || holds.sig !== holdsSig(buffer);
            const ownSend =
              press !== undefined || sendRecordNames(COMPOSE_SEND_KEY, held, session, owner.current);
            if (
              worthSaving(buffer) &&
              (buffer.draftVersions !== undefined || (!ownSend && differsFromSaved))
            ) {
              adopted.current = true;
              moveBinding();
              writeComposeRow(null, owner.current);
              saved.current = null;
              abandonedAt.current = null;
              // Off screen they go to Drafts from the buffer (the form may not hold them yet).
              if (!activeRef.current) {
                openWrite.current = false;
                if (!recoveryDetails) owedAway.current = { rowId: held, from: buffer };
              }
              setElsewhereAt({ why: "sent", rowId: held, at: null, earlier: true });
              return true;
            }
            /* INVARIANT T(b). This arm used to release the record and drop the held row and stop
           there — which left the DELIVERED TEXT in the form with the projection reading idle, and
           the next ordinary press minted a second Idempotency-Key for a message the mirror says
           was already sent. It is the live confirmed path's ending now, from the same function. */
            adopted.current = true;
            /* THE ROW THIS MOUNT IS HOLDING IS THE MESSAGE — it was read out of storage a moment ago
           and the refusal above proves it is still written there, so the identity is exact. */
            settleMirrorSend(held, press);
            return true;
          }
          if (tombstoned(engine, held)) {
            goneAtStart();
            return true;
          }
          if (hold.kind === "unknown") askServer();
          if (hold.kind !== "free") return false;
          adopted.current = true;
          moveBinding();
          // What the row holds is known here only as the marker's hash, and only for this row.
          const marked = readComposeRowHolds(owner.current);
          savedHash.current = marked !== null && marked.row === held ? marked.sig : null;
          base.current = marked !== null && marked.row === held ? (marked.rev ?? null) : null;
          // The stored copy is what the row held at this browser's last write: nothing to write back.
          const buffer = readComposeDraft(owner.current);
          if (savedHash.current !== null && savedHash.current === holdsSig(buffer))
            saved.current = signatureOf(buffer);
          draftIdRef.current = held;
          setDraftId(held);
          // `saved` stays `null` on purpose: what the account holds for this row is not known to this
          // mount, so the first change writes an UPDATE to it rather than being deduped away.
          return true;
        };
        /* A ROW DELETED WHILE THIS TAB WAS CLOSED: absent from the mirror once a drain of this page has
       completed, it is asked of the server once. Gone, the stored letter is cleared when it holds
       nothing the row did not, and kept as a new draft otherwise; never written back to the row. */
        let asked = false;
        function askServer(): void {
          if (
            asked ||
            engine.read().get("draft", held!) != null ||
            typeof engine.draftOnServer !== "function"
          )
            return;
          if ((engine.drainsCompleted?.() ?? 0) === 0) return;
          asked = true;
          void engine.draftOnServer(held!).then((answer) => {
            if (answer !== "gone") return;
            reconcileComposeRecovery(engine, owner.current, { discarded: held! });
            if (!adopted.current && readComposeRow(owner.current) === held) goneAtStart();
          });
        }
        function goneAtStart(editedDuringCleanup = false): void {
          adopted.current = true;
          moveBinding();
          adoptOff.current?.();
          adoptOff.current = null;
          saved.current = null;
          savedHash.current = null;
          const buffer = readComposeDraft(owner.current);
          const holds = readComposeRowHolds(owner.current);
          const ours = holds !== null && holds.row === held;
          if (
            !worthSaving(buffer) ||
            (!editedDuringCleanup &&
              ours &&
              holds.sig === holdsSig(buffer) &&
              !hasLocalDetailsAfterDelete(buffer))
          ) {
            openWrite.current = false;
            clearComposeDraft(owner.current);
            onEmptiedRef.current?.();
            return;
          }
          writeComposeRow(null, owner.current);
          if (ours && holds.pending === holdsSig(buffer)) {
            keepUnsure(held!, buffer, holds);
            return;
          }
          abandonedAt.current = null;
          setElsewhereAt({ why: "deleted", rowId: held!, at: null, earlier: true });
        }
        if (settle()) return;
        let off: (() => void) | null = engine.subscribe(() => {
          if (settle()) {
            off?.();
            off = null;
            adoptOff.current = null;
          }
        });
        /* HANDED TO `release` — see {@link adoptOff}. Assigned after the subscription rather than
       inside it so there is never a moment where the wait exists and nothing can end it. */
        adoptOff.current = () => {
          off?.();
          off = null;
        };
        return () => {
          off?.();
          off = null;
          adoptOff.current = null;
        };
      }, owner.current),
    [engine, moveBinding, release, restorePass],
  );

  const discard = useCallback(
    async (guard?: FileDiscard) => {
      const baseAtPress = base.current;
      const id = draftIdRef.current ?? readComposeRow(owner.current);
      const session = readComposeSession(owner.current);
      // The message ends here: its creates are taken back, and one already on the wire is dropped when it lands.
      ended.current.add(epoch.current);
      for (const [key, c] of [...claims.current])
        if (c.binding === epoch.current) {
          c.held = false;
          takeBack(key, false);
        }
      /**
       * A held row is released, never deleted — invariant S(2). The guard is here, in the primitive,
       * rather than at each door: `cancelCompose` calls this, so does {@link
       * ComposeAutosave.settled}'s phantom-copy branch, and a later door would too. A row whose send
       * may already have gone is the only surviving copy of that message and the account's only
       * record the send happened — deleting it on an abandoned compose is how a delivered message
       * stops being findable (the client half of the server's `send_recorded` 409). `unknown` is
       * refused: a browser that cannot read its own record has no evidence the row is free, and a
       * delete that has reached the server cannot be taken back.
       */
      const hold = holdOf(
        engine,
        {
          lane: COMPOSE_SEND_KEY,
          draftId: id ?? readComposeRow(owner.current),
          session: composeSessionId(owner.current),
        },
        owner.current,
      );
      if (hold.kind !== "free") {
        // Let go of it without deleting: the form is being abandoned, the row is not.
        release();
        return;
      }
      const kept: SavedCompose = {
        signature: saved.current,
        hash: savedHash.current,
        mailbox: savedMailbox.current,
      };
      release();
      clearEndedComposeCopies({ draftId: id, session }, owner.current);
      if (!id) return;
      const pending = updates.get(id);
      const before = guard ? guard.revision : (baseAtPress ?? engine.confirmedDraft?.(id)?.contentRevision);
      updates.hide(id, true);
      let row: EngineDraft | undefined;
      let revision: string | undefined;
      let result: MutationResult;
      try {
        if (pending) await pending.done;
        const observed = engine.confirmedDraft?.(id);
        row = observed && updates.latestRow(observed);
        const own = updates.afterSave(id, pending?.ticket);
        revision = own?.contentRevision ?? before;
        const report = (answer: MutationResult) => {
          guard?.answer(answer);
          if (answer.status === "confirmed") {
            if (row) clearSavedComposeCopies(row, owner.current);
            writeReplyMeta(`draft:${id}`, {}, owner.current);
          } else if (answer.status === "rolled_back" && !composerGone.current)
            onDiscardRefused.current?.(id, answer);
        };
        result = await updates.discard(
          id,
          revision ? { ifContentRevision: revision } : {},
          (version, onSettled) =>
            engine.mutate({ kind: "draft_discard", draftId: id, ...version }, { onSettled }),
          () =>
            !sendRecordNames(COMPOSE_SEND_KEY, id, session, owner.current) &&
            !sendNamesRow(engine, COMPOSE_SEND_KEY, id),
          report,
          pending?.ticket,
          guard,
        );
        if (guard) {
          if (result.status === "queued") guard.answer(result);
          else report(result);
          return async (): Promise<RestoreDiscardedCompose | null> => {
            const outcome = await guard.undo();
            if (outcome === "refused") return null;
            return {
              draftId: outcome === "deleted" ? null : id,
              bind: (fields) => {
                if (outcome === "deleted") restoreFiles.current = { id };
                else if (guard.unchanged()) adopt(id, fields, revision, kept);
              },
            };
          };
        }
        if (result.status !== "queued") {
          report(result);
          return;
        }
      } finally {
        updates.hide(id, false);
      }
      return async (): Promise<RestoreDiscardedCompose | null> => {
        if ((await engine.withdrawQueued?.(result.key).catch(() => "unknown")) !== "withdrawn") return null;
        return {
          draftId: id,
          bind: (fields) => {
            const current = engine.confirmedDraft?.(id);
            if (
              row &&
              current &&
              current.contentRevision === revision &&
              current.updatedAt === row.updatedAt
            ) {
              adopt(id, fields, revision, kept);
            }
          },
        };
      };
    },
    [adopt, engine, release, takeBack, updates],
  );

  /**
   * ── INVARIANT T's ONE FUNCTION ──────────────────────────────────────────────────────────────
   *
   * See {@link ComposeAutosave.settleCompose}. Both arms end with the compose either ADOPTING the
   * resolving row or CLEARING the way the live path clears — never populated behind an idle
   * projection, which is the state all three reviewed sequences arrived at.
   */
  // prettier-ignore
  const settleCompose = useCallback((fate: ComposeFate) => {
    if (fate.kind === "refusedWithRow") {
      /* Only a composer holding no row takes it: one that holds another, or has one written down
         that the mount adoption is still asking about, keeps what it has. Taken by `adopt`, which
         marks the text on screen as the row's (the send wrote it there), so a close right after
         the refusal writes nothing to a row the mirror may not have drained yet. */
      const written = readComposeRow(owner.current);
      if (!fate.aboutThisCompose || draftId !== null || (written !== null && written !== fate.rowId)) return;
      adoptOff.current?.();
      adoptOff.current = null;
      adopted.current = true;
      const carried = epoch.current;
      adopt(fate.rowId, fieldsRef.current, engine.read().get<EngineDraft>("draft", fate.rowId)?.contentRevision ?? null);
      // Still this message: its creates are judged beside the row it holds now.
      for (const c of claims.current.values()) if (c.binding === carried) c.binding = epoch.current;
      storeClaims();
      return;
    }
    if (fate.kind === "changedElsewhere") {
      if (!fate.aboutThisCompose || (draftId ?? readComposeRow(owner.current)) !== fate.rowId) return;
      letGo("changed", fate.rowId);
      // The send ended refused, so its in-flight state is no reason to hold the words back.
      void forkNowRef.current().then((next) => { onForkedRef.current?.(next.kind === "saved"); });
      return;
    }
    /**
     * WHICH MESSAGE THIS SETTLEMENT IS ABOUT, BEFORE ANYTHING IS DONE ABOUT IT. Everything below
     * acts on the composer — it judges the row, drops it, clears the buffer, empties the form —
     * and all of it is destruction for any message but the one that was sent, the phantom-copy
     * judgement worst of all, which DELETES the row it decides against. A send confirming while
     * somebody was writing the next message threw that message away.
     *
     * A settlement about a message this surface no longer holds is left alone. The record stands,
     * so that message is still recognised if it comes back.
     */
    if (!fate.aboutThisCompose) {
      console.warn(
        "ohmail: send_settled_unbound — a send settled for a compose this surface no longer "
        + "holds; the message on screen is a different one and was left alone",
      );
      return;
    }
    /* ── sentByMirror: THE LIVE CONFIRMED PATH, and `onSendSettled` calls this same code ──────
       Order matters and is the live one: the row is judged first (released if the send used it,
       discarded if the send made its own and this hook adopted a phantom), then the durable record
       for the row AND the session goes, then the held row, then the scratch buffer — which is what
       `clearLaneScratch` does on the live path and what NOTHING did on the reload path, leaving
       the delivered text in the form. Idempotent where the live path already did it. */
    clearEndedComposeCopies(
      { draftId: fate.rowId, session: readComposeSession(owner.current) },
      owner.current, undefined, composeWordsFingerprint(fieldsRef.current),
    );
    settledRef.current(fate.rowId);
    if (fate.rowId !== null) {
      releaseSendLockForRow(COMPOSE_SEND_KEY, fate.rowId, composeSessionId(owner.current), sendLockOwed(engine), owner.current);
    }
    writeComposeRow(null, owner.current);
    clearComposeDraft(owner.current);
    onClearedRef.current?.(fate.toList ?? "ohbox");
  }, [draftId, adopt, engine, letGo, storeClaims]);

  const settled = useCallback(
    (sentDraftId: string | null) => {
      // The send used this row (or there is no row): the ordinary release. A row the send did
      // NOT use is a phantom copy of the delivered message and is deleted — see the interface.
      ended.current.add(epoch.current);
      sentRow.current = sentDraftId;
      // Confirmed: a create the press held is decided by the ended message, and dropped.
      for (const c of claims.current.values()) if (c.binding === epoch.current) c.held = false;
      if (draftIdRef.current === null || draftIdRef.current === sentDraftId) release();
      else void discard();
      resolveRef.current();
    },
    [release, discard],
  );

  /* The current render's inputs, for the save that runs from outside a render — the close's
     flush. `fieldsRef` above holds the form; these hold the rest. */
  const mailboxRef = useRef(mailboxId);
  mailboxRef.current = mailboxId;
  const keepRowMailbox = opts.keepRowMailbox ?? false;
  const keepRowMailboxRef = useRef(keepRowMailbox);
  keepRowMailboxRef.current = keepRowMailbox;
  const sendInFlightRef = useRef(sendInFlight);
  sendInFlightRef.current = sendInFlight;
  /** Whether the lane's send carries this composer's message: a create always, a row it names, or a press under this binding. */
  const carried = useCallback(
    (row: string | null): boolean =>
      (sendInFlightRef.current && (row === null || pressedAt.current === epoch.current)) ||
      (row !== null && sendNamesRow(engine, COMPOSE_SEND_KEY, row)),
    [engine],
  );
  /**
   * THIS COMPOSER IS GONE: its mount ended (the scope did, an account's sign-out). Set by the cleanup declared above
   * the belt, so it is set before the belt's leaving save. A save of a composer that is gone still goes to the
   * account; it mints no session, and writes the row and its holds only beside its letter ({@link unitStands}).
   * Not `gone`: that is the write's own word for a row deleted elsewhere.
   */
  const composerGone = useRef(false);
  /** The message's session for a save: read and never minted once the composer is gone. */
  const sessionNow = (): string | null =>
    composerGone.current ? readComposeSession(owner.current) : composeSessionId(owner.current);
  /**
   * MAY THE ROW AND ITS HOLDS BE WRITTEN NOW: always while the composer stands; once it is gone, only while its
   * stored letter under its scope stands. A row is half of the letter's unit and never stands without it: the account's
   * sweep took the letter, and a row written after it is adopted under an empty form when the account comes back,
   * whose next letter is then written over the one saved here.
   */
  // A first save can give a detached letter its row. An update answering after close must leave
  // the saved marker alone so the next page can recognize words another device never saw.
  const unitStands = (creating = false): boolean =>
    !composerGone.current ||
    (creating
      ? storedComposeDraft(owner.current)
      : localStorageDoor("compose.draft").get(composeDraftKey(owner.current)) !== null);
  const activeHold = useCallback(
    () =>
      holdOf(
        engine,
        {
          lane: COMPOSE_SEND_KEY,
          draftId: readComposeRow(owner.current),
          session: composeSessionId(owner.current),
        },
        owner.current,
      ),
    [engine],
  );
  /** A flush waits for the write belonging to the active editor. */
  const inFlightP = useRef<Promise<void> | null>(null);

  // Removing the last file is an edit even when the rest of the letter is empty.
  // Only clear names from the version this composer saved or opened.
  const needsSave = (fields: ComposeFields, row: string | null): boolean => {
    if (hasContentToSave(fields)) return true;
    const names = row === null ? undefined : engine.read().get<EngineDraft>("draft", row)?.attachmentNames;
    return !!names?.length && saved.current === signatureOf(fields, names);
  };

  /**
   * THE WRITE, AND ITS ONE IMPLEMENTATION — the pause's and the close's. Every refusal is asked
   * HERE rather than at the two call sites, the rule this hook already keeps for the parked-row
   * checks: a door that forgets one cannot reach the wire. The three that answer `nothing` while
   * the form holds text — the ceiling, no mailbox to send from, a parked message — are each
   * stated on screen for as long as they stand, so a close over one of them loses nothing
   * silently.
   */
  const writeNow = useCallback(
    async (asNew = false, fork = false, from?: ComposeFields, leave?: SwitchCopy): Promise<ComposeFlush> => {
      const f = from ?? fieldsRef.current;
      const row = asNew ? null : draftIdRef.current;
      // A substitute sender is written on a create only — see `keepRowMailbox`.
      const mailbox = row !== null && keepRowMailboxRef.current ? null : mailboxRef.current;
      if (!leave && !needsSave(f, row)) return { kind: "nothing" };
      const signature = signatureOf(f);
      // THE MESSAGE THIS SURFACE LET GO OF, UNCHANGED SINCE — see `abandonedAt`.
      if (editorSignature(f, signature) === abandonedAt.current) return { kind: "nothing" };
      // A moved sending mailbox is a change on its own — see `savedMailbox`. Only for a row that
      // exists (a create carries the mailbox anyway) and only against a KNOWN base.
      const mailboxMoved =
        row !== null && mailbox !== null && savedMailbox.current !== null && mailbox !== savedMailbox.current;
      if (!leave && signature === saved.current && !mailboxMoved) return { kind: "nothing" };
      /* ── THE CEILING IS STATED BEFORE THE PUT, NOT DISCOVERED AS A 413 ────────────────────────
       The server refuses EITHER half past `DRAFT_BODY_MAX_BYTES`, so both halves go through one
       predicate over the effective body: a ceiling a surface states for one half of a message and
       not the other is a rule a person cannot learn. Nothing is taken away from the author — the
       text stays in the form and in the scratch buffer, `saved` is not advanced, and the first
       edit back under the ceiling saves it all. `draftNoteKey` renders this one. */
      if (draftOverCeiling(f.body, f.html)) return { kind: "tooLong" };
      // A create with no mailbox would be a 400 the user cannot act on, and the From line is
      // already saying there is nowhere to send from. Nothing is written until there is.
      if (row === null && !mailbox) return { kind: "nothing" };
      // A RECIPIENT IS NOT A MESSAGE — see {@link worthCreating}. Only the create arm; an existing
      // row keeps saving whatever the form holds, empty subject and body included.
      if (row === null && !worthCreating(f)) return { kind: "nothing" };
      if (inFlight.current && !leave) {
        if (row === null) saveOwed.current = epoch.current;
        return { kind: "nothing" };
      }
      const forwardSources = forwardSourcesForSave(f.forwardSources);
      const alternate = alternateOf(f.draftVersions);
      if (alternate && draftOverCeiling(alternate.text, alternate.html)) return { kind: "tooLong" };
      // A buffer from before originals were saved on the account needs to read them first.
      if (f.forwardSources !== undefined && forwardSources === undefined) return { kind: "nothing" };
      /* `parked`, NOT "anything but free" — the difference is a compose that can still save. A row
       the MIRROR cannot name (deleted on another device, or a mirror still loading) answers
       `unknown`, and refusing the write on it would stall the surface for good: nothing would ever
       be written to the account again while that id sat in storage. The measured duplicate is the
       RECORD arm (a send this browser is waiting on, named by its session), which `parked` covers.
       Asked at WRITE time and not only when the timer was armed: two seconds pass in between, and
       a compose with an armed save was measured being replaced by the reopen of a row the server
       holds as unconfirmed. */
      const hold = holdOf(
        engine,
        {
          lane: COMPOSE_SEND_KEY,
          draftId: readComposeRow(owner.current),
          session: sessionNow(),
        },
        owner.current,
      );
      if (hold.kind === "parked") return { kind: "nothing" };
      // A send pressed before the first save has no row. Its answer can still be waiting at boot.
      if (row === null && pressedWordsOwed(engine, sessionNow(), f, owner.current)) {
        return { kind: "nothing" };
      }
      // A row written in the recovery unit owns this message while mount adoption is pending.
      if (row === null && !asNew && readComposeRow(owner.current) !== null) return { kind: "nothing" };
      /* ── AND NOTHING IS WRITTEN WHILE THIS MESSAGE'S SEND IS ON ITS WAY ───────────────────────
       The send carries the words pressed. A create here would be a SECOND row for the message (the
       press beat the first save, so the adapter makes one), and a save of the row lands after the
       send's answer: the hand-off's close and a send longer than the pause both wrote it, and the
       sent row stayed in Drafts. The send's own row reaches this hook through its `entityId`.
       Another draft opened while an earlier letter's send waits is not that message: its row saves. */
      // A replay can finish the first save and wake autosave before React sees the waiting send.
      if (!fork && carried(row)) return { kind: "nothing" };
      // The first save has not reached the account: these words take its place, never a second draft's.
      const first =
        row === null ? waitingCreate(engine, claims.current, epoch.current, sendsPressed.current) : null;
      const waited = first === null ? undefined : claims.current.get(first.key);
      if (first?.wire) {
        saveOwed.current = epoch.current;
        return { kind: "nothing" };
      }
      if (waited?.sig === signature && waited.mailbox === mailbox) return { kind: "nothing" };
      inFlight.current = true;
      const era = epoch.current;
      const sendsAt = sendsPressed.current;
      const seq = ++writeSeq.current;
      // A create's key is minted here and claimed before the await: a door asks for it while it waits.
      const key = row === null ? (first?.key ?? crypto.randomUUID()) : undefined;
      const source = restoreFiles.current;
      if (key !== undefined && source) source.key ??= key;
      const filesOf = key !== undefined && source?.key === key ? source.id : undefined;
      if (key !== undefined) {
        claims.current.set(key, {
          sig: signature,
          hash: holdsSig(f),
          mailbox,
          binding: era,
          sends: sendsAt,
          held: false,
          seq,
          at: Date.now(),
          ...(waited === undefined || waited.createdHere ? { createdHere: true as const } : {}),
        });
        inAirKey.current = key;
        storeClaims();
        watchCreates();
      }
      /* A 404 to a PUT is the server's word only when the mirror held the row: an absent row is
       refused locally with the same 404 (a resync between pages), and absence is not a delete. */
      const mirrored = row === null ? undefined : engine.read().get<EngineDraft>("draft", row);
      let gone = false;
      let changed = false;
      let refusal: string | null = null;
      let sentAlready = false;
      let outcome: ComposeFlush = { kind: "failed", reason: null };
      const update = row === null ? undefined : updates.begin(row, f, base.current, mirrored, leave);
      const refused = (copy: SwitchCopy) => {
        if (!composerGone.current) onSwitchRefused.current?.(copy);
      };
      const run = (async () => {
        try {
          /* Parsed HERE and not by `composePlan`, because the two answer different questions. The
           plan refuses to SEND anything when one address is unparseable — a half-typed address
           must not go on the wire. A draft is a thing somebody is still writing, so the
           recipients that DO parse are stored and the rest stay in the form, where the text
           they were typed as is the only faithful record of them. */
          const to = parseRecipients(f.to).addresses;
          const cc = parseRecipients(f.cc ?? "").addresses;
          const bcc = parseRecipients(f.bcc ?? "").addresses;
          const attachmentNames = missingComposeFiles(f);
          const hadFiles =
            row !== null && engine.read().get<EngineDraft>("draft", row)?.attachmentNames?.length;
          // Publishing an optimistic row can re-render the whole list. Give the incoming
          // editor its first frame first. A hidden window may never receive a frame.
          if (leave) await afterDraftSwitch();
          if (update?.wait) await update.wait;
          const stated = update?.entry.revision;
          const result = await engine.mutate(
            {
              kind: "draft_save",
              draftId: row,
              ...(filesOf ? { filesOf } : {}),
              // The version these words were written on: a row moved off it refuses them.
              ...(stated ? { ifContentRevision: stated } : {}),
              // The mailbox rides CREATE and UPDATE alike: on an update it re-homes the row to
              // the current From resolution, which is what makes a pick taken after the first
              // keystroke real on the account rather than cosmetic in this tab.
              ...(mailbox ? { mailboxId: mailbox } : {}),
              // The message a forward carries, so the row reopened anywhere still forwards it.
              ...(f.forwardOf ? { forwardOfMessageId: f.forwardOf } : {}),
              // The kept files, only when there is a list: no screen clears another device's choice.
              ...(f.forwardOf && f.forwardParts ? { forwardParts: [...f.forwardParts] } : {}),
              ...(forwardSources !== undefined ? { forwardSources } : {}),
              ...(alternate !== undefined ? { replyAlternate: alternate } : {}),
              ...(attachmentNames.length || hadFiles ? { attachmentNames } : {}),
              subject: f.subject,
              body: f.body,
              html: f.html ? f.html : null,
              to,
              cc,
              bcc,
            },
            key !== undefined
              ? { key }
              : {
                  onSettled: (receipt) => {
                    if (update?.queued) update.end(receipt, refused);
                  },
                },
          );
          update?.end(result, refused);
          if (
            row !== null &&
            era !== epoch.current &&
            draftIdRef.current === row &&
            result.status === "confirmed" &&
            result.revision &&
            base.current === stated
          ) {
            // Reopened during this save. Advance the base, never replace newer typing.
            base.current = result.revision;
            saved.current = signature;
            savedHash.current = holdsSig(f);
            markComposeRowHolds(
              { row, rev: result.revision, sig: savedHash.current, fromMailboxId: f.fromMailboxId },
              owner.current,
            );
          }
          if (key !== undefined) inAirKey.current = null;
          // Answered here: only a create the outbox holds stays claimed, with the words it holds.
          if (key !== undefined && result.status !== "queued" && result.status !== "confirmed") {
            if (waited !== undefined && createLive(engine, key)) claims.current.set(key, waited);
            else unclaim(key);
          }
          /* A ROLLED-BACK WRITE IS THE ONE THE CLOSE MAY NOT LEAVE ON: the account does not hold
           this message and nothing here will try again. `queued` is not that — the verb is
           durable in the outbox before it reaches the wire, so it is on its way and the composer
           may go. */
          if (result.status === "rolled_back") {
            gone =
              mirrored != null &&
              era === epoch.current &&
              (result.error?.status === 404 || result.error?.code === "not_found");
            changed = row !== null && era === epoch.current && result.error?.code === "draft_changed";
            refusal = result.id;
            // The row was already sent: the send carried the message, so there is nothing to refuse.
            sentAlready = row !== null && era === epoch.current && result.error?.code === "draft_sent";
            if (sentAlready) {
              outcome = { kind: "nothing" };
              return;
            }
            if (!gone && era === epoch.current) setSaveRefused(true);
            // A waiting update of these words is no longer what the row will hold.
            if (era === epoch.current && pendingLand.current?.row === row) {
              pendingLand.current = null;
              const prev = readComposeRowHolds(owner.current);
              if (unitStands()) {
                markComposeRowHolds(
                  {
                    row,
                    sig: savedHash.current ?? (prev?.row === row ? prev.sig : ""),
                    ...(base.current ? { rev: base.current } : {}),
                  },
                  owner.current,
                );
              }
            }
            outcome = { kind: "failed", reason: result.error?.message ?? null };
            return;
          }
          if (era === epoch.current) setSaveRefused(false);
          // A create after the row moved elsewhere: the words on screen are kept, and may be said so.
          if (row === null && era === epoch.current) {
            setElsewhereAt((e) =>
              e !== null && e.why === "changed" && e.kept !== true ? { ...e, kept: true } : e,
            );
          }
          if (result.status !== "confirmed") {
            /* A CREATE THE OUTBOX HOLDS (offline): no row until it lands, and this message's send
             takes it back (`sending`) — at once when the send went while this was answered. */
            if (
              key !== undefined &&
              result.status === "queued" &&
              sendsPressed.current !== sendsAt &&
              claims.current.get(key)?.held !== true
            ) {
              takeBack(key, true);
            }
            // An update the outbox holds: if the row moves meanwhile, the engine keeps it as a new draft.
            if (row !== null && result.status === "queued" && era === epoch.current) {
              const hash = holdsSig(f);
              waitingUpdates.current.set(result.key, { sig: signature, hash, mailbox });
              pendingLand.current = {
                row,
                signature,
                hash,
                shape: rowShapeOf(
                  { subject: f.subject, body: f.body, html: f.html, to, cc, bcc, attachmentNames },
                  f.forwardOf && f.forwardParts ? f.forwardParts : undefined,
                  forwardSources,
                  alternate,
                ),
                parts: Boolean(f.forwardOf && f.forwardParts),
                sources: forwardSources !== undefined,
                alternate: alternate !== undefined,
              };
              const prev = readComposeRowHolds(owner.current);
              if (unitStands()) {
                markComposeRowHolds(
                  {
                    row,
                    sig: savedHash.current ?? (prev?.row === row ? prev.sig : ""),
                    pending: hash,
                    ...(base.current ? { rev: base.current } : {}),
                  },
                  owner.current,
                );
              }
            }
            openWrite.current = false;
            outcome = { kind: "saved" };
            return;
          }
          /* THE FORM WAS ABANDONED WHILE THIS WAS IN FLIGHT — see `epoch`. A CREATE is undone,
           because the row it just made belongs to a message that has been discarded, sent or
           replaced and nothing on screen will ever refer to it again. An UPDATE is left alone:
           `discard` already deleted that row (the delete is what the user asked for), and
           `release` deliberately keeps it (a send turned it into a sent message). */
          if (era !== epoch.current) {
            if (key !== undefined) unclaim(key);
            if (row === null && result.entityId) {
              await engine.mutate({ kind: "draft_discard", draftId: result.entityId });
            }
            outcome = { kind: "nothing" };
            return;
          }
          // ADOPTED, not assumed. `entityId` is the server's id and is present only on a
          // confirmed create; without it the next pass would create a second row, which is the
          // whole failure this hook exists to avoid.
          // The row and its holds stand beside the letter, or not at all — see `unitStands`.
          const unit = unitStands(row === null);
          if (row === null && result.entityId) {
            // A close awaiting this create can save again before React commits the id.
            draftIdRef.current = result.entityId;
            setDraftId(result.entityId);
            // Beside the state, for the reload — see the adoption effect above.
            if (unit) {
              abandonedAt.current = null;
              createdHere.current = result.entityId;
              writeComposeRow(result.entityId, owner.current);
            }
            /* NOTHING IS WRITTEN ONTO A RECORD HERE, and the reason is worth stating because an
             earlier version of this did exactly that. A save cannot reach this line while an
             unresolved record names the message — the refusal above answers it at write time —
             so a row created here belongs to a message nothing is waiting on. The row a record
             needs to know about is the one this surface was ALREADY holding when the record was
             written, and that is bound where the record is written (`mail-send.ts`). */
          }
          saved.current = signature;
          savedHash.current = holdsSig(f);
          reached.current = seq;
          pendingLand.current = null;
          if (result.revision) base.current = result.revision;
          const savedRow = row ?? result.entityId;
          if (savedRow && unit) {
            const savedSeq =
              result.revision && result.seq !== null && result.seq > 0
                ? result.seq
                : confirmedComposeSeq(engine, savedRow, result.revision);
            markComposeRowHolds(
              {
                row: savedRow,
                sig: savedHash.current,
                fromMailboxId: f.fromMailboxId,
                ...(base.current ? { rev: base.current } : {}),
                ...(savedSeq === undefined ? {} : { seq: savedSeq }),
              },
              owner.current,
            );
          }
          if (key !== undefined) unclaim(key);
          if (mailbox) savedMailbox.current = mailbox;
          openWrite.current = false;
          outcome = { kind: "saved" };
        } catch (err) {
          update?.end(undefined, refused);
          /* The text is still in the form and still in the local buffer, and `saved` is not
           advanced, so the next change tries again. The PAUSE says nothing about it — a draft
           that could not be written is not worth a sentence while somebody is typing — but the
           CLOSE does: it is the last moment at which saying nothing would be a loss. */
          outcome = { kind: "failed", reason: err instanceof Error ? err.message : null };
        } finally {
          if (key !== undefined && inAirKey.current === key) inAirKey.current = null;
        }
      })();
      inFlightP.current = run;
      await run;
      if (inFlightP.current === run) {
        inFlight.current = false;
        inFlightP.current = null;
      }
      // THE SERVER SAYS THE ROW IS GONE: let go of it, and what this save carried becomes the new row.
      if (gone && row !== null && draftIdRef.current === row) {
        letGo("deleted", row);
        return writeNow(true);
      }
      // SENT ELSEWHERE: let go of the row, as its `sent` arriving by `/sync` does; never a new row here.
      if (
        sentAlready &&
        row !== null &&
        draftIdRef.current === row &&
        !sendRecordNames(COMPOSE_SEND_KEY, row, sessionNow(), owner.current)
      ) {
        const press = restoredPressFor(row);
        if (press === undefined) letGo("sent", row);
        else settleMirrorSend(row, press);
        return { kind: "nothing" };
      }
      /* THE ROW MOVED ELSEWHERE SINCE THESE WORDS' VERSION: never overwritten, never merged. The
       other version stays the row's; what was typed here becomes a new draft. */
      if (changed && row !== null && draftIdRef.current === row) {
        letGo("changed", row);
        const next = await writeNow(true, true);
        // The words are safe in the new draft: the refused save is nothing to review.
        if (next.kind === "saved" && refusal !== null)
          void engine.discardAbandoned?.(refusal).catch(() => undefined);
        onForkedRef.current?.(next.kind === "saved");
        return next.kind === "saved" ? { kind: "forked" } : next;
      }
      resolveRef.current();
      return outcome;
    },
    [
      engine,
      letGo,
      watchCreates,
      storeClaims,
      unclaim,
      takeBack,
      restoredPressFor,
      settleMirrorSend,
      updates,
    ],
  );
  /** The new draft of a fork: after any save on the wire, past the send-in-flight guard. */
  const forkNow = useCallback(async (): Promise<ComposeFlush> => {
    const pending = inFlightP.current;
    if (pending) await pending;
    return writeNow(true, true);
  }, [writeNow]);
  const forkNowRef = useRef(forkNow);
  forkNowRef.current = forkNow;

  /** The write's late-bound handle, for {@link putAwayRef}. */
  const writeNowRef = useRef(writeNow);
  writeNowRef.current = writeNow;
  /** The words a save holds for this message: its row's (bound before the render shows it), or a create on its way. */
  const keptNow = (sig: string): boolean =>
    (saved.current === sig && readComposeRow(owner.current) !== null) ||
    [...claims.current.values()].some((c) => c.binding === epoch.current && c.sig === sig);
  const putAside = async (): Promise<boolean> => {
    const f = fieldsRef.current;
    if (hasUnfinishedRecipient(f)) return false;
    if (!somethingWritten(f)) return true;
    // Files live in this browser only: no row takes them, so the letter stays where it can be seen.
    if ((f.attachments?.length ?? 0) > 0) return false;
    const sig = signatureOf(f);
    const pending = inFlightP.current;
    if (pending) await pending;
    const first = waitingCreate(engine, claims.current, epoch.current, sendsPressed.current);
    if (first?.wire) {
      // Its first save is on the wire: how that ends decides where these words go.
      await engine.settledDraftCreate?.(first.key).catch(() => null);
      while (inFlightP.current !== null) await inFlightP.current;
    }
    if (fieldsRef.current !== f) return false;
    if (keptNow(sig) || holdsOnScreen()) return true;
    const wrote = await writeNowRef.current(true, false, f);
    return wrote.kind === "saved" || wrote.kind === "forked" || keptNow(sig);
  };
  /**
   * A LETTER SENT ELSEWHERE, OFF SCREEN: the composer ends holding nothing, so Compose opens a blank
   * letter. Nothing typed since (`at`, what the row held) is simply let go; words typed since, or not
   * known to be the row's, are saved once as a new draft and said. A save refused leaves them here.
   */
  putAwayRef.current = async (rowId, at, from) => {
    const f = from ?? fieldsRef.current;
    const sig = signatureOf(f);
    const emptied = (): void => {
      clearComposeDraft(owner.current);
      setElsewhereAt(null);
      onEmptiedRef.current?.();
    };
    // The account can store the displayed body, but the recovery buffer owns its alternate and files.
    if (hasComposeRecoveryDetails(f)) return;
    if (sig === at || !worthSaving(f)) {
      emptied();
      return;
    }
    const era = epoch.current;
    // A save already on the wire decides first: it may have kept the words, or its answer may be late.
    const pending = inFlightP.current;
    if (pending) await pending;
    // A door gave the composer another message meanwhile: that one is not this rule's.
    if (epoch.current !== era) return;
    const wrote = keptNow(sig) ? "saved" : (await writeNowRef.current(true, false, f)).kind;
    if (epoch.current !== era) return;
    // Left here only when no save holds the words: a refusal or a failure, never a dedupe.
    if (wrote !== "saved" && !keptNow(sig)) {
      if (from !== null) openWrite.current = true;
      setElsewhereAt({ why: "sent", rowId, at, earlier: at === null });
      return;
    }
    release();
    emptied();
    onKeptSentRef.current?.();
  };

  useEffect(() => {
    if (!active && !openWrite.current) return;
    // The send carries the words pressed: nothing is armed while it is on its way.
    if (sendInFlight && carried(draftId)) return;
    if (!needsSave(fields, draftId)) return;
    const signature = signatureOf(fields);
    const mailboxMoved =
      draftId !== null &&
      mailboxId !== null &&
      !keepRowMailbox &&
      savedMailbox.current !== null &&
      mailboxId !== savedMailbox.current;
    if (signature === saved.current && !mailboxMoved) return;
    /* Whether to ARM, asked over the same refusals {@link writeNow} asks again when it fires:
       there is nothing to wait two seconds for when the write would be refused either way, and
       asking again at fire time is what closes the two-second window (see there). */
    if (draftOverCeiling(fields.body, fields.html)) return;
    if (draftId === null && !mailboxId) return;
    if (draftId === null && !worthCreating(fields)) return;
    // prettier-ignore
    if (holdOf(engine, {
      lane: COMPOSE_SEND_KEY, draftId: readComposeRow(owner.current), session: composeSessionId(owner.current),
    }, owner.current).kind === "parked") return;
    if (draftId === null && pressedWordsOwed(engine, sessionNow(), fields, owner.current)) return;
    const timer = window.setTimeout(() => {
      void writeNow();
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
    // `elsewhereAt`: a row let go of at mount changes no other input, and its words wait on this.
  }, [engine, fields, mailboxId, keepRowMailbox, active, draftId, sendInFlight, writeNow, elsewhereAt]);

  const switchAway = (snapshot: ComposeFields): boolean => {
    const id = draftIdRef.current;
    if (
      id === null ||
      saveRefused ||
      flushing.current ||
      carried(id) ||
      elsewhereAt ||
      readComposeRow(owner.current) !== id ||
      draftOverCeiling(snapshot.body, snapshot.html) ||
      (snapshot.forwardSources && !forwardSourcesForSave(snapshot.forwardSources))
    )
      return false;
    const other = alternateOf(snapshot.draftVersions);
    if (other && draftOverCeiling(other.text, other.html)) return false;
    if (activeHold().kind !== "free") return false;
    const pending = updates.get(id);
    if (
      !pending &&
      signatureOf(snapshot) === saved.current &&
      (keepRowMailboxRef.current || mailboxRef.current === savedMailbox.current)
    )
      return true;
    const kept = updates.keep(owner.current, id, snapshot, base.current);
    if (!kept) return false;
    if (kept !== true) void writeNow(false, false, snapshot, kept);
    // The outgoing update owns its snapshot. The next editor has its own debounce.
    inFlight.current = false;
    inFlightP.current = null;
    return true;
  };

  const flushing = useRef<Promise<ComposeFlush> | null>(null);
  const flush = useCallback((): Promise<ComposeFlush> => {
    if (flushing.current !== null) return flushing.current;
    const keepLatest = async (): Promise<ComposeFlush> => {
      let keptCopy = false;
      for (;;) {
        // The save on the wire carries its earlier snapshot. Finish it before taking the next one.
        while (inFlightP.current !== null) await inFlightP.current;
        const snapshot = fieldsRef.current;
        // Only a new letter created in this editor can be discarded on close.
        const id = draftIdRef.current;
        const emptied =
          !worthSaving(snapshot) &&
          !snapshot.attachments?.length &&
          snapshot.sig?.kind !== "edited" &&
          !snapshot.forwardOf &&
          !carried(id);
        if (emptied && id !== null && id === createdHere.current && pendingLand.current === null) {
          // Leave a newer revision alone. Discard checks the send hold and sends the revision.
          const row = engine.confirmedDraft?.(id);
          if (row && (row.contentRevision ?? null) === base.current) {
            await discard();
            return { kind: "nothing" };
          }
        }
        // Reconnect adopts a queued create unless this editor emptied it before closing. Until then it
        // takes the latest words, so Drafts shows and keeps what was on screen.
        if (id === null && !draftOverCeiling(snapshot.body, snapshot.html)) {
          const waiting = [...claims.current].find(
            ([key, claim]) => claim.binding === epoch.current && createLive(engine, key),
          )?.[1];
          if (waiting && (emptied || waiting.held)) {
            if (emptied && waiting.createdHere && !waiting.held && readComposeRow(owner.current) === null)
              await discard();
            return { kind: "nothing" };
          }
        }
        const result = await writeNow();
        if (result.kind === "failed" || result.kind === "tooLong") return result;
        keptCopy ||= result.kind === "forked";
        if (fieldsRef.current === snapshot) return keptCopy ? { kind: "forked" } : result;
      }
    };
    flushing.current = keepLatest().finally(() => {
      flushing.current = null;
    });
    return flushing.current;
  }, [engine, writeNow, discard, carried]);

  /* Declared ABOVE the belt: at unmount the cleanups run in this order, so the composer is gone before it leaves. */
  useEffect(() => {
    composerGone.current = false;
    return () => {
      composerGone.current = true;
    };
  }, []);
  /**
   * THE BELT ON EVERY CLOSE PATH NO DOOR CAN INTERCEPT — the rail, a `g` jump, the browser's
   * Back, the shell unmounting. Routing is hash-driven, so none of them passes through a function
   * the composer owns. When `active` falls, the same flush waits out the wire and saves the latest
   * words with the engine and scope of this mount. The doors (Escape, the close control)
   * await {@link ComposeAutosave.flush} themselves, so they can refuse to leave on a failure —
   * this cannot, and it is the same write either way.
   */
  useEffect(() => {
    if (!active) return;
    return () => {
      void flush();
    };
  }, [active, flush]);
  useEffect(() => {
    const o = owedAway.current;
    // Opened on screen first: the note shows, and the close below puts the letter away.
    if (o === null || active) {
      owedAway.current = null;
      return;
    }
    if (mailboxId === null) return;
    owedAway.current = null;
    void putAwayRef.current(o.rowId, null, o.from);
  }, [active, mailboxId, elsewhereAt]);
  /* A COMPOSER THAT SHOWED A LETTER SENT ELSEWHERE, CLOSED BY ANY EXIT: after the close's save it
     ends holding nothing, as off screen it would have from the start. */
  const elsewhereRef = useRef(elsewhereAt);
  elsewhereRef.current = elsewhereAt;
  useEffect(() => {
    const e = elsewhereRef.current;
    if (active || e === null || e.why !== "sent") return;
    // Closed by its own Send (a new letter, handed off): the send's settle ends the composer.
    if (pressedAt.current === epoch.current) return;
    void (async () => {
      const pending = inFlightP.current;
      if (pending) await pending;
      if (activeRef.current || elsewhereRef.current !== e) return;
      await putAwayRef.current(e.rowId, e.at, null);
    })();
  }, [active]);

  /**
   * ANOTHER DEVICE ENDING THE ROW ENDS THIS EDITOR'S HOLD ON IT. A `sent` read by status (no record
   * of this browser's) while no send of this surface is in flight is another device's send. A
   * delete is the mirror's TOMBSTONE for the row — a delta the server sent — never mere absence: a
   * resync empties the mirror before refilling it, and a pruned row is absent too. This page's own
   * delete ({@link ownDraftDiscard}) and a park by record are not "elsewhere".
   */
  useEffect(() => {
    if (draftId === null) return;
    /* THE RE-BOOTSTRAP ARM: a 410's snapshot lacks a row deleted meanwhile, with no tombstone. A
       row this page saw live and the mirror no longer holds once a drain has completed since is
       asked of the server, once; its 404 is the delete. A pruned or refilling row answers held. */
    let seenLive = false;
    let absentAsOf: string | null | undefined;
    let asked = false;
    // Let go of once: a notification before the release renders would release the next message.
    let ended = false;
    const check = (): void => {
      if (ended) return;
      const land = pendingLand.current;
      if (land !== null && land.row === draftId) {
        const r = engine.store?.get?.<EngineDraft>("draft", draftId);
        if (
          r != null &&
          rowShapeOf(
            r,
            land.parts === true ? (r.forwardParts ?? null) : undefined,
            land.sources === true ? r.forwardSources : undefined,
            land.alternate ? r.replyAlternate : undefined,
          ) === land.shape
        ) {
          pendingLand.current = null;
          saved.current = land.signature;
          savedHash.current = land.hash;
          markComposeRowHolds(
            { row: draftId, sig: land.hash, ...(base.current ? { rev: base.current } : {}) },
            owner.current,
          );
        }
      }
      if (draftIdRef.current !== draftId || sendInFlightRef.current) return;
      const session = composeSessionId(owner.current);
      const hold = holdOf(engine, { lane: COMPOSE_SEND_KEY, draftId, session }, owner.current);
      if (hold.kind === "parked" && hold.by === "status" && hold.status === "sent") {
        ended = true;
        const press = restoredPressFor(draftId);
        if (press === undefined) letGo("sent", draftId);
        else settleMirrorSend(draftId, press);
        return;
      }
      if (hold.kind === "parked" || ownDiscards.has(draftId)) return;
      if (tombstoned(engine, draftId)) {
        ended = true;
        letGo("deleted", draftId);
        return;
      }
      if (engine.read().get("draft", draftId) != null) {
        seenLive = true;
        absentAsOf = undefined;
        return;
      }
      if (!seenLive || asked || typeof engine.draftOnServer !== "function") return;
      const asOf = engine.freshness?.().asOf ?? null;
      if (absentAsOf === undefined) {
        absentAsOf = asOf;
        return;
      }
      if (asOf === null || asOf === absentAsOf) return;
      asked = true;
      void engine.draftOnServer(draftId).then((answer) => {
        if (answer !== "gone") return;
        reconcileComposeRecovery(engine, owner.current, { discarded: draftId });
        if (draftIdRef.current === draftId && !ownDiscards.has(draftId)) {
          letGo("deleted", draftId);
        }
      });
    };
    check();
    return engine.subscribe(check);
  }, [engine, draftId, letGo, restoredPressFor, settleMirrorSend]);

  /**
   * AN EDIT THAT WAITED ON THE OUTBOX, KEPT AS A NEW DRAFT BY THE ENGINE because the row moved
   * elsewhere meanwhile. This composer's own edit: it takes the new draft, so later words go there
   * and not to a third. An edit a reload brought back is known by its row, once, while the composer still holds
   * that row; what is on screen is then saved to the new draft again. Each is said once — by the composer's alert
   * on screen, otherwise a toast.
   */
  const keptAsNew = useCallback(
    (entries: readonly KeptAsNewDraft[]): void => {
      const say = (key: string, onScreen: boolean): void => {
        if (keptSaid.has(key)) return;
        keptSaid.add(key);
        if (!onScreen) onKeptAsNewRef.current?.(entries.find((k) => k.key === key)?.why ?? "changed");
      };
      for (const k of entries) {
        const waited = waitingUpdates.current.get(k.key);
        const back =
          k.restored === true &&
          !keptSaid.has(k.key) &&
          (draftIdRef.current ?? readComposeRow(owner.current)) === k.from;
        const mine = back || (waited !== undefined && draftIdRef.current === k.from);
        const pending =
          keptPending.current?.key === k.key && draftIdRef.current === null ? keptPending.current : null;
        if (!mine && pending === null) {
          say(k.key, false);
          continue;
        }
        if (k.row === null) {
          if (waited === undefined) continue;
          letGo("changed", k.from, { at: waited.sig });
          keptPending.current = { key: k.key, ...waited };
          say(k.key, activeRef.current);
          continue;
        }
        const w = (mine ? waited : pending) ?? null;
        /* SENT ELSEWHERE, OFF SCREEN, AND THE NEW DRAFT HOLDS ALL OF IT: the composer ends holding nothing,
           as for any letter sent elsewhere ({@link putAwayRef}); the words are in Drafts. */
        const shown = fieldsRef.current;
        if (
          k.why === "sent" &&
          !activeRef.current &&
          w?.sig === signatureOf(shown) &&
          !hasComposeRecoveryDetails(shown)
        ) {
          release();
          keptPending.current = null;
          clearComposeDraft(owner.current);
          setElsewhereAt(null);
          onEmptiedRef.current?.();
          say(k.key, false);
          continue;
        }
        adoptOff.current?.();
        adoptOff.current = null;
        adopted.current = true;
        moveBinding();
        reached.current = null;
        storeClaims();
        waitingUpdates.current.clear();
        keptPending.current = null;
        openWrite.current = false;
        draftIdRef.current = k.row;
        setDraftId(k.row);
        writeComposeRow(k.row, owner.current);
        saved.current = w?.sig ?? null;
        savedHash.current = w?.hash ?? null;
        savedMailbox.current = w?.mailbox ?? null;
        base.current = k.revision ?? engine.read().get<EngineDraft>("draft", k.row)?.contentRevision ?? null;
        markComposeRowHolds(
          { row: k.row, sig: w?.hash ?? "", ...(base.current ? { rev: base.current } : {}) },
          owner.current,
        );
        abandonedAt.current = null;
        setElsewhereAt({ why: k.why ?? "changed", rowId: k.from, at: null, earlier: true, kept: true });
        say(k.key, activeRef.current);
      }
    },
    [engine, letGo, moveBinding, release, storeClaims],
  );

  const elsewhere =
    elsewhereAt === null
      ? null
      : {
          why: elsewhereAt.why,
          typedSince: elsewhereAt.at === null || editorSignature(fields) !== elsewhereAt.at,
          earlier: elsewhereAt.earlier,
          kept: elsewhereAt.kept === true,
        };

  const notSent = useCallback(() => {
    // Refused or withdrawn: a create the press held is this message's again, as if no Send went.
    if (pressedAt.current === epoch.current) pressedAt.current = null;
    for (const c of claims.current.values()) {
      if (c.binding !== epoch.current || !c.held) continue;
      c.held = false;
      c.sends = sendsPressed.current;
    }
    resolveRef.current();
  }, []);

  const holdsCreate = useCallback(
    (key: string): boolean => claims.current.get(key)?.binding === epoch.current,
    [],
  );
  const awaitCreate = useCallback(
    (key: string, f: ComposeFields) => {
      release();
      abandonedAt.current = null;
      claims.current.set(key, {
        sig: signatureOf(f),
        hash: holdsSig(f),
        mailbox: f.fromMailboxId,
        binding: epoch.current,
        sends: sendsPressed.current,
        held: false,
        seq: writeSeq.current,
      });
      saved.current = signatureOf(f);
      savedHash.current = holdsSig(f);
      storeClaims();
      watchCreates();
      resolveRef.current();
    },
    [release, storeClaims, watchCreates],
  );
  /** Claims a reload found stored for the message in the buffer, once this engine shows them. */
  restoreClaimsRef.current = () => {
    for (const key of readComposeCreates(owner.current))
      if (!claims.current.has(key)) storedKeys.current.add(key);
    watchCreates();
    resolveRef.current();
  };

  /**
   * A CLAIMED CREATE HAS LANDED — on the reconnect flush, a boot's replay or its own save — and is
   * decided by {@link landingOf}. A create the engine no longer carries, and that made no row, ends.
   */
  resolveRef.current = () => {
    for (const key of [...storedKeys.current]) {
      if (createLive(engine, key)) {
        storedKeys.current.delete(key);
        claims.current.set(key, {
          sig: "",
          hash: "",
          mailbox: null,
          binding: epoch.current,
          sends: sendsPressed.current,
          held: false,
          seq: -1,
        });
      } else if ((engine.drainsCompleted?.() ?? 0) > 0) storedKeys.current.delete(key);
    }
    for (const [key, c] of [...claims.current]) {
      if (key === inAirKey.current) continue;
      const made = landedOf(engine, key);
      if (made === null) {
        if (!createLive(engine, key)) unclaim(key);
        continue;
      }
      const row = draftIdRef.current ?? readComposeRow(owner.current);
      const at = landingOf(c, {
        binding: epoch.current,
        ended: ended.current,
        sends: sendsPressed.current,
        row,
      });
      if (at === "wait") continue;
      unclaim(key);
      if (at === "keep") continue;
      if (at === "drop") {
        dropCopy(engine, COMPOSE_SEND_KEY, made.id, sentRow.current, owner.current);
        continue;
      }
      if (at === "take") {
        setDraftId(made.id);
        draftIdRef.current = made.id;
        saved.current = c.sig === "" ? null : c.sig;
        savedHash.current = c.hash === "" ? null : c.hash;
        base.current = made.revision;
        if (unitStands(true)) {
          abandonedAt.current = null;
          createdHere.current = c.createdHere ? made.id : null;
          writeComposeRow(made.id, owner.current);
          if (c.hash !== "")
            markComposeRowHolds(
              { row: made.id, sig: c.hash, ...(made.revision ? { rev: made.revision } : {}) },
              owner.current,
            );
        }
        if (c.mailbox) savedMailbox.current = c.mailbox;
        openWrite.current = false;
        reached.current = c.seq;
        void writeNow();
        continue;
      }
      void carry(c, made.id);
    }
    watchCreates();
    if (saveOwed.current === null || inFlight.current) return;
    const first = waitingCreate(engine, claims.current, epoch.current, sendsPressed.current);
    if (first?.wire) return;
    const owes = saveOwed.current === epoch.current;
    saveOwed.current = null;
    if (owes && first !== null) void writeNow();
  };
  /** The row the composer holds takes the newest words; the copy goes once a later write reached it. */
  const carry = async (c: CreateClaim, copy: string): Promise<void> => {
    const pending = inFlightP.current;
    if (pending) await pending;
    if (draftIdRef.current === null) return;
    await writeNow();
    if (copyGoes(c, reached.current, saved.current))
      dropCopy(engine, COMPOSE_SEND_KEY, copy, sentRow.current, owner.current);
  };
  /* Subscribed only while a create waits: a composer with none is woken by nothing. */
  useEffect(
    () => () => {
      createsOff.current?.();
      createsOff.current = null;
    },
    [engine],
  );

  /* `settled` is defined below `settleCompose` and is called from inside it — through a ref, so
     the two are not forced into one declaration order by a dependency cycle. */
  settledRef.current = settled;
  settleComposeRef.current = settleCompose;
  const epochNow = useCallback((): number => epoch.current, []);
  const editorEpochNow = useCallback((): number => editorEpoch.current, []);
  const baseNow = useCallback((): string | null => base.current, []);
  const rowNow = (): string | null => draftIdRef.current ?? readComposeRow(owner.current);
  const firstSave = (): { key: string; at?: number } | null => {
    if (rowNow() !== null) return null;
    const ours = (key: string): boolean => claims.current.get(key)?.binding === epoch.current;
    const key =
      inAirKey.current !== null && ours(inAirKey.current)
        ? inAirKey.current
        : engine
            .inFlightMutations?.()
            .find(
              ({ key, mutation }) => mutation.kind === "draft_save" && mutation.draftId === null && ours(key),
            )?.key;
    return key === undefined ? null : { key, at: claims.current.get(key)?.at };
  };
  const holdsOnScreen = (): boolean => {
    const f = fieldsRef.current;
    if (hasUnfinishedRecipient(f)) return false;
    if (!needsSave(f, draftIdRef.current)) return true;
    const sig = signatureOf(f);
    // The row's or a create's, an update on the outbox, or the message let go of unchanged.
    if (keptNow(sig) || pendingLand.current?.signature === sig) return true;
    if (abandonedAt.current === editorSignature(f, sig)) return !hasLocalDeletedDraftEdits(owner.current);
    // The row marker: what the bound row held at this browser's last write (a launch, before adoption).
    const marked = readComposeRowHolds(owner.current);
    if (
      marked !== null &&
      marked.row === readComposeRow(owner.current) &&
      marked.sig === holdsSig(f) &&
      marked.pending === undefined &&
      marked.gone !== true
    )
      return true;
    const hold = activeHold();
    if (hold.kind !== "parked") return false;
    /* The words a send answered unverified carried, as its press recorded them (`SendLock.bfp`): its own
       save wrote them, a signature folded in, before the send went. Files are on no row. */
    const pressed =
      (f.attachments?.length ?? 0) === 0 && holdsSig(readComposeDraft(owner.current)) === holdsSig(f)
        ? composeBufferFingerprint(owner.current)
        : null;
    if (
      pressed !== null &&
      sendRecordsNaming(
        COMPOSE_SEND_KEY,
        readComposeRow(owner.current),
        composeSessionId(owner.current),
        owner.current,
      ).some((r) => r.unverified && r.bfp === pressed)
    )
      return true;
    // A park's row holds what it held; words typed since are on no row, as its saves are refused.
    const row = hold.draftId ?? readComposeRow(owner.current);
    const d = row !== null ? engine.read().get<EngineDraft>("draft", row) : undefined;
    const line = (xs: readonly EmailAddress[] | null | undefined): string =>
      (xs ?? []).map((a) => a.address).join(", ");
    return (
      typeof d?.body === "string" &&
      !reopenWouldOverwrite(f, {
        ...f,
        attachments: [],
        forwardSources: d.forwardSources,
        draftVersions: versionsOf(d.replyAlternate, { text: d.body, html: d.html ?? "" }),
        to: line(d.to),
        cc: line(d.cc),
        bcc: line(d.bcc),
        subject: d.subject ?? "",
        body: d.body,
      })
    );
  };
  const adoptionAnswered = (): boolean => adopted.current;
  const rowHoldsOnScreen = (): boolean => {
    const row = draftIdRef.current;
    if (row === null || row !== readComposeRow(owner.current)) return false;
    const names = engine.confirmedDraft(row)?.attachmentNames ?? [];
    return saved.current === signatureOf(fieldsRef.current, names);
  };
  const endWaiting = useCallback(() => {
    ended.current.add(epoch.current);
    for (const c of claims.current.values()) if (c.binding === epoch.current) c.held = false;
    resolveRef.current();
  }, []);

  return {
    draftId,
    adopt,
    release,
    restoringFiles: restoreFiles.current !== null,
    discard,
    flush,
    switchAway,
    firstSave,
    rowNow,
    sending,
    notSent,
    holdsCreate,
    awaitCreate,
    restored,
    settled,
    settleCompose,
    elsewhere,
    saveRefused,
    epochNow,
    editorEpochNow,
    baseNow,
    keptAsNew,
    holdsOnScreen,
    putAside,
    adoptionAnswered,
    rowHoldsOnScreen,
    endWaiting,
    recoverDeletedDraft: elsewhere?.why === "deleted" && hasLocalDeletedDraftEdits(owner.current),
  };
}
