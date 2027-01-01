"use client";

/**
 * REPLY, COMPOSE, DRAFTS AND SENDS — everything that puts words on the wire.
 *
 * One module because they are one path with four entrances: the inline reply, the compose form,
 * a draft row reopened, and a mailto: click the operating system handed the host. They share the
 * send doors (`useMailSend`, the send lock, `onSendSettled`), the signature and From resolution,
 * and the autosaved row. The seven effects keep the order they had. `replyTo` stays the shell's —
 * the route transition closes the editor — and arrives here as an input. Lifted out of
 * `AppShell.tsx` unchanged (ARCH-022).
 */
import type {
  ComposeAttachment,
  EmailAddress,
  EngineDraft,
  EngineMessage,
  EngineMutation,
} from "@ohmail/wire";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  hasSendRecipients,
  addressBook,
  draftBodyKnown,
  forwardPress,
  forwardSubject,
  MutationRejectedError,
  isOwnOutbound,
  isProtectedMessage,
  isSendSaveRefusal,
  pressVerdict,
  replySubject,
  intentOf,
  sendAndDonePlanFor,
  sendingMailboxId,
  type ForwardAsk,
  type EntityReader,
  type KeptAsNewDraft,
  type MutationResult,
  type OhmailEngine,
  type SendAndDonePlan,
  type TriagePileEntry,
  type WaitingSend as AskingSend,
} from "@ohmail/client-engine";
import { readLetterBody } from "../reader/open-conversation.js";
import { SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";
import { draftOverCeiling, repairLegacyDraftHtml } from "@trafficflow/core/outbound-text";
import { letterCap, type SendSurface } from "../write/file-rules.js";
import type { UndoToastFn } from "../press/undo-door.js";
import {
  alternateOf,
  versionsOf,
  clearComposeDraft,
  clearEndedComposeCopies,
  composePlan,
  moveComposeWindow,
  recoverClosedComposeRow,
  composerId,
  composeSessionId,
  readComposeSession,
  EMPTY_COMPOSE,
  hasLocalDeletedDraftEdits,
  markComposeRowHolds,
  hasRecoverableLetter,
  missingComposeFiles,
  onComposeStorageChanged,
  parseRecipients,
  readComposeDraft,
  readComposeCreates,
  readComposeRow,
  readComposeRowHolds,
  requiredMissingAttachments,
  signatureOf,
  prepareDraftRecovery,
  parkLocalLetter,
  keepSwitchCopy,
  closedLetters,
  type ClosedLetter,
  takeReloadedComposeRow,
  whenComposerReady,
  writeComposeDraft,
  writeComposeRow,
  writeComposeSession,
  type ComposeFields,
  type ReadSavedDraftBody,
  type RecoveredComposeRow,
  type ComposePrefill,
  type MailSend as MailSendMutation,
} from "./compose.js";
import {
  discardKeepsRow,
  hasUnfinishedRecipient,
  reopenWouldOverwrite,
  ownDraftDiscard,
  reconcileComposeRecovery,
  sigOf,
  holdsSig,
  useComposeAutosave,
  worthSaving,
  type ComposeFate,
  type ComposeFlush,
} from "./compose-autosave.js";
import { useAskedPeople } from "./asked-people.js";
import {
  answeredBefore,
  formatRecipientChips,
  optionsFromFacts,
  optionsFromMirror,
  replyEnvelopeOnWire,
  replyEnvelopePlan,
  replyRecipients,
  resolveComposeFrom,
  resolveReplyFrom,
  type ReplyEnvelopeEdit,
} from "./compose-from.js";
import type { ConsentState } from "../consent/consent-state.js";
import { NEW_LETTER, useDraftReply, type DraftedReply, type DraftReplyWire } from "./draft-reply.js";
import type { DraftVersions, OwnText } from "./draft-reply-control.js";
import { createLive, dropCopy, handleOf, landedOf, twins } from "./draft-creates.js";
import {
  bindLandedUndoCopies,
  finishUndoCopy,
  forgetUndoCopy,
  keepUndoCopy,
  readDraftEditorMeta,
  recoverUndoCopies,
  recoverUndoCopyFor,
} from "./undo-draft-copy.js";
import {
  accountSigOf,
  replyContentMarker,
  replyContentMatches,
  sameReplyWords,
  saveReplyDraft,
  solelyEditedReplyBody,
  useReplyAutosave,
  type ReplyDraftForm,
} from "./reply-autosave.js";
import {
  claimKeptReply,
  keptReplyForm,
  keptReplyLanes,
  takeableReplies,
  useAfterFirstSync,
} from "./kept-replies.js";
import { readReplyDraftWrite, recordReplyDraftWrite, withReplyDraftWrite } from "./reply-draft-write.js";
import {
  forwardSourcesForSave,
  forwardSourceOf,
  forwardSourcesOf,
  loadForwardSources,
  selectedMessages,
  selectionSubject,
  withForwardFiles,
} from "./forward-selection.js";
import { forwardEnvelopePlan, forwardSend } from "./forward-send.js";
import { forwardPartsOf, useForwardFiles, type ForwardFilesPlan } from "./forward-files.js";
import { filesOfRow, useDraftFiles, withJoined } from "./draft-files.js";
import { serverFileOf, totalBytes } from "../write/file-rules.js";
import {
  adoptLegacyReplyLanes,
  clearReplyLane,
  COMPOSE_SEND_KEY,
  composeRowWaits,
  finishOrphanedReply,
  heldRowUnverified,
  inlineForwardKey,
  pressSavedRow,
  promoteOrphanedReplyLane,
  readReplyDraft,
  readReplyMeta,
  readLandedDraft,
  readReplyVersions,
  replyDockState,
  replyLanesOf,
  SEND_IN_FLIGHT_PHASES,
  sendKeyOf,
  pressedWordsOwed,
  sendLockOwed,
  sendNeedsContent,
  sendPendingInDurableOutbox,
  sendPendingInOutbox,
  sentCopyNoteOf,
  sentCopySay,
  sentCopyReport,
  standingSendKey,
  standingSendRow,
  useMailSend,
  writeReplyDraft,
  writeReplyMeta,
  type CancelSaid,
  type LaneEnvelope,
  type LanePromotionPlan,
  type OutcomeDetail,
  type RefusedRow,
  type ReplyEditorMeta,
  type SendPhase,
  type SendState,
} from "./mail-send.js";
import { useScheduledTakeBack } from "./scheduled-take-back.js";
import { sendLine } from "./send-line.js";
import { useSendText } from "./mail-send-text.js";
import type { MailboxFacts } from "../mail-state/mail-state.js";
import {
  appendRich,
  EMPTY_RICH,
  escapeAsParagraphs,
  hasEditedQuotedHistory,
  isRichEmpty,
  type RichValue,
} from "./rich-text.js";
import { joinRecipients, splitRecipients } from "./recipient-lines.js";
import { documentHidden } from "../session/document-hidden.js";
import { syncMayRead } from "../session/sync-scheduler.js";
import { RESTART_FLUSH_MS, holdFilesForRestart, holdForRestart } from "../doors/app-update.js";
import {
  attachSendLockDraft,
  discardDecision,
  holdOf,
  recordForEndedSend,
  releaseSendLock,
  sendRecordNames,
  sendRecordOnLane,
  sendRecordsNaming,
} from "./send-lock.js";
import { offerComposeWindowFiles, takeComposeWindowFiles } from "./compose-window-files.js";
import { setComposeDoor } from "./compose-door.js";
import {
  readFilingUndo,
  releaseSendAndDone,
  rememberFilingUndo,
  takeFilingUndo,
  type FilingStep,
} from "./send-release.js";
import type {
  ComposerPlace,
  ComposerWords,
  DiscardRefusal,
  MailboxEntity,
  SupportSeed,
} from "./composer-types.js";
import {
  effectiveSignature,
  effectiveSignatureHtml,
  SIG_FOLLOWING,
  withSignature,
  withoutSignature,
  type SignatureState,
} from "./signature.js";
import { useStableCallback } from "../press/stable-callback.js";
import type { ShellDispatch } from "../press/shell-dispatch.js";
import { UNDO_MS } from "../press/index.js";
import { DraftUpdates, fileDiscard, type FileDiscard } from "./draft-updates.js";
import {
  draftChanged,
  draftWasSent,
  type DiscardResult,
  type DraftDiscardTarget,
  type WithdrawResult,
} from "../drafts/door.js";
import type { StorageScope } from "../storage/scope.js";
import type { Translator } from "../text/translator.js";
import { noteReplyPress } from "./sent-reveal.js";
import type { OhboxReplyDone } from "../ohbox/index.js";

/** How long a Not sent notice stands; a second ending inside it widens it to a count. */
const NOT_SENT_TOAST_MS = 8000;

const sameRich = (a: RichValue, b: RichValue): boolean => a.text === b.text && a.html === b.html;

function keepReplyVersions(local: DraftVersions, saved: DraftVersions): DraftVersions {
  const alternate = local.shown === "draft" ? "yours" : "draft";
  const a = local[alternate];
  const b = saved[alternate];
  return sameReplyWords(a, b) || isRichEmpty(b)
    ? local
    : { ...local, [alternate]: isRichEmpty(a) ? b : appendRich(a, b) };
}

/**
 * WHETHER A DRAFT MAY BE OPENED YET — a named unit for the reason `makeHydrateBody` is.
 *
 * A bounded sync page can carry a draft row without its text, and the stale-resume freshen
 * applies page 1 over the mirror on every session older than five minutes. Seeded as "" that row
 * is an empty editor whose next autosave PUT replaces what the person wrote. So an unknown body
 * is fetched (`GET /drafts/:id`, one read) and the editor opens only with the text in hand; a
 * read that cannot answer opens nothing and says so, because every other arm shows the message
 * as shorter than it is.
 */
export async function openDraftDecision(
  draft: EngineDraft,
  io: {
    readDraftBody: OhmailEngine["readDraftBody"];
    openWithBody: (draft: EngineDraft, body: string) => void;
    unavailable: () => void;
  },
): Promise<void> {
  const open = (row: EngineDraft, body: string): void => {
    const html = row.html;
    const repaired =
      typeof html === "string" && typeof row.rationale === "string"
        ? repairLegacyDraftHtml(html, body)
        : html;
    io.openWithBody(html === repaired ? row : { ...row, html: repaired }, body);
  };
  if (draftBodyKnown(draft)) {
    /* `?? ""` is unreachable past the predicate and is the type's, not a default: an empty string
       is a KNOWN body and takes this arm, which is what lets somebody clear a draft. */
    open(draft, draft.body ?? "");
    return;
  }
  const fetched = await io.readDraftBody(draft.id);
  if (fetched === null) {
    io.unavailable();
    return;
  }
  const content = typeof fetched === "string" ? { body: fetched } : fetched;
  open(
    { ...draft, replyAlternate: undefined, ...content, contentRevision: draft.contentRevision },
    content.body,
  );
}

/** No queued edit kept as a new draft, as one stable value. */
const NO_KEPT: readonly KeptAsNewDraft[] = [];
type DiscardPress = string | NonNullable<FileDiscard>;

function discardTarget(
  engine: OhmailEngine,
  updates: DraftUpdates,
  draftId: string,
  row: EngineDraft | undefined,
  shown: DraftDiscardTarget | undefined,
  files?: FileDiscard,
) {
  // A first save can land during Undo. Its original revision belongs to the press, even if
  // a later save now owns the server row.
  const stored = engine.confirmedDraft?.(draftId);
  const confirmedRow = stored && updates.latestRow(stored);
  if (files) {
    if (files.id !== draftId || !files.revision) return null;
    return { confirmedRow, revision: files.revision, version: { ifContentRevision: files.revision } };
  }
  const waiting =
    stored?.savedBy &&
    engine
      .pendingMutations?.()
      .some(({ mutation }) => mutation.kind === "draft_save" && mutation.draftId === draftId);
  const revision =
    shown?.pendingCreate === undefined
      ? (shown ?? (waiting && row ? updates.latestRow(row) : confirmedRow))?.contentRevision
      : landedOf(engine, shown.pendingCreate)?.revision;
  if (shown?.pendingCreate !== undefined && (!revision || row?.contentRevision !== revision)) {
    return null;
  }
  // A waiting edit shows the typing time. Only the server stamp can guard the delete.
  const updatedAt =
    waiting && revision
      ? stored.updatedAt
      : shown?.pendingCreate === undefined
        ? shown?.updatedAt
        : row?.updatedAt;
  const version = {
    ...(revision ? { ifContentRevision: revision } : {}),
    ...(updatedAt ? { ifUpdatedAt: updatedAt } : {}),
  };
  return { version, revision, confirmedRow };
}

/**
 * The engine's own subscribe, one function per engine, so the kept-as-new list's store keeps its
 * subscription across renders without a memoized closure in this frame (the render-scope census).
 */
const KEPT_SUBSCRIBERS = new WeakMap<OhmailEngine, (cb: () => void) => () => void>();
function keptSubscriber(engine: OhmailEngine): (cb: () => void) => () => void {
  let subscribe = KEPT_SUBSCRIBERS.get(engine);
  if (subscribe === undefined) {
    subscribe = (cb) => engine.subscribe(cb);
    KEPT_SUBSCRIBERS.set(engine, subscribe);
  }
  return subscribe;
}

/** A send that ended without delivery while no surface showed its lane — see `sayUnshownEnding`. */
interface UnshownEnding {
  lane: string;
  ended: SendState;
  left: RefusedRow | undefined;
}

/**
 * NOT SENT, AND KEPT IN DRAFTS — the only endings the count notice may fold together, because that
 * is what its sentence says: a refusal (`failed`) that named the row it left.
 */
function keptNotSent(e: UnshownEnding): boolean {
  return e.ended.phase === "failed" && e.left !== undefined;
}

/**
 * A LANE'S WORDS ONCE THE ROW IT LAST WROTE WENT (deleted or sent elsewhere): the row's own (`spent`),
 * a save of them that waited unseen (`pending`), or words no row held (`own`). One rule for the reopen
 * and the promotion.
 */
function laneWordsAfterRow(
  row: { holds?: string; pending?: string },
  words: RichValue,
  versions?: DraftVersions,
): "spent" | "pending" | "own" {
  const alternate = alternateOf(versions);
  if (
    (!alternate && isRichEmpty(words) && !hasEditedQuotedHistory(words.html)) ||
    replyContentMatches(row.holds, words, alternate)
  )
    return "spent";
  return replyContentMatches(row.pending, words, alternate, true) ? "pending" : "own";
}

/** A send from the row its lane's refused send left (`replyRows`), or the send as built. */
/** How long a delivered message says "Sent" in the thread before the conversation's own copy takes its place. */
export const SENT_CARD_MS = 2_400;

export function outgoingFiles(engine: OhmailEngine, m: MailSendMutation) {
  const forwarded = m.forwardOf
    ? forwardPartsOf(engine, m.forwardOf)
        .parts.filter((part) => !m.forwardParts || m.forwardParts.includes(part.id))
        .map(({ filename, mimeType, sizeBytes, inline, blob }) => ({
          filename,
          mimeType,
          sizeBytes,
          inline,
          blob,
        }))
    : undefined;
  if (!m.draftFiles?.length || !m.draftId) return { attachments: m.attachments, forwarded };
  const draft = engine.read().get<EngineDraft>("draft", m.draftId);
  const files = m.draftFiles.flatMap(
    (ref) =>
      draft?.files?.filter((file) => file.id === ref.id && file.contentSha256 === ref.contentSha256) ?? [],
  );
  const named = draft && filesOfRow({ ...draft, files });
  return { attachments: [...(m.attachments ?? []), ...(named ?? [])], forwarded };
}

/**
 * A send as it was pressed, with the sealed body and its envelope.
 */
export interface OutgoingPress extends Partial<ReturnType<typeof outgoingFiles>> {
  /** `Date.now()` at the press. */
  readonly at: number;
  readonly body: string;
  readonly html: string | null;
  readonly history?: string;
  readonly subject: string | null;
  readonly to: readonly EmailAddress[];
  readonly cc: readonly EmailAddress[];
  readonly mailboxId: string | null;
  /** `Date.now()` at the confirmation; absent until it is delivered. */
  readonly sentAt?: number;
}

/** {@link OutgoingPress} with what its send says now. */
export interface OutgoingSend extends OutgoingPress {
  readonly lane: string;
  readonly send: SendState;
}

/** Preview the automatic quote only when its full text and permitted audience are known. */
function outgoingHistory(
  engine: OhmailEngine,
  mutation: MailSendMutation,
  parent: EngineMessage,
  to: readonly EmailAddress[],
): string | undefined {
  if (parent.sensitivity?.no_forward || hasEditedQuotedHistory(mutation.html)) return undefined;
  if (!mutation.forwardOf) {
    const visible = new Set(
      // The server quotes to whom the letter asks to answer as well, and to each of its authors.
      [parent.from, ...parent.to, ...parent.cc, ...(parent.replyTo ?? []), ...(parent.authors ?? [])].map(
        (person) => person.address.toLowerCase(),
      ),
    );
    if (
      ![...to, ...(mutation.cc ?? []), ...(mutation.bcc ?? [])].every((person) =>
        visible.has(person.address.toLowerCase()),
      )
    )
      return undefined;
  }
  const body = readLetterBody(engine, parent);
  return body.state === "full" ? body.text.trim() || undefined : undefined;
}

/** A mail server's clock may run a little behind the device's. */
const COPY_SKEW_MS = 5_000;

/**
 * THE CONVERSATION'S OWN COPY OF A MESSAGE STILL DRAWN AS ON ITS WAY: the account's own mail in it, dated from the
 * press on. While the message on its way stands in the thread (it says "Sent" for a moment after it went), its copy
 * is not drawn beside it: one message, never two.
 */
export function copiesOfPressed(messages: readonly EngineMessage[], pressedAt: number): string[] {
  return messages
    .filter((m) => isOwnOutbound(m) && m.date != null && Date.parse(m.date) >= pressedAt - COPY_SKEW_MS)
    .map((m) => m.id);
}

function withLaneRow(row: string | null, base: string | null, m: MailSendMutation): MailSendMutation {
  return row === null ? m : { ...m, draftId: row, ...(base !== null ? { ifContentRevision: base } : {}) };
}

export interface ShellComposeInput {
  engine: OhmailEngine;
  /** The mirror as it is — `engine.read()` from the render, never re-read here. */
  reader: EntityReader;
  /** The whole catalogue's reader, as the host's text package answers it. */
  t: Translator;
  /** What that text reader answers beside the catalogue's sentences: a time to come, a size, the reader's clock. */
  words: ComposerWords;
  /** The undo door's toast: an offer marked `undo` is the one `z` takes back (`press/undo-door.ts`). */
  toast: UndoToastFn;
  attachmentLimit?: { surface: SendSurface; size: (bytes: number) => string };
  /** The host's draft wire, or `none`: then no drafted reply is offered here and nothing is asked. */
  draftReplyWire: DraftReplyWire | "none";
  /** Only `view`, and only so the autosave knows whether the compose form is on screen. */
  route: { readonly view: string };
  /** Where the host is now. A send may settle after the address changes and before Write unmounts. */
  isComposeVisible?: () => boolean;
  /**
   * The host's way to one of the composer's places: the compose form, Drafts, the Ohbox. `open: null`: a send has
   * left the compose form, and its list is arrived at with no letter open.
   */
  go: (to: ComposerPlace, how?: { readonly open?: null; readonly replace?: true }) => void;
  /** Whether the frame has a Drafts list. Without it, each failed send needs its own way back. */
  draftsAvailable?: boolean;
  /**
   * A reply, a forward or a drafted reply stands under this letter now. The host shows the letter where its reply
   * would otherwise stand unseen (a layout of one column, where the reading column is the open letter), and does
   * nothing where the reply is on screen already. Which it is, is the host's own layout to say.
   */
  showLetter: (letter: string) => void;
  /** The host's way to a letter where it is presented, with its reply open: a reply draft opens in its conversation. */
  openWithReply: (letter: EngineMessage) => void;
  /** The three signature members, gated together by `signaturesKnown` — see `consent-state.ts`. */
  consent: Pick<ConsentState, "signatures" | "signaturesHtml" | "signaturesKnown">;
  /** `GET /mailboxes` as the roster reported it, or `null` for "we cannot see" — the From list. */
  facts: MailboxFacts[] | null;
  /** The mirror's own mailbox rows, the From list's fallback where there are no facts. */
  mailboxes: MailboxEntity[];
  drafts: EngineDraft[];
  ownAddresses: string[];
  fallbackMailboxId: string | null;
  /**
   * THE INLINE REPLY'S ID: the state of whoever mounts the composer, not this module's. A change of place closes
   * the editor with whatever else stands over the place left, so the mount owns it; this module opens, retargets
   * and closes through the setter.
   */
  replyTo: string | null;
  setReplyTo: Dispatch<SetStateAction<string | null>>;
  /** The Reply Run's cursor — a settled send advances it. */
  fr: { step: number; items: TriagePileEntry[] } | null;
  setFr: Dispatch<SetStateAction<{ step: number; items: TriagePileEntry[] } | null>>;
  setFrDone: Dispatch<SetStateAction<Set<string>>>;
  setFrValues: Dispatch<SetStateAction<Record<string, RichValue>>>;
  /** The mirror as the views see it — Send + Done reads the source's section from it at the press. */
  presented: EntityReader;
  /** Silently dispatch one filing step, keeping its receipt if the outbox will retry it. */
  mutateAndReport: (m: EngineMutation, sentence: null) => Promise<FilingStep>;
  /** The one sentence a Send + Done press earns, with the way back. */
  toastWithUndo: ShellDispatch["toastWithUndo"];
  /** The host's mailto: click, or nothing. Required fields: an absent one selects no branch. */
  mailtoDraft: ComposePrefill | null | undefined;
  onMailtoDraftSeeded: (() => void) | undefined;
  /**
   * May a send from this mailbox leave its editor at once (`send-handoff.ts`), read at the press?
   * Absent: never, and every send waits in its editor as before.
   */
  mayHandOffFor?: (mailboxId: string | null) => boolean;
  /**
   * UNDO SEND: how long a Send pressed here waits before it goes (`UNDO_SEND_MS`), with Undo to take it
   * back. Absent: none, and a send goes at once. A send with a time (Send later) never waits.
   */
  undoSendMs?: number;
  /**
   * The sender name on screen for a mailbox, null for none (`SenderNames.shown`), read at the press: the send states it,
   * and the server delivers under no other. Undefined, or absent: the mailbox cannot be seen, and nothing is stated.
   */
  senderNameShown?: (mailboxId: string) => string | null | undefined;
  /** Read the mailboxes again: a send refused over its sender name shows the one that stands before the next press. */
  rereadMailboxes?: () => void;
  /** Whose compose, reply and send keys these are: the shell's storage scope, read once as it mounts. */
  scope: StorageScope;
}

type ReplyPress = string | SendAndDonePlan;

interface ReplyAdoption {
  scratch: RichValue | null;
  all: boolean;
  fromReader?: boolean;
}

export interface ReaderDraftOpen {
  original: EngineMessage;
  opened: () => void;
}

export type ShellCompose = ReturnType<typeof useShellCompose>;

/** What a saved row opens with, as the lane's autosave compares it. `forwardOf` names a forward's original. */
function adoptedFields(d: EngineDraft, words: { text: string; html: string }, forwardOf: string | null) {
  return {
    mailboxId: d.mailboxId,
    subject: d.subject,
    body: words.text,
    html: words.html,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    attachmentNames: d.attachmentNames,
    ...(forwardOf !== null
      ? { forwardOf, forwardParts: d.forwardParts ?? null }
      : { replyAlternate: d.replyAlternate }),
  };
}

/** The press as it leaves, with the sender name its screen showed for the mailbox it goes from. */
function shownUnder<M extends MailSendMutation>(
  m: M,
  mailboxId: string | null,
  shown: ShellComposeInput["senderNameShown"],
): M {
  const senderName = mailboxId === null ? undefined : shown?.(mailboxId);
  return senderName === undefined ? m : { ...m, senderName };
}

export function useShellCompose({
  engine,
  reader,
  t,
  words,
  toast,
  attachmentLimit,
  draftReplyWire,
  route,
  isComposeVisible,
  go,
  draftsAvailable = true,
  showLetter,
  openWithReply,
  consent,
  facts,
  mailboxes,
  drafts,
  ownAddresses,
  fallbackMailboxId,
  replyTo,
  setReplyTo,
  fr,
  setFr,
  setFrDone,
  setFrValues,
  mailtoDraft,
  onMailtoDraftSeeded,
  presented,
  mutateAndReport: dispatchFiling,
  toastWithUndo,
  mayHandOffFor,
  undoSendMs,
  senderNameShown,
  rereadMailboxes,
  scope,
}: ShellComposeInput) {
  prepareDraftRecovery(scope);
  const updates = useMemo(() => new DraftUpdates(engine, scope), [engine, scope]);
  const draftLookups = useMemo(
    () => ({
      createdDraftId: (create: string) => engine.createdDraftOf?.(create)?.id,
      discardInReview: (row: EngineDraft) => updates.inReview(row),
      savingDraft: (row: EngineDraft) => updates.painted.get(row),
      savedDraft: (id: string, ticket: string) => updates.afterSave(id, ticket),
    }),
    [engine, updates],
  );
  // Draft replies can outlive this frame. A replaced engine gets a new owner even in the same account.
  const draftFrame = useRef<{
    readonly engine: OhmailEngine;
    readonly scope: StorageScope;
    readonly undoFiles: Map<string, ComposeAttachment[]>;
    readonly lifetime: AbortController;
  } | null>(null);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    draftFrame.current = { engine, scope, undoFiles: new Map(), lifetime };
    return () => {
      lifetime.abort();
      draftFrame.current = null;
    };
  }, [engine, scope]);
  const offerFilingUndo = useStableCallback(
    (
      sentence: string,
      pending: NonNullable<ReturnType<typeof rememberFilingUndo>>,
      fallback: () => EngineMutation[],
    ) => {
      const frame = draftFrame.current;
      if (!frame) return;
      const { receipt, stored } = pending;
      toastWithUndo(
        sentence,
        () => {
          if (draftFrame.current !== frame || Date.now() >= receipt.until) return [];
          return stored ? takeFilingUndo(frame.scope, receipt) : fallback();
        },
        undefined,
        undefined,
        { engine: frame.engine, signal: frame.lifetime.signal, deadline: receipt.until },
      );
    },
  );
  const restoreFilingUndo = useStableCallback(() => {
    const receipt = readFilingUndo(scope);
    if (receipt) offerFilingUndo(t("reply.toastSentAndDone"), { receipt, stored: true }, () => []);
  });
  useEffect(restoreFilingUndo, [engine, scope, restoreFilingUndo]);
  useEffect(() => {
    const frame = draftFrame.current;
    recoverUndoCopies(engine, scope, () => draftFrame.current === frame);
  }, [engine, scope]);
  useEffect(() => bindLandedUndoCopies(engine, scope), [drafts, engine, scope]);
  /** The route as it is now, for an ending that arrives after the person moved on. */
  const routeViewRef = useRef(route.view);
  routeViewRef.current = route.view;
  const composeVisible = useStableCallback(
    (): boolean => isComposeVisible?.() ?? routeViewRef.current === "compose",
  );
  /**
   * Whether the open editor answers EVERYONE on the message (reply all). Set by every open —
   * `openReply(id, all)` — and read only while `replyTo` is non-null, so a stale `true` after
   * a close can never address anybody. A switch on the open reply requests a new audience.
   */
  const [replyAll, setReplyAll] = useState(false);
  /**
   * WHAT THE OPEN EDITOR IS — a reply, or the inline forward. Set by every open (`openReply`,
   * `openForward`), read only while `replyTo` is non-null (the `replyAll` discipline), and it
   * decides the editor's face (the reply editor's mode), the scratch-buffer key (`replyDraftKey` —
   * a half-written reply and a forward note on the SAME message are different texts), and
   * which mutation `sendReply` builds.
   */
  const [replyMode, setReplyMode] = useState<"reply" | "forward">("reply");
  const [replyFocusOnOpen, setReplyFocusOnOpen] = useState(true);
  /**
   * THE FORWARD'S ASK, per open: which message it is, why it was flagged (`forwardPress`), and
   * whether the person confirmed. `null` for a forward that needs no ask. The send carries
   * `forwardConfirmed` only for the message this names, confirmed; the dock shows the ask until then.
   */
  const [forwardGate, setForwardGate] = useState<{
    id: string;
    ask: ForwardAsk;
    confirmed: boolean;
    seed: EngineMessage | null;
  } | null>(null);
  // A reader can supply the original of a saved draft from outside the local mirror.
  const draftOriginal = useRef<EngineMessage | null>(null);
  const askedOf = useAskedPeople(engine, replyMode === "reply" ? replyTo : null);
  const inlineOriginal = useStableCallback((id: string): EngineMessage | null => {
    const original = draftOriginal.current;
    const held =
      reader.get<EngineMessage>("message", id) ??
      (original?.id === id && !engine.messageIsGone(id) ? original : null);
    return held && askedOf(held);
  });
  const [replyBody, setReplyBody] = useState<RichValue>(EMPTY_RICH);
  /**
   * Open recipient fields retain their exact text. A folded reply keeps its addresses once
   * it has words, even if mailbox facts or the parent change after typing.
   */
  const [foldedPeople, setFoldedPeople] = useState<Pick<LaneEnvelope, "to" | "cc"> | null>(null);
  const [audienceLane, setAudienceLane] = useState<string | null>(null);
  const [replyEnvelope, setReplyEnvelope] = useState<ReplyEnvelopeEdit | null>(null);
  /** What a reply row held beside its text — the audience and the sender — for the open to restore. */
  const adoptedEdits = useRef<{
    lane: string;
    envelope: ReplyEnvelopeEdit | null;
    people?: Pick<LaneEnvelope, "to" | "cc">;
    fromId: string | null;
    attachments?: ComposeAttachment[];
  } | null>(null);
  /**
   * THE PRESS A HAND-OFF CLOSED ITS EDITOR ON, per lane, until it is delivered, withdrawn or pressed
   * again; `row` is the row its refusal left. Closing the dock reset its audience, files and From, so
   * every door back to the lane gets them from here ({@link pressBackOf}): the foot line's Open, the
   * toast's, Reply pressed again in the reader, the lane's own row opened from Drafts. Before, only
   * the foot line's Open did, and a refusal reopened any other way was sent a second time to the
   * computed sender, from the default address, without its files. The compose lane keeps its press
   * for its files, which no row stores.
   */
  const handedPress = useRef(new Map<string, { m: MailSendMutation; row: string | null }>());
  /**
   * THE MESSAGE ON ITS WAY, per lane, as it was pressed: what the thread draws as a message of its own from the
   * press on (`OutgoingSend`), while its send waits, goes, and for a moment after it went. A send that was not
   * delivered keeps it until the person edits or sends again. Drawn only while the lane's send says something
   * ({@link outgoingOf}); a lane that fell idle any other way drops it there.
   */
  const [outgoing, setOutgoing] = useState<Readonly<Record<string, OutgoingPress>>>({});
  const sentCards = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const dropOutgoing = useStableCallback((lane: string) => {
    const timer = sentCards.current.get(lane);
    if (timer !== undefined) clearTimeout(timer);
    sentCards.current.delete(lane);
    setOutgoing((was) => {
      if (!(lane in was)) return was;
      const { [lane]: _gone, ...rest } = was;
      return rest;
    });
  });
  const noteOutgoing = useStableCallback(
    (lane: string, m: MailSendMutation, parent: EngineMessage | null) => {
      if (undoSendMs === undefined || m.sendAt) return;
      const timer = sentCards.current.get(lane);
      if (timer !== undefined) clearTimeout(timer);
      sentCards.current.delete(lane);
      const to = m.to ?? (parent && m.inReplyTo !== null ? [parent.from] : []);
      const original =
        parent ?? (m.forwardOf ? engine.read().get<EngineMessage>("message", m.forwardOf) : null);
      const history = original ? outgoingHistory(engine, m, original, to) : undefined;
      const press: OutgoingPress = {
        ...outgoingFiles(engine, m),
        at: Date.now(),
        body: m.body,
        html: m.html || (history ? escapeAsParagraphs(m.body) : null),
        history,
        subject: m.subject ?? (parent ? replySubject(parent.subject) : null),
        to,
        cc: m.cc ?? [],
        mailboxId: m.mailboxId ?? parent?.mailboxId ?? null,
      };
      setOutgoing((was) => ({ ...was, [lane]: press }));
    },
  );
  /**
   * A DOOR OPENS THE LANE'S EDITOR (Reply, Forward, a Drafts row, a report's Open): a message of the thread whose
   * send has ended gives the editor its place. One that went still said so there, and the next reply takes its
   * place at once; one that was not sent, or is not confirmed, is the words in their editor again, with what
   * happened over them. A send still on its way, or waiting, keeps its message.
   */
  const leaveThread = useStableCallback((lane: string) => {
    const press = outgoing[lane];
    if (press === undefined) return;
    const phase = mailSend.stateOf(lane).phase;
    if (press.sentAt !== undefined || phase === "failed" || phase === "unverified") dropOutgoing(lane);
  });
  /** Delivered: the message says so for a moment, then the conversation's own copy stands in its place. */
  const outgoingSent = useStableCallback((lane: string) => {
    if (!(lane in outgoing)) return;
    setOutgoing((was) => (lane in was ? { ...was, [lane]: { ...was[lane]!, sentAt: Date.now() } } : was));
    const old = sentCards.current.get(lane);
    if (old !== undefined) clearTimeout(old);
    sentCards.current.set(
      lane,
      setTimeout(() => dropOutgoing(lane), SENT_CARD_MS),
    );
  });
  useEffect(() => {
    const timers = sentCards.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);
  /**
   * THE ONE RESTORE: what a dock opening on `id` in `mode` gets back from its lane's handed-off press,
   * or `null`. Body, subject and signature are the lane's scratch, so the signature is never doubled;
   * a reply whose press named nobody stood on the computed audience, and does again.
   */
  const pressBackOf = useStableCallback(
    (
      id: string,
      mode: "reply" | "forward",
    ): {
      envelope: ReplyEnvelopeEdit | null;
      attachments: ComposeAttachment[];
      fromId: string | null;
    } | null => {
      const back = handedPress.current.get(mode === "forward" ? inlineForwardKey(id) : id);
      if (back === undefined) return null;
      const m = back.m;
      const parent = inlineOriginal(id);
      const named = mode === "forward" || m.to !== undefined || m.cc !== undefined || m.bcc !== undefined;
      return {
        envelope: named
          ? {
              to: formatRecipientChips(m.to ?? (mode === "forward" || parent === null ? [] : [parent.from])),
              cc: formatRecipientChips(m.cc ?? []),
              bcc: formatRecipientChips(m.bcc ?? []),
            }
          : null,
        attachments: m.attachments ?? [],
        fromId: m.mailboxId !== undefined && m.mailboxId !== parent?.mailboxId ? m.mailboxId : null,
      };
    },
  );
  // Reset before committing a form or its metadata. An effect would first save the
  // previous editor's recipients (or a fresh proposal) alongside the restored words.
  const audienceKey = replyTo === null ? null : replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
  if (audienceLane !== audienceKey) {
    setAudienceLane(audienceKey);
    setFoldedPeople(null);
    const forward = replyMode === "forward";
    const adopted = adoptedEdits.current;
    const back = replyTo === null ? null : pressBackOf(replyTo, replyMode);
    let edit: ReplyEnvelopeEdit | null = replyMode === "forward" ? { to: "", cc: "", bcc: "" } : null;
    if (back?.envelope) edit = back.envelope;
    else if (adopted && adopted.lane === audienceKey) {
      edit = adopted.envelope;
      if (!edit && adopted.people) setFoldedPeople(adopted.people);
    } else if (audienceKey !== null) {
      const { envelope, envelopeText } = readReplyMeta(audienceKey, scope);
      if (envelope && (forward || holdsReplyWords(replyBody))) {
        edit = forward
          ? (envelopeText ?? draftRecipientLines(envelope))
          : localReplyEdit(envelope, envelopeText);
        if (!edit) setFoldedPeople({ to: envelope.to, cc: envelope.cc });
      }
    }
    setReplyEnvelope(edit);
  }
  /**
   * The From choice and picked files belong to the open reply. Switching between Reply and
   * Reply all keeps them. Picked bytes live beside `replyBody` and ride the `mail_send` mutation.
   * The reply metadata keeps filenames so a reload can report which files need reattaching.
   */
  const [replyFromId, setReplyFromId] = useState<string | null>(null);
  const [replyAttachments, drawReplyAttachments] = useState<ComposeAttachment[]>([]);
  /** The reply's files as last set, ahead of the screen: every change of them starts here. */
  const replyFilesNow = useRef<ComposeAttachment[]>(replyAttachments);
  const setReplyAttachments = useStableCallback((next: ComposeAttachment[]) => {
    replyFilesNow.current = next;
    drawReplyAttachments(next);
  });
  const replyAttachmentsNow = useStableCallback(() => replyFilesNow.current);
  /** The reply {@link replyAttachments} belong to. */
  const [replyFilesOf, setReplyFilesOf] = useState<string | null>(null);
  const [replyFilesInMemory, setReplyFilesInMemory] = useState<{
    lane: string;
    names: readonly string[];
  } | null>(null);
  const replyFileLane =
    replyTo === null ? null : replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
  const missingReplyFiles =
    replyFileLane === null
      ? NO_FILE_NAMES
      : unmatchedFileNames(
          replyFilesInMemory?.lane === replyFileLane
            ? replyFilesInMemory.names
            : (readReplyMeta(replyFileLane, scope).recovery?.missingAttachmentNames ?? []),
          replyAttachments,
        );
  /** The names still missing as of the last change, ahead of the screen like {@link replyFilesNow}. */
  const missingReplyNow = useRef(missingReplyFiles);
  missingReplyNow.current = missingReplyFiles;
  const keepReplyFileNames = useStableCallback((lane: string, names: readonly string[]) => {
    const meta = readReplyMeta(lane, scope);
    const versions = meta.recovery?.draftVersions;
    const recovery =
      names.length || versions
        ? {
            ...(versions ? { draftVersions: versions } : {}),
            ...(names.length
              ? { missingAttachmentNames: [...names], holdMissingAttachments: true as const }
              : {}),
          }
        : undefined;
    if (writeReplyMeta(lane, { ...meta, recovery }, scope)) setReplyFilesInMemory(null);
    else setReplyFilesInMemory({ lane, names });
  });
  const clearLegacyReplyVersions = useStableCallback((lane: string) => {
    const meta = readReplyMeta(lane, scope);
    if (meta.recovery?.draftVersions === undefined) return;
    const { draftVersions: _versions, ...recovery } = meta.recovery;
    writeReplyMeta(
      lane,
      { ...meta, recovery: recovery.missingAttachmentNames?.length ? recovery : undefined },
      scope,
    );
  });
  /** The files this device keeps for a draft follow what the person made of them. */
  const keepChangedFiles = (draftId: string | null, files: readonly ComposeAttachment[] = []): void => {
    if (draftId === null || engine.recoveredDraftFiles?.(draftId) === undefined) return;
    // A file whose bytes this window has not is no copy to keep: the server has it.
    const kept = files.filter((file) => serverFileOf(file)?.here !== false);
    void engine.updateRecoveredDraftFiles(draftId, kept).catch(() => {
      /* storage reports refusal */
    });
  };
  const onReplyAttachments = useStableCallback((next: ComposeAttachment[]) => {
    const before = replyFilesNow.current;
    if (replyFileLane !== null) {
      const picked = next.filter((file) => !before.includes(file));
      const missing = unmatchedFileNames(missingReplyNow.current, picked);
      missingReplyNow.current = missing;
      keepReplyFileNames(replyFileLane, [...missing, ...next.map((file) => file.filename)]);
    }
    if (replyFileLane !== null) keepChangedFiles(laneRowOf(replyFileLane), next);
    setReplyAttachments(next);
    replyFiles.changed(before, next);
  });
  const removeMissingReplyFiles = useStableCallback(() => {
    if (replyFileLane === null) return;
    keepReplyFileNames(
      replyFileLane,
      replyFilesNow.current.map((file) => file.filename),
    );
    setReplyAttachments([...replyFilesNow.current]);
  });
  /**
   * THE REPLY'S SIGNATURE BLOCK STATE and ITS SUBJECT AS EDITED — both per-message, both
   * stored nowhere (the reply scratch serialises only the body). The signature follows the
   * resolved sender until the reader strikes or edits the block (`signature.ts`); the subject
   * is `null` while the derived `Re:` one stands, which keeps the untouched reply's wire
   * byte-identical. They live HERE for the mounted-twice reason and RESET with the pick and
   * the files below: a strike and a retitle belong to the message they were made on.
   */
  // Edit can replace an open reply to the same message.
  const [replyOpening, reopenReply] = useReducer((turn: number) => turn + 1, 0);
  const [replySig, setReplySig] = useState<SignatureState>(SIG_FOLLOWING);
  const [replySubjectEdit, setReplySubjectEdit] = useState<string | null>(null);
  /** The inline forward's kept files once one was removed — the lane meta's, else the lane row's. */
  const [replyForwardParts, setReplyForwardParts] = useState<string[] | null>(null);
  const [replyForwardSaid, setReplyForwardSaid] = useState(false);
  /**
   * RETARGETING HYDRATES RATHER THAN BLIND-RESETS: closing a half-written
   * reply nulls `replyTo`, and a reset that forgot the per-message meta made Escape drop the
   * retitled subject and resurrect a struck signature while the body survived. The meta lives
   * beside the body scratch under the same lane key (`replyMetaKey`), written by the two
   * setters below and cleared by `settle` — so close-and-reopen restores all three halves of
   * the editor or none, and a settled send spends them together.
   */
  useEffect(() => {
    const lane = replyTo === null ? null : replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
    const adopted = adoptedEdits.current;
    if (lane !== null && adopted?.lane === lane) adoptedEdits.current = null;
    const back = replyTo === null ? null : pressBackOf(replyTo, replyMode);
    if (lane === null) setReplyFilesInMemory(null);
    const notes = lane === null ? null : readReplyMeta(lane, scope);
    // A subject of the person's own is saved without a word below it: the sender chosen for it counts too.
    const written = replyMode === "forward" || holdsReplyWords(replyBody) || notes?.subject !== undefined;
    setReplyFromId(
      back !== null
        ? back.fromId
        : lane !== null && adopted?.lane === lane
          ? adopted.fromId
          : written
            ? (notes?.envelope?.picked ?? null)
            : null,
    );
    setReplyFilesOf(lane);
    setReplyAttachments(
      back?.attachments ?? (adopted?.lane === lane ? adopted.attachments : undefined) ?? [],
    );
    setReplySig(notes?.sig ?? SIG_FOLLOWING);
    // The subject edit is the REPLY's; a forward carries its own `Fwd:` subject.
    setReplySubjectEdit(replyMode === "reply" ? (notes?.subject ?? null) : null);
    setReplyForwardParts(replyMode === "forward" ? (notes?.forwardParts ?? null) : null);
    setReplyForwardSaid(false);
  }, [replyTo, replyMode, replyOpening]);
  /**
   * A DISCARDED REPLY OR FORWARD PUT BACK BY UNDO: its parts are written once its lane has opened and
   * hydrated above, which would otherwise reset the audience, the picked files and the forward's kept files.
   */
  const undoneReply = useRef<{ lane: string; apply: () => void } | null>(null);
  useEffect(() => {
    const undone = undoneReply.current;
    const lane = replyTo === null ? null : replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
    if (undone === null || lane === null) return;
    // Another lane opened first: that Undo's letter is not the one on screen, and nothing is written into it.
    undoneReply.current = null;
    if (lane === undone.lane) undone.apply();
  }, [replyTo, replyMode]);
  /** The two persisting setters — state and scratch move together, or a reopen lies. */
  const onReplySig = useStableCallback((next: SignatureState) => {
    setReplySig(next);
    if (replyTo === null) return;
    const lane = replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
    writeReplyMeta(
      lane,
      {
        ...readReplyMeta(lane, scope),
        ...(next.kind === "following" ? { sig: undefined } : { sig: next }),
      },
      scope,
    );
  });
  const onReplySubject = useStableCallback((subject: string) => {
    setReplySubjectEdit(subject);
    if (replyTo === null) return;
    const lane = replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
    writeReplyMeta(lane, { ...readReplyMeta(lane, scope), subject }, scope);
  });
  /**
   * The compose form lives up here rather than in `ComposeView`: the view
   * is mounted only while `#/compose` is the route, so state inside it is
   * erased by navigating away and back — a message written twice. Same
   * reason the reply body is held here, and it lets one `onSendSettled`
   * clear whichever surface delivered. The `localStorage` mirror on top is
   * for a reload, read after mount (`persisted-ui.ts`: an initializer read
   * makes server and client render different markup, and React keeps the
   * server's — the saved draft would be read and silently discarded).
   */
  const [compose, setCompose] = useState<ComposeFields>(EMPTY_COMPOSE);
  /**
   * THE FORM, READ BY A CALLBACK THAT OUTLIVES THE RENDER IT WAS MADE IN.
   *
   * `openDraft` has to know whether there is unsaved text on screen before it opens a held row
   * over it, and putting `compose` in that callback's dependency array would rebuild it on every
   * keystroke — a memoized callback pins its whole render scope, and this file is where a
   * megabyte-per-hour retention chain was measured. The ref is the shape that rule prescribes.
   */
  const composeRef = useRef<ComposeFields>(EMPTY_COMPOSE);
  composeRef.current = compose;
  /**
   * THE RELOAD'S WAIT, KEPT WHERE THE FORM'S OWN CALLBACKS CAN REACH IT: the draft this tab was writing before
   * the page opened (`returningRow`), and whether the person has already changed the new letter (`composeTouched`).
   * Every person change in the write form passes through `onComposeFields` — a typed word, a recipient, the
   * subject, the signature's words or their removal, the sender, a file — and there the row is set to null, so
   * the old draft does not open over the change. What the app fills in by itself (the default sender, the
   * mailbox's signature, a mailbox that loads late) sets the form past these refs and cannot end the wait.
   */
  const returningRow = useRef<string | null>(null);
  const composeTouched = useRef(false);
  /* The letter's file pick, accepted before its bytes are read — a person's change like any other: it ends the
     reload's wait with the same two lines as onComposeFields, and the old draft stays in Drafts. */
  const onComposeFilesAccepted = useStableCallback(() => {
    composeTouched.current = true;
    returningRow.current = null;
  });
  const composeConflicts = useRef(new Set<string>());
  const composeBaseline = useRef<{ id: string; revision: string; sig: string } | null>(null);
  const rebaselineCompose = useRef<
    ((id: string, fields: ComposeFields, revision?: string | null) => void) | null
  >(null);
  /**
   * WHY THE COMPOSER IS STILL HERE after a press that asked it to close — `closeCompose`'s
   * sentence, standing in the composer's own note row rather than passing as a toast, because
   * the composer staying open is otherwise indistinguishable from a key that never registered.
   * Cleared by the next edit and by every exit that succeeds.
   */
  const [composeCloseRefusal, setComposeCloseRefusal] = useState<string | null>(null);
  /**
   * THE COMPOSER OPENED ON A MESSAGE LEFT UNFINISHED — `#/compose` resumes it, and says so. Decided
   * as the view opens: a door that put a message there on purpose (a draft opened, Write, a mail
   * link) marks `composeSeeded` first. Declared ABOVE the restore below, which sets it on a reload.
   */
  const [composeResumed, setComposeResumed] = useState(false);
  const composeSeeded = useRef(false);
  const markComposeReturn = useStableCallback(() => {
    composeSeeded.current = true;
  });
  const onComposeView = route.view === "compose";
  /**
   * THE PERSON LEFT THE COMPOSER SINCE ITS LAST PRESS. One opened after that is the next letter's, by Write, its
   * key or the address alike: the delivery empties it there and takes nobody away from it.
   */
  const composeLeft = useRef(false);
  useEffect(() => {
    if (!onComposeView) {
      composeLeft.current = true;
      setComposeResumed(false);
      return;
    }
    setComposeResumed(!composeSeeded.current && worthSaving(composeRef.current));
    composeSeeded.current = false;
  }, [onComposeView]);
  /** `autosave.restored`, late-bound like {@link settleComposeRef} below. */
  const restoredRef = useRef<() => void>(() => {});
  /** The restore below has been applied and committed: a door may read the form now. */
  const [composerReady, setComposerReady] = useState(false);
  const openedLocal = useRef<ComposeFields | null>(null);
  const [localLetters, setLocalLetters] = useState<ClosedLetter[]>([]);

  const pressedCopy = useCallback(
    (session: string | null, fields: ComposeFields) => pressedWordsOwed(engine, session, fields, scope),
    [engine, scope],
  );

  const attempted = useRef(new Set<string>());
  const [bodyChecks, setBodyChecks] = useState(0);
  const checkedBody = useRef<ReadSavedDraftBody | null>(null);
  // A pagehide can be a reload in another live tab. Only the opening scan claims new
  // handoffs. Later mirror notifications may retire these copies, never claim another.
  const refreshLetters = useStableCallback((discover = false) => {
    if (!discover && localLetters.every((letter) => letter.available())) return;
    const letters = closedLetters(scope);
    setLocalLetters((previous) =>
      discover ? letters : letters.filter((letter) => previous.some((old) => old.id === letter.id)),
    );
  });
  const readyWaiters = useRef<Array<() => void> | null>([]);
  const checkSavedComposeBodies = (isCurrent: () => boolean, onChecked: () => void): ReadSavedDraftBody => {
    const checkedBodies = new Map<
      string,
      { drain: number; pending: boolean; body?: ReturnType<ReadSavedDraftBody> }
    >();
    const readSavedDraftBody: ReadSavedDraftBody = (row, revision) => {
      const key = JSON.stringify([row, revision]);
      const previous = checkedBodies.get(key);
      const drain = engine.drainsCompleted();
      if (previous && (previous.body || previous.pending || previous.drain === drain)) return previous.body;
      const check: NonNullable<typeof previous> = { drain, pending: true };
      checkedBodies.set(key, check);
      void engine.readDraftBody(row).then((result) => {
        if (!isCurrent()) return;
        check.pending = false;
        if (result && typeof result !== "string" && result.contentRevision === revision) check.body = result;
        // The completed drain may have arrived while the failed request was still in flight.
        if (check.body || engine.drainsCompleted() !== drain) onChecked();
      });
      return undefined;
    };
    return readSavedDraftBody;
  };
  const fillComposeFromStorage = (saved: ComposeFields): void => {
    if (!worthSaving(saved) && !saved.attachments?.length) return;
    // The account may not hold it (a tab closed inside the pause, or died): written at this open.
    restoredRef.current();
    const rowId = saved.aiDraft === undefined ? readComposeRow(scope) : null;
    const row = rowId === null ? undefined : engine.read().get<EngineDraft>("draft", rowId);
    const generated =
      saved.aiDraft ??
      (typeof row?.rationale === "string" && row.body === saved.body && row.html === saved.html);
    // A browser-only buffer can predate both the provenance flag and the first autosave.
    const browserOnly = saved.aiDraft === undefined && rowId === null;
    const html = generated || browserOnly ? repairLegacyDraftHtml(saved.html, saved.body) : saved.html;
    setCompose(generated || html !== saved.html ? { ...saved, aiDraft: true, html } : saved);
    setComposeResumed(true);
  };
  useEffect(() => {
    const frame = draftFrame.current;
    let live = true;
    const readSavedDraftBody = checkSavedComposeBodies(
      () => live && draftFrame.current === frame,
      () => {
        reconcile();
        setBodyChecks((n) => n + 1);
      },
    );
    checkedBody.current = readSavedDraftBody;
    /* The draft this tab was writing before a reload: another open tab may have put its saved copy away. It waits for
       the server's first answer, since the row stored here may be older than a change, a send or a discard on another
       device. Words typed meanwhile, or another place, end the wait. */
    const reopen = (): void => {
      if (returningRow.current === null) return;
      const blank = () =>
        live &&
        routeViewRef.current === "compose" &&
        !composeTouched.current &&
        !worthSaving(composeRef.current);
      const row = engine.read().get<EngineDraft>("draft", returningRow.current);
      if (blank() && engine.drainsCompleted() === 0) return;
      returningRow.current = null;
      if (row?.status === "draft" && blank()) openDraft(row, undefined, blank);
    };
    const reconcile = (): void => {
      if (!live || draftFrame.current !== frame) return;
      reconcileComposeRecovery(engine, scope, { readSavedDraftBody });
      refreshLetters();
      reopen();
    };
    reconcileComposeRecovery(engine, scope, { includeCurrent: true, readSavedDraftBody });
    const stop = engine.subscribe(reconcile);
    const stopStorage = onComposeStorageChanged(scope, reconcile);
    const ready = whenComposerReady(() => {
      reconcileComposeRecovery(engine, scope, { includeCurrent: true, readSavedDraftBody });
      const saved = readComposeDraft(scope);
      const files = takeComposeWindowFiles(scope, composerId());
      if (files.length) {
        const missing = unmatchedFileNames(saved.missingAttachmentNames ?? [], files);
        fillComposeFromStorage({ ...saved, attachments: files, missingAttachmentNames: missing });
      } else if (
        !onComposeView &&
        !readComposeRow(scope) &&
        !hasLocalDeletedDraftEdits(scope) &&
        !saved.forwardOf &&
        !saved.forwardSources &&
        !(saved.recipientsTyped && hasUnfinishedRecipient(saved)) &&
        !readComposeCreates(scope).length &&
        !sendCarriesThis &&
        !pressedCopy(readComposeSession(scope), saved) &&
        worthSaving(saved)
      ) {
        if (!hasRecoverableLetter(saved)) clearComposeDraft(scope);
        else if (!parkLocalLetter(scope)) fillComposeFromStorage(saved);
      } else {
        fillComposeFromStorage(saved);
      }
      const reloaded = takeReloadedComposeRow(scope);
      if (reloaded !== null && !worthSaving(saved) && readComposeRow(scope) === null) {
        returningRow.current = reloaded;
        reopen();
      }
      refreshLetters(true);
      setComposerReady(true);
    }, scope);
    return () => {
      live = false;
      ready();
      stop();
      stopStorage();
    };
  }, []);
  useEffect(() => {
    if (!composerReady || readyWaiters.current === null) return;
    const waiting = readyWaiters.current;
    readyWaiters.current = null;
    for (const done of waiting) done();
  }, [composerReady]);
  /** Resolves once the form holds what the last session left, so nothing replaces it unread. */
  const composerSettled = useStableCallback((): Promise<void> =>
    readyWaiters.current === null
      ? Promise.resolve()
      : new Promise<void>((done) => {
          readyWaiters.current!.push(done);
        }),
  );

  /** Follow a row that moved while this editor was open. The buffer's hold marker tells whether
   * the person changed anything locally since the last saved revision. A Drafts click owns the
   * gone-elsewhere path while a resumed composer may safely follow its row after reload. */
  useEffect(() => {
    if (!composerReady || route.view !== "compose" || !composeResumed) return;
    let live = true;
    const follow = async (): Promise<void> => {
      const id = readComposeRow(scope);
      if (id === null) return;
      const confirmed = engine.confirmedDraft?.(id);
      const row = confirmed && updates.latestRow(confirmed);
      if (row?.status !== "draft" || !row.contentRevision) return;
      const holds = readComposeRowHolds(scope);
      if (holds?.row !== id) return;
      if (holds.rev === row.contentRevision || updates.get(id)) return;
      const sequence = engine.store?.record?.("draft", id)?.seq;
      if (holds.seq && sequence && sequence < holds.seq) return;
      const fields = composeRef.current;
      const startedSignature = signatureOf(fields);
      const baseline = composeBaseline.current;
      const localEdits =
        baseline?.id === id && baseline.revision === holds.rev
          ? baseline.sig !== holdsSig(fields)
          : holds.sig !== holdsSig(fields);
      // Words not yet saved here, or a save of this tab's still answering: the autosave's guarded
      // write owns the row. Its draft_changed result forks the words and says the gone-elsewhere line.
      if (localEdits) return;
      const body =
        typeof row.body === "string"
          ? { body: row.body, html: row.html ?? null }
          : await engine.readDraftBody(id);
      if (
        !live ||
        readComposeRow(scope) !== id ||
        updates.get(id) ||
        engine.confirmedDraft?.(id)?.contentRevision !== confirmed?.contentRevision
      )
        return;
      if (
        body &&
        typeof body !== "string" &&
        "contentRevision" in body &&
        body.contentRevision &&
        body.contentRevision !== row.contentRevision
      )
        return;
      // This tab's own save answered while the body was read: the row holds these words already.
      const now = readComposeRowHolds(scope);
      if (now?.row !== id || now.rev !== holds.rev || now.rev === row.contentRevision) return;
      if (body === null) {
        markComposeRowHolds({ ...holds, row: id, rev: row.contentRevision }, scope);
        return;
      }
      const savedBody = typeof body === "string" ? { body, html: null } : body;
      const latest = composeRef.current;
      if (signatureOf(latest) !== startedSignature) {
        const key = `${id}:${row.contentRevision}`;
        if (!composeConflicts.current.has(key)) {
          composeConflicts.current.add(key);
          toast(t("compose.changedElsewhereUnsaved"));
        }
        return;
      }
      const next: ComposeFields = {
        ...latest,
        to: formatRecipientChips(row.to),
        cc: formatRecipientChips(row.cc),
        bcc: formatRecipientChips(row.bcc),
        subject: row.subject,
        body: savedBody.body,
        html: savedBody.html ?? "",
        fromMailboxId: row.mailboxId,
        missingAttachmentNames: unmatchedFileNames(row.attachmentNames ?? [], fields.attachments ?? []),
        holdMissingAttachments:
          unmatchedFileNames(row.attachmentNames ?? [], fields.attachments ?? []).length > 0
            ? true
            : undefined,
        forwardOf: row.forwardOfMessageId ?? null,
        forwardParts: row.forwardOfMessageId ? (row.forwardParts ?? null) : null,
        forwardSources: row.forwardSources,
      };
      markComposeRowHolds(
        {
          ...holds,
          row: id,
          rev: row.contentRevision,
          sig: holdsSig(next),
        },
        scope,
      );
      writeComposeDraft(next, scope);
      rebaselineCompose.current?.(id, next, row.contentRevision);
      composeBaseline.current = { id, revision: row.contentRevision, sig: holdsSig(next) };
      setCompose(next);
    };
    void follow();
    const unsubscribe = engine.subscribe(() => {
      void follow();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [composerReady, composeResumed, engine, route.view, scope, t, toast, updates]);
  /**
   * THE INLINE REPLY.
   *
   * Opening it does NOT change the route and does not close the reader: that is the whole
   * complaint. The draft is restored from `localStorage` on open, so a reload lands you
   * back in the same half-written sentence.
   */
  /**
   * The scratch-buffer key for the OPEN editor. A forward's note and a half-written reply to
   * the same message are different texts with different fates, so they must not share a
   * `localStorage` slot — the prefix is the whole of the separation, and both sides of it
   * (the open's read, `onReplyBody`'s write) derive it from here.
   */
  const replyDraftKey = useStableCallback((mode: "reply" | "forward", messageId: string): string =>
    mode === "forward" ? inlineForwardKey(messageId) : messageId,
  );

  const draftOpenRequest = useRef(0);
  const guardDraftOpen = useStableCallback((id: string, reading: boolean) => {
    const request = ++draftOpenRequest.current;
    const frame = draftFrame.current;
    const mirror = engine.read().get<EngineDraft>("draft", id);
    const composeAtPress = composeRef.current;
    const replyAtPress = replyBodyRef.current;
    const replyToAtPress = replyToRef.current;
    const viewAtPress = routeViewRef.current;
    return () => {
      if (
        draftOpenRequest.current !== request ||
        draftFrame.current !== frame ||
        engine.store.isTombstoned?.("draft", id) === true
      )
        return false;
      const current = engine.read().get<EngineDraft>("draft", id);
      if (mirror && !current) return false;
      // A letter the composer let go of while the body was read (a send settling) holds no newer words.
      const composeKept = composeRef.current === composeAtPress || !worthSaving(composeRef.current);
      return (
        !reading ||
        (composeKept &&
          replyBodyRef.current === replyAtPress &&
          replyToRef.current === replyToAtPress &&
          routeViewRef.current === viewAtPress &&
          current?.contentRevision === mirror?.contentRevision &&
          current?.updatedAt === mirror?.updatedAt &&
          current?.status === mirror?.status)
      );
    };
  });

  const openReply = useStableCallback((messageId: string, all = false) => {
    const open = (body: RichValue): void => {
      // The mode travels with the open, never separately: a Reply press while a reply-all
      // editor is up on the same message is an explicit narrowing, and vice versa.
      leaveThread(messageId);
      if (replyTo === messageId && replyMode === "reply" && replyAll !== all) {
        // A switch after words are written: the new audience is worked out once, at the switch, from
        // the parent as it then is — including who has answered it — and kept, so a reply written
        // under one audience keeps it against a server answer that lands later. Before anything is
        // written the audience stays a proposal, worked out again as the facts land.
        const parent = inlineOriginal(messageId);
        if (parent !== null && (!isRichEmpty(body) || hasEditedQuotedHistory(body.html))) {
          const plan = replyEnvelopePlan(parent, ownAddresses, all, null, answeredBy(parent, all));
          setReplyEnvelope(null);
          setFoldedPeople({ to: plan.to ?? [parent.from], cc: plan.cc ?? [] });
        } else {
          setReplyEnvelope(null);
          setFoldedPeople(null);
        }
      }
      setReplyAll(all);
      setReplyMode("reply");
      setReplyFocusOnOpen(true);
      setReplyTo(messageId);
      setReplyBody(body);
      // ONE COLUMN. Where the reading column is not on screen an inline reply would mount into a
      // pane nobody can see and `r` would look broken — measured on the shipped build at 390px.
      // There, the reader IS the open message, so the host opens it (`showLetter`).
      showLetter(messageId);
    };
    if (
      replyTo === messageId &&
      replyMode === "reply" &&
      (!isRichEmpty(replyBody) || replyAttachments.length || !accountReplyRow(messageId)?.sendError)
    )
      open(replyBody);
    else resumeLane(messageId, open, all);
  });

  /**
   * WHAT A DOCK OPENS WITH — the lane's scratch, or the account's row for it (a reply's, or a forward's
   * on `fwd:<id>`), written here or on another device; a row this lane last wrote and that went elsewhere
   * is not written again.
   */
  /** The dock lets go of a forward row the composer took, and of its words when they are the row's. */
  const letGoOfForwardRow = useStableCallback((lane: string, row: string) => {
    const was = readReplyMeta(lane, scope);
    if (replyRows.current.get(lane)?.row !== row && was.row?.id !== row) return;
    replyRows.current.delete(lane);
    replyAutosave.rebind(lane);
    if (replyContentMatches(was.row?.holds, readReplyDraft(lane, scope))) clearReplyLane(lane, scope);
    else writeReplyMeta(lane, { ...was, row: undefined }, scope);
  });
  // A scheduled row still belongs to the account, but the reply can no longer write it.
  const endedElsewhereOf = useStableCallback((lane: string, id: string | undefined) => {
    const hold = id === undefined ? null : holdOf(engine, { lane, draftId: id, session: null }, scope);
    return hold?.kind === "parked" &&
      hold.by === "status" &&
      (hold.status === "sent" || hold.status === "scheduled")
      ? hold.status
      : null;
  });
  /** The row a lane last wrote and this mirror does not hold as a draft: `gone` (sent or deleted), or the server's word. */
  const namedRowFate = useStableCallback((lane: string, id: string): Promise<"held" | "gone" | "unknown"> =>
    endedElsewhereOf(lane, id) !== null || engine.store?.isTombstoned?.("draft", id) === true
      ? Promise.resolve("gone" as const)
      : engine.draftOnServer(id),
  );
  /** The row the lane last wrote, when this mirror no longer holds it as a draft the lane may write. */
  const namedRowAway = useStableCallback(
    (lane: string, id: string): boolean =>
      endedElsewhereOf(lane, id) !== null || engine.read().get("draft", id) == null,
  );
  /* `endedRow` means an open editor learned that its saved row ended elsewhere. */
  const resumeLane = useStableCallback(
    (lane: string, open: (body: RichValue) => void, all: boolean, endedRow?: string) => {
      const request = ++draftOpenRequest.current;
      const frame = draftFrame.current;
      const fwd = lane.startsWith("fwd:");
      if (
        endedRow === undefined &&
        engine.store.readPersistedLocal &&
        !engine.messageIsGone(fwd ? lane.slice(4) : lane)
      ) {
        // An original returned to the inbox can start a new inline draft.
        void withReplyDraftWrite(lane, scope, async () => {
          if ((await readReplyDraftWrite(engine.store, lane, scope))?.kind === "recovered") {
            await recordReplyDraftWrite(engine.store, lane, scope, null);
          }
        }).catch(() => undefined);
      }
      /* A FORWARD'S ROW THE COMPOSER TOOK (opened from Drafts) is the composer's: the dock lets go of it, and
       of its words when they are the row's, so one row is written by one editor. */
      const held = fwd ? laneRowOf(lane) : null;
      if (held !== null && (releaseDraftIdRef.current === held || readComposeRow(scope) === held))
        letGoOfForwardRow(lane, held);
      const scratch = endedRow === undefined ? readReplyDraft(lane, scope) : replyBodyRef.current;
      // The creates this lane stored before a reload count again once this engine shows them.
      replyAutosave.restore(lane);
      // THE ACCOUNT'S ROW FOR THIS REPLY, written here or on another device, is what Reply opens.
      const row = laneRowOf(lane) === null ? accountReplyRow(lane) : null;
      const meta = readReplyMeta(lane, scope);
      const named: { id: string; holds?: string; pending?: string } | undefined =
        row === null && laneRowOf(lane) === null
          ? (meta.row ?? (endedRow === undefined ? undefined : { id: endedRow }))
          : undefined;
      const ended = endedElsewhereOf(lane, named?.id);
      if (row === null && named !== undefined && namedRowAway(lane, named.id)) {
        /* THE ROW THIS LANE LAST WROTE IS NOT IN THE MIRROR: deleted elsewhere while ohmail was closed,
         its words are not saved again; words it never held are kept as a new draft, and said. */
        void namedRowFate(lane, named.id).then((answer) => {
          if (request !== draftOpenRequest.current || frame !== draftFrame.current) return;
          if (answer !== "gone") {
            open(scratch);
            return;
          }
          const versions =
            readReplyVersions(lane, scope) ??
            (endedRow === undefined ? undefined : draftReply?.own.get(lane));
          const current = versions
            ? versions[versions.shown]
            : endedRow === undefined
              ? readReplyDraft(lane, scope)
              : replyBodyRef.current;
          const words = laneWordsAfterRow(named, current, versions);
          draftReply?.forget(lane);
          replyAutosave.forget(lane);
          replyRows.current.delete(lane);
          const went = ended === "sent" && endedRow !== undefined;
          if (words === "spent") {
            clearReplyLane(lane, scope);
            if (went) toast(t(fwd ? "reply.forwardSentElsewhere" : "reply.sentElsewhere"));
            open(EMPTY_RICH);
            return;
          }
          if (words === "pending") {
            /* A SAVE OF THESE WORDS WAITED UNSEEN when the row went: they may be the row's, so they are
             shown and not saved again until they change. The meta stays, so a reload does the same. */
            replyAutosave.asSaved(lane, current.text);
            if (versions) draftReply?.keep({ ...versions, messageId: lane });
            if (!ended) toast(t(fwd ? "reply.forwardDeletedElsewhere" : "reply.deletedElsewhere"));
            else if (went) toast(t(fwd ? "reply.forwardSentElsewhere" : "reply.sentElsewhere"));
            open(current);
            return;
          }
          const edited = versions && solelyEditedReplyBody(named.holds, versions);
          const kept = edited ?? current;
          const keptVersions = edited ? undefined : versions;
          if (keptVersions) draftReply?.keep({ ...keptVersions, messageId: lane });
          if (writeReplyDraft(lane, kept, scope, keptVersions)) clearLegacyReplyVersions(lane);
          writeReplyMeta(lane, { ...readReplyMeta(lane, scope), row: undefined }, scope);
          toast(
            t(
              ended === "scheduled"
                ? "reply.changedElsewhere"
                : ended === "sent"
                  ? fwd
                    ? "reply.forwardSentElsewhereKept"
                    : "reply.sentElsewhereKept"
                  : fwd
                    ? "reply.forwardDeletedElsewhereKept"
                    : "reply.deletedElsewhereKept",
            ),
          );
          open(kept);
        });
        return;
      }
      if (row === null) {
        if (!fwd && named === undefined) restoreLocalReplyVersions(lane, scratch);
        open(scratch);
        return;
      }
      const current = guardDraftOpen(row.id, !draftBodyKnown(row));
      void openDraftDecision(row, {
        readDraftBody: (id) => engine.readDraftBody(id),
        openWithBody: (d, text) => {
          if (!current()) return;
          const adopted = adoptReplyRow(lane, d, text, { scratch, all });
          if (adopted.adopted && replyTo === lane) reopenReply();
          open(adopted.body);
        },
        unavailable: () => {
          if (!current()) return;
          // A row whose text cannot be read is neither written over nor twinned.
          unreadableRows.current.add(lane);
          toast(t("drafts.bodyUnavailable"));
          open(scratch);
        },
      });
    },
  );

  const prepareForward = (message: EngineMessage, held: boolean, ask: ForwardAsk | null) => {
    setForwardGate(
      ask === null && held
        ? null
        : { id: message.id, ask: ask ?? "sensitive", confirmed: ask === null, seed: held ? null : message },
    );
  };

  /**
   * The inline forward — the reply dock in forward mode, inside the thread, on the same
   * `mail_send { forwardOf }` wire (the server quotes the original and streams its attachments).
   * FORWARD IS ALWAYS OFFERED (`forwardPress`): a `no_forward` message opens the dock on its
   * one-sentence ask, and a row the mirror does not hold has its body fetched through the reader's
   * door first. The server still refuses an unconfirmed `no_forward` forward.
   */
  const openForward = useStableCallback((messageId: string, seed?: EngineMessage) => {
    const held = engine.read().get<EngineMessage>("message", messageId);
    const m =
      held ??
      engine.verbRead().get<EngineMessage>("message", messageId) ??
      (seed?.id === messageId ? seed : undefined);
    if (!m) return;
    const press = forwardPress(m, held != null);
    const open = (body: RichValue) => {
      prepareForward(m, held != null, press.ask);
      leaveThread(inlineForwardKey(messageId));
      setReplyAll(false);
      setReplyMode("forward");
      setReplyFocusOnOpen(true);
      setReplyTo(messageId);
      setReplyBody(body);
      // The same one-column rule `openReply` states: there the dock lives in the reader.
      showLetter(messageId);
    };
    // The forward's own lane: its scratch, or the account's forward row for this message.
    const resume = (): void => resumeLane(replyDraftKey("forward", messageId), open, false);
    if (!press.fetch || isProtectedMessage(m)) {
      resume();
      return;
    }
    const owner = draftFrame.current;
    void engine.readBodyOffMirror(messageId).then(() => {
      if (
        draftFrame.current === owner &&
        routeViewRef.current === route.view &&
        !engine.messageIsGone(messageId)
      ) {
        resume();
      }
    });
  });

  /** The person answered the ask: the dock shows the editor, and the send carries the confirmation. */
  const confirmForward = useStableCallback(() => {
    setForwardGate((g) => (g && g.id === replyToRef.current ? { ...g, confirmed: true } : g));
  });
  /** The ask on screen now — only for the open forward it names, until it is confirmed. */
  const forwardAsk: ForwardAsk | null =
    forwardGate && !forwardGate.confirmed && replyMode === "forward" && replyTo === forwardGate.id
      ? forwardGate.ask
      : null;

  /**
   * CLOSING THE DOCK CANCELS ITS SEND, because the button says Cancel. `cancelCompose` has
   * withdrawn a queued send since the composer got one; this dock, whose ghost button carries the
   * same word, left the intent standing on the outbox — so a reply somebody had cancelled still
   * went on the next reconnect. The SCRATCH IS NOT TOUCHED, which is the one thing closing this
   * dock has never done: the text stays and the reply reopens with it. `already_sent` withdraws
   * nothing, so the dock stays open and the reader is told rather than shown an empty pane over a
   * delivery nobody can take back.
   */
  const closeReply = useStableCallback(() => {
    const target = replyToRef.current;
    if (target === null) {
      setReplyTo(null);
      return;
    }
    const lane = replyModeRef.current === "forward" ? inlineForwardKey(target) : target;
    const waitedToGo = mailSend.stateOf(lane).phase === "queued";
    // The row the lane's standing send names or made, pressed here or in another window, read before the Cancel ends it.
    // A send another surface pressed (the composer's forward of this message) keeps its row.
    const standing = standingSendKey(engine, lane);
    const pressedOnLane = standing !== null && recordForEndedSend(standing, scope)?.lane === lane;
    const made = waitedToGo || pressedOnLane ? standingSendRow(engine, lane) : undefined;
    void (async () => {
      const said = await mailSend.withdraw(lane);
      if (said === "already_sent") {
        toast(t("compose.cancelAlreadySent"));
        return;
      }
      // Sent from another window on an older version: nothing cancelled, the dock stays and says so.
      if (said === "elsewhere") {
        toast(t("compose.cancelElsewhere"));
        return;
      }
      // The disk did not take the Cancel: the dock and its words stay, and pressing again asks again.
      if (said === "unknown") {
        toast(t("compose.cancelUnknown"));
        return;
      }
      // The server could not be asked about a send that may have left: held, and the Cancel stays owed.
      if (said === "unreachable") {
        toast(t("compose.cancelUnreachable"));
        return;
      }
      // A send withdrawn before the wire: its words are a draft again in the row it named or made, bound
      // before the close writes, never a second one beside it.
      if (made != null) takeWithdrawnRow(lane, made);
      if (waitedToGo) {
        // Withdrawn as an outcome would end it: a create the press held is the reply's again.
        replyAutosave.notSent(lane);
        replyAutosave.cancelled(lane);
        handedPress.current.delete(lane);
      }
      setReplyTo(null);
    })();
  });

  /** What an Undo that took nothing back says: the same sentences a Cancel says there. */
  const sayUndoRefused = (said: CancelSaid): void => {
    if (said === "already_sent") toast(t("compose.cancelAlreadySent"));
    else if (said === "elsewhere") toast(t("compose.cancelElsewhere"));
    else if (said === "unknown") toast(t("compose.cancelUnknown"));
    else if (said === "unreachable") toast(t("compose.cancelUnreachable"));
  };
  /**
   * UNDO SEND on the reply or forward to this letter, inside its window: the send is taken back with
   * nothing sent, and the reply stands as it was written, its words a draft to keep again in the row
   * the send named or made. The dock is not closed: Undo returns the person to their text.
   */
  const undoReplySend = useStableCallback((messageId: string) => {
    const forward = replyToRef.current === messageId && replyModeRef.current === "forward";
    const lane = forward ? inlineForwardKey(messageId) : messageId;
    // The row the send names or made, read before the Undo ends it (`closeReply`'s rule).
    const made = standingSendRow(engine, lane);
    void (async () => {
      const said = await mailSend.undo(lane);
      if (said !== "close") {
        sayUndoRefused(said);
        return;
      }
      if (made != null) takeWithdrawnRow(lane, made);
      replyAutosave.notSent(lane);
      replyAutosave.cancelled(lane);
      handedPress.current.delete(lane);
      dropOutgoing(lane);
      // The reply is where the person was: open on that letter, its words as they were written.
      if (replyToRef.current !== messageId) {
        if (forward) openForward(messageId);
        else openReply(messageId, replyAll);
      }
    })();
  });
  /** UNDO SEND on the new letter: taken back inside its window, the letter as it was written. */
  const undoComposeSend = useStableCallback(() => {
    void (async () => {
      const said = await mailSend.undo(COMPOSE_SEND_KEY);
      if (said !== "close") {
        sayUndoRefused(said);
        return;
      }
      handedPress.current.delete(COMPOSE_SEND_KEY);
      autosave.notSent();
      dropOutgoing(COMPOSE_SEND_KEY);
    })();
  });
  /**
   * EDIT, on a message that was not sent (or waits offline): the message leaves the thread and its words stand in
   * their editor again. A send that only waits is taken back first, as Undo takes it: only a send the engine took
   * back gives its words back, and one that may have left stays, and says so.
   */
  const editOutgoing = useStableCallback((lane: string) => {
    const phase = mailSend.stateOf(lane).phase;
    // The row the waiting send names or made, read before the Cancel ends it (`closeReply`'s rule).
    const made = phase === "queued" && lane !== COMPOSE_SEND_KEY ? standingSendRow(engine, lane) : undefined;
    void (async () => {
      if (phase === "queued") {
        const said = await mailSend.takeBack(lane);
        if (said !== "close") {
          sayUndoRefused(said);
          return;
        }
        if (lane === COMPOSE_SEND_KEY) autosave.notSent();
        else {
          // Its words are a draft again in that row, never a second one beside it.
          if (made != null) takeWithdrawnRow(lane, made);
          replyAutosave.notSent(lane);
          replyAutosave.cancelled(lane);
        }
        handedPress.current.delete(lane);
      } else if (phase === "sending" || phase === "sent") return;
      dropOutgoing(lane);
      if (lane === COMPOSE_SEND_KEY) return;
      const forward = lane.startsWith("fwd:");
      const messageId = forward ? lane.slice("fwd:".length) : lane;
      if (replyToRef.current !== messageId || (replyModeRef.current === "forward") !== forward) {
        if (forward) openForward(messageId);
        else openReply(messageId, replyAll);
      }
    })();
  });
  /** The page is being left while this lane's send waits out its window: it goes now. */
  const sendOutgoingNow = useStableCallback((lane: string) => mailSend.sendNow(lane));
  /**
   * A SEND THAT ASKS FIRST (the engine's `asks`: it never left its undo window's hold, and its press is too old to
   * go by itself) has three answers. SEND: it goes now, once, under its key, and its ending is said as any waiting
   * send's is. EDIT: it is taken back as an Undo takes one (only a send the engine took back gives its words back)
   * and its words stand in their editor again: the reply or forward under its letter, the new letter in the
   * composer or from its row. DISCARD: taken back, and its words go with it, through the Drafts list's own discard
   * where it has a row there.
   */
  const sendAsking = useStableCallback((key: string) => {
    void mailSend.sendAsked(key);
  });
  /** The lane an asking send was pressed on: its press's own record, else what its message says. */
  const askingLane = (w: AskingSend): string =>
    recordForEndedSend(w.key, scope)?.lane ?? sendKeyOf(w.mutation as unknown as MailSendMutation);
  const editAsking = useStableCallback((w: AskingSend) => {
    const lane = askingLane(w);
    const m = w.mutation as unknown as MailSendMutation;
    // Read before the take-back ends them: the row the send names or made, and whether the composer holds this letter.
    const made = lane === COMPOSE_SEND_KEY ? undefined : standingSendRow(engine, lane);
    const inComposer =
      lane === COMPOSE_SEND_KEY &&
      mailSend.pressHere(lane) &&
      (mailSend.restoredPending(lane) || mailSend.stateOf(lane).phase === "queued");
    void (async () => {
      const said = await mailSend.withdrawKey(w.key, true);
      if (said !== "close") {
        sayUndoRefused(said);
        return;
      }
      handedPress.current.delete(lane);
      dropOutgoing(lane);
      if (lane !== COMPOSE_SEND_KEY) {
        // Its words are a draft again in that row, never a second one beside it (`editOutgoing`'s rule).
        if (made != null) takeWithdrawnRow(lane, made);
        replyAutosave.notSent(lane);
        replyAutosave.cancelled(lane);
        openNotSent(lane, undefined, m, true);
        return;
      }
      autosave.notSent();
      if (inComposer) {
        go("compose");
        return;
      }
      const row = drafts.find((d) => d.id === (w.draftId ?? m.draftId));
      if (row !== undefined && !composerHoldsOther(row.id)) openDraft(row, m.attachments);
      else go("drafts");
    })();
  });
  const discardAsking = useStableCallback((w: AskingSend) => {
    const listed = w.draftId ?? w.paintId;
    if (listed !== null) {
      void discardDraft(listed);
      return;
    }
    const lane = askingLane(w);
    void (async () => {
      const said = await mailSend.withdrawKey(w.key, true);
      if (said !== "close") {
        sayUndoRefused(said);
        return;
      }
      // Words alone, in no row: a reply's are forgotten with its send, as its own Discard forgets them.
      if (lane !== COMPOSE_SEND_KEY) {
        replyAutosave.forget(lane);
        clearReplyLane(lane, scope);
      }
      toast(t("drafts.discardedNotSent"));
    })();
  });
  /** The message on its way on this lane, with what its send says; null: none is drawn. */
  const outgoingOf = useStableCallback((lane: string): OutgoingSend | null => {
    const press = outgoing[lane];
    if (press === undefined) return null;
    // The composer holds another letter now: that press is not the letter on screen, and shows nothing over it.
    if (lane === COMPOSE_SEND_KEY && !mailSend.pressHere(lane)) return null;
    if (press.sentAt !== undefined) return { ...press, lane, send: { phase: "sent" } };
    const send = mailSend.stateOf(lane);
    return send.phase === "idle" || send.phase === "duplicate" ? null : { ...press, lane, send };
  });

  /**
   * Reply is a toggle on the verbs that say "Reply" — the pill and `r`/`⇧R`.
   * Pressing the verb that opened the editor closes it; the draft survives,
   * as it survives Cancel and Escape. The MODE is part of the identity:
   * Reply pressed while a reply-all editor is up is an explicit narrowing,
   * not a close — only the same verb on the same message toggles.
   * Retargeting paths (a panel's ⋯ menu, a sibling's footer verbs, the
   * drafter) stay on `openReply`: "reply to THIS message" is not a toggle.
   */
  const toggleReply = useStableCallback((messageId: string, all = false) => {
    // The MODE is part of the editor's identity: Reply pressed while the FORWARD dock is up on
    // the same message is a switch to the reply, not a close — only the same verb on the same
    // message in the same mode toggles.
    if (replyTo === messageId && replyMode === "reply" && outgoing[messageId] !== undefined) {
      // The reply this letter has open is the message in the thread. Not sent, Reply is the way back to its words
      // (its Edit); on its way, waiting or not confirmed it stays as it is, and nothing is opened over its send.
      if (mailSend.stateOf(messageId).phase === "failed") editOutgoing(messageId);
      return;
    }
    if (replyTo === messageId && replyAll === all && replyMode === "reply") {
      setReplyTo(null);
      return;
    }
    openReply(messageId, all);
  });

  const onReplyBody = useStableCallback((next: RichValue, choice?: OwnText) => {
    setReplyBody(next);
    if (replyTo === null) return;
    const lane = replyDraftKey(replyMode, replyTo);
    if (choice) draftReply?.keep(choice);
    const hasWords = !isRichEmpty(next) || hasEditedQuotedHistory(next.html);
    // A forward keeps its people when its note is taken out again.
    const emptied = !hasWords && replyMode === "forward" && !isRichEmpty(readReplyDraft(lane, scope));
    if (writeReplyDraft(lane, next, scope, choice ?? draftReply?.own.get(lane))) {
      clearLegacyReplyVersions(lane);
      // Another window may have written this lane since our last recipient change.
      if (laneEnvelope?.lane === lane && (hasWords || emptied)) {
        const { envelope, envelopeText } = laneEnvelope;
        writeReplyMeta(
          lane,
          { ...readReplyMeta(lane, scope), envelope, envelopeText, by: writtenHere(next) },
          scope,
        );
      }
    }
    // The person's own word is in the editor: the audience this save carries with the words
    // stands with them, whatever a rule or a later answer of the server says next. A reply no
    // one has written in keeps its people as a proposal, worked out again as the facts land.
    // The freeze stands on the word in the editor, not on the jar: a save the storage refuses
    // still freezes the audience the words were written under.
    if (laneEnvelope?.lane === lane && hasWords && foldedPeople === null && replyEnvelope === null) {
      setFoldedPeople({ to: laneEnvelope.envelope.to, cc: laneEnvelope.envelope.cc });
    }
  });

  /* ── buying a drafted reply ───────────────────────────────────────────────────────────── */

  /** Read the current editor when an asynchronous save or proposal completes. */
  const replyBodyRef = useRef(replyBody);
  replyBodyRef.current = replyBody;
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;
  /** The mode, readable from settle handlers and draft arrivals — same idiom as `replyToRef`. */
  const replyModeRef = useRef(replyMode);
  replyModeRef.current = replyMode;

  /* ── a parent another mail client took away ───────────────────────────────────────────── */

  /** Does this mirror name the lane's parent: its message, here or tombstoned, or its draft row? */
  const namesLane = useStableCallback((lane: string): boolean => {
    if (lane.startsWith("draft:"))
      return engine.read().get<EngineDraft>("draft", lane.slice("draft:".length)) != null;
    const id = lane.startsWith("fwd:") ? lane.slice("fwd:".length) : lane;
    if (id.length === 0 || id.includes(":")) return false;
    return engine.read().get<EngineMessage>("message", id) != null || engine.messageIsGone(id);
  });

  /**
   * WHAT A PROMOTED LANE NAMES — the envelope it was written under, then what the dead parent still
   * says, then nothing. `null` ⇒ nothing can place it, and the lane is left exactly as it is.
   *
   * Without an envelope (a lane from before it) the audience is the PLAIN reply's, never reply-all:
   * widening one nobody asked for would put a half-written sentence in front of a room. With no
   * parent either there is neither audience nor subject — the compose form is where they are filled.
   */
  const promotionPlanFor = useStableCallback(
    (lane: string, parentId: string, parent: EngineMessage | null): LanePromotionPlan | null => {
      const meta = readReplyMeta(lane, scope);
      const env = meta.envelope;
      /* `sendingMailboxId` is the COMPOSE fallback, and that is what this row is: a draft the
         person will address and send from the compose form, not a reply going out now. */
      const mailboxId = env?.mailboxId ?? parent?.mailboxId ?? sendingMailboxId(engine.read());
      if (!mailboxId) return null;
      const forward = lane !== parentId;
      const subject =
        meta.subject ??
        env?.subject ??
        (parent ? (forward ? forwardSubject(parent.subject) : replySubject(parent.subject)) : "");
      const to = env
        ? env.to
        : !forward && parent
          ? (replyRecipients(parent, ownAddresses) ?? [parent.from])
          : [];
      return {
        mailboxId,
        subject,
        to,
        cc: env?.cc ?? [],
        bcc: env?.bcc ?? [],
        rowId: heldLaneRow(lane, meta),
      };
    },
  );

  /**
   * THE ROW THIS BROWSER HOLDS FOR A LANE, and nobody moved since it last saw it: a promotion writes
   * the words into it rather than beside it, or one reply is two rows. A row another device wrote,
   * or one that moved, is not this lane's to write over.
   */
  const heldLaneRow = (lane: string, meta: ReplyEditorMeta): string | null => {
    const held = laneRowOf(lane);
    if (held !== null) return held;
    const row = meta.row;
    const d = row ? drafts.find((x) => x.id === row.id) : undefined;
    if (!row || !d || d.updatedAt !== row.at) return null;
    // `holdOf` parks every row past `draft`, so a free row is an ordinary draft.
    return holdOf(engine, { lane, draftId: d.id, session: null }, scope).kind === "free" ? d.id : null;
  };

  /**
   * PROMOTE EVERY LANE THESE DEAD IDS HOLD — the reply's and the inline forward's, because a
   * forwarded note is somebody's own writing too and dropping one of a pair is half a fix.
   *
   * Called from the engine's removal signal, which fires BEFORE the page is applied: that is the
   * last instant `parent` can be read, and every field but the text comes from it.
   */
  const promotingLanes = useRef(new Set<string>());
  const pendingRecovery = useRef(new Set<string>());
  const recoverOrphanedLane = async (
    id: string,
    lane: string,
    parent: EngineMessage | null,
    wasOpen: boolean,
    frame: typeof draftFrame.current,
    offerDraft: (rowId: string) => void,
    recordRecovered: (rowId: string) => Promise<void>,
  ): Promise<void> => {
    const owner = scope;
    if (draftFrame.current !== frame) return;
    // A send that might already have delivered still owns its scratch.
    if (
      sendPendingInOutbox(engine, lane) ||
      sendPendingInDurableOutbox(engine, lane) ||
      holdOf(engine, { lane, draftId: null, session: null }, scope).kind !== "free"
    )
      return;
    let shared = await readReplyDraftWrite(engine.store, lane, owner);
    if (shared?.kind === "recovered") {
      offerDraft(shared.id);
      return;
    }

    const scratch = readReplyDraft(lane, owner);
    const versions = readReplyVersions(lane, owner);
    if (!scratch.text.trim()) {
      const rowId = laneRowOf(lane);
      if (rowId !== null) offerDraft(rowId);
      return;
    }
    let plan = promotionPlanFor(lane, id, parent);
    let retryKey: string | undefined;
    if (shared?.kind === "creating") {
      const row = await engine.draftCreatedBy(shared.key).catch(() => undefined);
      if (row === undefined) {
        pendingRecovery.current.add(id);
        return;
      }
      if (row === null) retryKey = shared.key;
      else
        shared = {
          kind: "saved",
          id: row.id,
          holds: shared.holds,
          ...(row.revision ? { revision: row.revision } : {}),
        };
    }
    if (shared?.kind === "saved" && plan !== null) {
      if (namedRowAway(lane, shared.id)) await engine.syncOnce().catch(() => undefined);
      const row = engine.read().get<EngineDraft>("draft", shared.id);
      if (
        row?.status === "draft" &&
        (!shared.revision || shared.revision === row.contentRevision) &&
        holdOf(engine, { lane, draftId: row.id, session: null }, owner).kind === "free"
      ) {
        // A stale mirror without the binding cannot tell older scratch from new edits.
        // Leave both copies for the writing tab, or for this tab once it sees the binding.
        if (!wasOpen && laneRowOf(lane) !== row.id && readReplyMeta(lane, owner).row?.id !== row.id) {
          pendingRecovery.current.add(id);
          return;
        }
        plan = { ...plan, rowId: row.id, revision: shared.revision };
      } else if (row?.status !== "draft") {
        const fate = await namedRowFate(lane, shared.id);
        if (fate !== "gone") return;
        if (laneWordsAfterRow(shared, scratch, versions) === "spent") {
          clearReplyLane(lane, owner);
          return;
        }
      } else if (laneWordsAfterRow(shared, scratch, versions) === "spent") {
        if (await finishOrphanedReply(lane, row.id, owner, recordRecovered)) offerDraft(row.id);
        return;
      } else if (plan.rowId === row.id) return;
    }
    // If the recorded row was discarded or sent, only writing it never held can make a new one.
    const named = laneRowOf(lane) === null ? readReplyMeta(lane, owner).row : undefined;
    if (named && plan?.rowId !== named.id) {
      const away = namedRowAway(lane, named.id);
      const fate = await namedRowFate(lane, named.id);
      if (fate === "gone") {
        const words = laneWordsAfterRow(named, scratch, versions);
        if (words === "spent") clearReplyLane(lane, owner);
        if (words !== "own") return;
      } else if (fate !== "held" || away) return;
    }
    const kept = lane === id ? accountReplyRow(id) : null;
    if (
      kept?.body != null &&
      kept.body.trim() === scratch.text.trim() &&
      JSON.stringify(kept.replyAlternate ?? null) === JSON.stringify(alternateOf(versions) ?? null)
    ) {
      if (await finishOrphanedReply(lane, kept.id, owner, recordRecovered)) offerDraft(kept.id);
      return;
    }
    const row = await promoteOrphanedReplyLane(
      lane,
      id,
      plan,
      async (mutation) => {
        if (mutation.draftId !== null) return engine.mutate(mutation);
        // A tab can close after writing the receipt and before queuing the save.
        const key = retryKey ?? crypto.randomUUID();
        await recordReplyDraftWrite(engine.store, lane, owner, {
          kind: "creating",
          key,
          holds: replyContentMarker(scratch, alternateOf(versions)),
        });
        const result = await engine.mutate(mutation, { key });
        if (result.status === "rolled_back") await recordReplyDraftWrite(engine.store, lane, owner, null);
        if (result.status === "queued" && engine.store.readPersistedLocal) pendingRecovery.current.add(id);
        return result;
      },
      owner,
      recordRecovered,
    );
    if (row !== null) offerDraft(row);
  };
  const promoteLanesOf = useStableCallback((ids: readonly string[]) => {
    const owner = scope;
    const frame = draftFrame.current;
    for (const id of ids) {
      const parent = engine.read().get<EngineMessage>("message", id) ?? null;
      for (const lane of [id, inlineForwardKey(id)]) {
        if (promotingLanes.current.has(lane)) continue;
        const wasOpen = replyToRef.current === id && (replyModeRef.current === "forward") === (lane !== id);
        if (!wasOpen && !readReplyDraft(lane, owner).text.trim()) continue;
        const offerDraft = (rowId: string): void => {
          if (!wasOpen || draftFrame.current !== frame) return;
          setReplyTo((current) => (current === id ? null : current));
          toast(t("reply.toastSavedAsDraft"), {
            action: t("reply.openSavedDraft"),
            actionUntilPressed: true,
            onAction: () => {
              const reopen = (): boolean => {
                if (draftFrame.current !== frame) return true;
                const row = engine.read().get<EngineDraft>("draft", rowId);
                if (row?.status !== "draft") return false;
                openDraft(row);
                return true;
              };
              if (!reopen()) {
                void engine
                  .syncOnce()
                  .catch(() => undefined)
                  .then(() => {
                    if (!reopen() && draftsAvailable) go("drafts");
                  });
              }
            },
          });
        };
        const recordRecovered = (rowId: string): Promise<void> =>
          recordReplyDraftWrite(engine.store, lane, owner, { kind: "recovered", id: rowId });
        promotingLanes.current.add(lane);
        void replyAutosave
          .waitForWrite(lane)
          .then(() =>
            withReplyDraftWrite(lane, owner, () =>
              recoverOrphanedLane(id, lane, parent, wasOpen, frame, offerDraft, recordRecovered),
            ),
          )
          .catch(() => undefined)
          .finally(() => promotingLanes.current.delete(lane));
      }
    }
  });

  /**
   * A LANE ITS SEND HELD OFF, HANDED BACK once that send failed for good: the promotion skipped it
   * while the send was out, and with the parent gone nothing else reaches its words. A delivered
   * send clears the lane first, and an unverified one keeps its hold, so neither is promoted.
   */
  const handBackLane = useStableCallback((lane: string) => {
    if (lane === COMPOSE_SEND_KEY) return;
    const parentId = lane.startsWith("fwd:") ? lane.slice("fwd:".length) : lane;
    if (engine.messageIsGone(parentId)) promoteLanesOf([parentId]);
  });

  /** Every lane this window holds is judged at most once per mount — see the effect below. */
  const orphanScanDone = useRef(false);

  /**
   * THE TWO WAYS A LANE IS ORPHANED, AND THEY PARTITION THE CASES. A window that is OPEN when the
   * delete arrives learns it from the removal signal; a window that was closed then — a second
   * tab, tomorrow's reload — learns it from the mirror it hydrates, which is this scan.
   *
   * IT ASKS FOR A TOMBSTONE AND NEVER FOR ABSENCE: `prune` removes rather than tombstones, so a
   * parent that is merely not here is ordinary mail outside this device's window, and promoting on
   * that would turn every small mirror into a draft-making machine. Lanes written before they named
   * their account move into this mount's partition first, when this mirror names their parent.
   */
  useEffect(() => {
    let drains = engine.drainsCompleted();
    const scan = (): void => {
      const now = engine.drainsCompleted();
      if (now !== drains && pendingRecovery.current.size > 0) {
        const pending = [...pendingRecovery.current];
        pendingRecovery.current.clear();
        promoteLanesOf(pending.filter((id) => engine.messageIsGone(id)));
      }
      drains = now;
      if (orphanScanDone.current) return;
      orphanScanDone.current = true;
      adoptLegacyReplyLanes(namesLane, scope);
      const dead = new Set<string>();
      for (const lane of replyLanesOf(scope, "body")) {
        const parentId = lane.startsWith("fwd:") ? lane.slice("fwd:".length) : lane;
        // A lane whose remainder is still namespaced belongs to a surface with its own row.
        if (parentId.length === 0 || parentId.includes(":")) continue;
        if (engine.messageIsGone(parentId)) dead.add(parentId);
      }
      if (dead.size > 0) promoteLanesOf([...dead]);
    };
    return engine.subscribe(scan);
  }, [engine, promoteLanesOf, namesLane]);

  useEffect(() => engine.onMessagesRemoved(promoteLanesOf), [engine, promoteLanesOf]);

  /** Open the reply on `messageId` and put `next` in it — memory, buffer and mobile alike. */
  const placeDraft = useStableCallback((messageId: string, next: RichValue, versions?: DraftVersions) => {
    // An arriving draft keeps the audience the editor already has on this message — a
    // reply-all someone bought a draft for must not silently narrow to the sender alone —
    // and resets to a plain reply when it opens the editor on a different message.
    setReplyAll((prev) => replyToRef.current === messageId && prev);
    // A drafted REPLY places into a REPLY editor, whatever the dock is doing right now: with
    // the forward dock up on the same message, placing into `replyBody` without flipping the
    // mode would put generated reply text into the forward's note and send it as one. The
    // forward's own note is safe in its `fwd:` scratch.
    setReplyMode("reply");
    setReplyFocusOnOpen(true);
    setReplyTo(messageId);
    setReplyBody(next);
    const stored = writeReplyDraft(messageId, next, scope, versions);
    if (stored) clearLegacyReplyVersions(messageId);
    // Same one-column rule `openReply` states: an editor mounted in a column that is not on
    // screen is one nobody can see.
    showLetter(messageId);
    return stored;
  });

  const workingBody = useStableCallback((messageId: string, of: "reply" | "letter"): RichValue => {
    if (of === "letter") return { text: composeRef.current.body, html: composeRef.current.html };
    return replyToRef.current === messageId && replyModeRef.current === "reply"
      ? replyBodyRef.current
      : readReplyDraft(messageId, scope);
  });
  /**
   * `true`: the words stand in the composer, whose own draft keeps them, so a row an older server
   * stored for the purchase may leave Drafts. A result kept for a gone or other reply keeps its row.
   */
  const onDraft = useStableCallback(
    (
      draft: DraftedReply,
      messageId: string,
      of: "reply" | "letter",
      versions: DraftVersions | undefined,
    ): boolean => {
      const body = versions?.shown === "yours" ? versions.yours : draft;
      if (of === "letter") {
        onComposeFields({
          ...composeRef.current,
          body: body.text,
          html: body.html,
          aiDraft: body.aiDraft,
          draftVersions: versions,
        });
        return true;
      }
      const row = laneRowOf(messageId) ?? readReplyMeta(messageId, scope).row?.id;
      if (
        engine.messageIsGone(messageId) ||
        (row && (endedElsewhereOf(messageId, row) || engine.store.isTombstoned?.("draft", row)))
      ) {
        draftReply?.forget(messageId);
        return false;
      }
      // A purchase that was still running when the person opened another reply keeps its result in
      // the original lane. The active editor must not be replaced by a late answer.
      if (draftReply?.phase === "running" && replyToRef.current !== messageId) {
        if (writeReplyDraft(messageId, body, scope, versions)) clearLegacyReplyVersions(messageId);
        return false;
      }
      return placeDraft(messageId, body, versions);
    },
  );

  const draftPurchaseRow = useStableCallback(
    (id: string) => laneRowOf(id) ?? readReplyMeta(id, scope).row?.id ?? null,
  );
  const draftPurchaseActive = useStableCallback(
    (id: string) =>
      replyToRef.current === id && replyModeRef.current === "reply" && !engine.messageIsGone(id),
  );
  const draftReply = useDraftReply({
    onDraft,
    owner: scope,
    wire: draftReplyWire,
    t,
    workingBody,
    recovery: {
      store: engine.store,
      activeReply: replyMode === "reply" ? replyTo : null,
      rowOf: draftPurchaseRow,
      isActive: draftPurchaseActive,
    },
  });
  const restoreLocalReplyVersions = useStableCallback((lane: string, body: RichValue) => {
    if (draftReply === null || draftReply.own.has(lane)) return;
    // Only a door that drafts from the person's words could take a landed draft for them.
    const landed = draftReply.fromText === "none" ? undefined : readLandedDraft(lane, scope);
    const versions = readReplyVersions(lane, scope) ?? landed;
    const selected = versions?.[versions.shown];
    if (versions && selected?.text === body.text && selected.html === body.html) {
      draftReply.keep({ ...versions, messageId: lane });
    }
  });

  const draftReplyChrome = useMemo(
    () => (draftReply === null ? null : { control: draftReply }),
    [draftReply],
  );

  /**
   * Sending. The state machine, retry driver and triage clear live in `mail-send.ts`; this only
   * says what "settled" means to the shell. For a reply: close the editor only if it is still
   * open on that same message — a retry's confirmation can arrive after the user moved on, and
   * closing then would discard a different half-written reply. For a compose: empty the form
   * (the localStorage half is cleared by the send machine itself). A Reply Run step is
   * discharged HERE and only here: the press only sends, `settle` calls this on a confirmation
   * and nothing else, so a step is left behind only by a reply that exists — two discharge
   * rules is how a FAILED send still clears the debt.
   */
  /**
   * The autosave hook's endings, through refs — not decoration:
   * `onSendSettled` and `discardDraft` are declared here and
   * `useComposeAutosave` is called two hundred lines below (it needs the
   * resolved From options). Naming `autosave` directly in a callback body
   * is a temporal-dead-zone reference TypeScript accepts inside a closure
   * but cannot join a dependency array. The refs are assigned once the hook
   * exists (`attachments.ts`'s shape). `settleComposeRef` is invariant T's
   * one function — every ending of a bound compose goes through it.
   */
  const settleComposeRef = useRef<(fate: ComposeFate) => void>(() => {});
  const releaseDraftIdRef = useRef<string | null>(null);
  const releaseBindingRef = useRef<() => void>(() => {});
  const composeNotSentRef = useRef<() => void>(() => {});
  /**
   * WHICH DRAFT ROW SEEDED WHICH REPLY EDITOR — `message id → draft id`, written by `openDraft`
   * when a reply draft opens in its message's own inline editor. The lane takes that row and the
   * send goes from it; should a send go without it (the row held at the press), the seeded row
   * would survive the delivery as a phantom draft — the sent message sitting in Drafts under
   * "haven't sent", reopenable with Send live. Entries leave when the send settles (discarded
   * below unless it was the row sent) or when the row is discarded from the Drafts list.
   */
  const replySeedDrafts = useRef(new Map<string, string>());
  /**
   * THE ROW A REFUSED REPLY LEFT, per lane (`message id`, or `fwd:<id>`) — the compose lane's
   * `refusedWithRow`, for the lane that held no row when it sent. The lane's next press sends
   * THAT row, so one message stays one draft. `seen` is whether the mirror has listed it: a row
   * taken before the drain is still the row, and one the mirror listed and then lost is gone.
   */
  const replyRows = useRef(new Map<string, { row: string; seen: boolean; rev?: string }>());
  /**
   * WHICH DRAFT A LANE'S PRESS WENT WITH — its row and the row that seeded its editor, as they stood
   * at the press. A settlement arriving after another reply draft was opened into the same dock (from
   * Drafts, or the account's row) is not about that draft, and its seed and row are not the
   * settlement's to discard or forget — see `onSendSettled`.
   */
  const pressRows = useRef(new Map<string, { row: string | null; seed: string | null }>());
  /**
   * THE SEED LEAVES once the message has a row of its own — a confirmed send's, or the row a
   * refused send left — and never when it IS that row (`keep`): that one holds the message.
   */
  const dropReplySeed = useStableCallback((key: string, keep: string | null | undefined) => {
    const seeded = replySeedDrafts.current.get(key);
    if (!seeded || seeded === keep) return;
    replySeedDrafts.current.delete(key);
    void engine.mutate({ kind: "draft_discard", draftId: seeded }, { background: true });
    writeReplyMeta(`draft:${seeded}`, {}, scope); // the phantom row's block state dies with it
  });
  /*
   * The compose recovery is gone, and its absence is the fix. `recoverySeed`
   * seeded an `unverified` or stranded `sending` draft's text into a FRESH
   * row — exactly what invariant S(2) forbids: a message whose first send
   * may already be delivered, re-sent under a key the server cannot
   * recognise. Such a row is PARKED now (`holdOf` parks every non-`draft`
   * status), so the branch cannot be entered and the ref and its clears are
   * removed rather than left as a dead arm. Instead: the row is listed in
   * Drafts with the warning, and Try again replays the ORIGINAL key — the one repeat the server can recognise.
   */

  /**
   * The reply that most recently settled, handed to `OhboxView` for the animate-to-Earlier gesture
   * — the Ohbox's one deliberate mid-session move: the answered row slides to "Earlier" and is
   * marked read. Set only for a reply: a compose answers nothing and moves no row out of "New for
   * you".
   */
  const [replyDone, setReplyDone] = useState<OhboxReplyDone | null>(null);

  const onSendSettled = useStableCallback((key: string, m: MailSendMutation, aboutThisCompose: boolean) => {
    // Delivered: nothing is owed back to a door any more.
    handedPress.current.delete(key);
    outgoingSent(key);
    if (key === COMPOSE_SEND_KEY) {
      // A delivered letter ends its purchase. Closing the editor has its own path for keeping a proposal.
      if (aboutThisCompose && draftReply?.messageId === NEW_LETTER) draftReply.cancel();
      /* Invariant T(b), and this is the one implementation of it: the live
         confirmed path and the reload path both call `settleCompose` now
         (they used to clear the compose in different statements and
         drifted — a delivered message sat in the composer). It RELEASES
         when the send used the row and DISCARDS when it did not
         (`autosave.settled`'s judgement): deleting a row the send used
         would destroy the account's record of an outgoing mail, while a
         send pressed before the first save made its own row. The surface
         half — emptying the form, arriving at the list — is `onCleared`. */
      settleComposeRef.current({
        kind: "sentByMirror",
        rowId: m.draftId ?? null,
        toList: m.sendAt ? "drafts" : "ohbox",
        /* WHETHER THIS SETTLEMENT IS ABOUT THE MESSAGE ON SCREEN, carried from the press — see
           `useMailSend`'s `sentFor`. Without it this arm acts on whatever compose is open, and
           the person watches the draft they are writing lose its row and its text because an
           unrelated send finished. */
        aboutThisCompose,
      });
      /**
       * And the message is sent, so the compose is over. It used to stay on screen after a
       * confirmed send — an emptied form and a toast, the reader wondering whether to press
       * Send again. Navigate on the CONFIRMATION, not the press: by then the engine has
       * materialised the optimistic Sent copy from the server's `{status:"sent"}` answer, so
       * the Ohbox this lands on already holds the message ("Earlier" ranks a sent message by
       * its send time). A failed send never reaches here — the compose stays put with its text.
       * The selection clears too: arriving with an earlier visit's message open would put a
       * stranger's mail in the reading column.
       */
      return;
    }
    /**
     * AN INLINE FORWARD SETTLED — close the dock and nothing else. A forward is NOT an answer:
     * it marks nothing read, discharges no triage debt (`settle`'s discharge lives in the
     * reply branch), and hands the Ohbox no `replyDone` gesture — forwarding a message to a
     * colleague is not being done with it. The scratch note is already cleared by `settle`
     * (the lane doubles as the suffix).
     */
    /* THE LANE HOLDS ANOTHER DRAFT NOW: one was opened into this dock since the press (another seed
       or row is bound). Everything below that judges the lane's rows or closes its editor would act on
       that draft — the seed's discard deleted its row — so none of it runs; what the delivery itself
       means (the answered message, the Reply Run) still does. Only a binding counts: the lane's own
       row leaving Drafts (the send's `sending` flip, drained mid-flight) binds nothing. */
    const atPress = pressRows.current.get(key);
    pressRows.current.delete(key);
    const other = (now: string | null | undefined, then: string | null): boolean =>
      now != null && now !== then;
    const moved =
      atPress !== undefined &&
      (other(replySeedDrafts.current.get(key), atPress.seed) ||
        other(replyRows.current.get(key)?.row, atPress.row));
    // The lane's row was the one sent; nothing is left to send from.
    if (!moved) replyRows.current.delete(key);
    if (key.startsWith("fwd:")) {
      const forwarded = key.slice(4);
      if (!moved) {
        // The forward went: its row is spent, a create of it still waiting is a copy, the next forward a new one.
        replyAutosave.settled(key, m.draftId ?? null);
        replyAutosave.forget(key);
        dropPriorRow(key, m.draftId ?? null);
      }
      // Close ONLY the editor this settlement is about: a late forward confirmation must not
      // take down a REPLY the user has since opened on the same message.
      if (!moved) setReplyTo((cur) => (cur === forwarded && replyModeRef.current === "forward" ? null : cur));
      return;
    }
    if (!moved) {
      // A reply seeded from a draft row settled: the row's message has been delivered (the send
      // wrote its own row), so the seed is a phantom draft now — see `replySeedDrafts`.
      dropReplySeed(key, m.draftId);
      replyAutosave.settled(key, m.draftId ?? null);
      replyAutosave.forget(key);
      dropPriorRow(key, m.draftId ?? null);
    }
    // A reply settled. `key` is the answered message's id (`sendKeyOf`), which is exactly the row
    // that should move from "New for you" to "Earlier" — so hand it to the Ohbox for the gesture.
    if (!m.sendAt) setReplyDone({ messageId: key, at: new Date().toISOString() });
    // The mirror-image of the fwd: guard above: a late REPLY confirmation must not close a
    // FORWARD newly opened on the same message.
    if (!moved) {
      setReplyTo((cur) => (cur === key && replyModeRef.current === "reply" ? null : cur));
      // A response arriving after delivery must leave this reply closed.
      if (draftReply?.messageId === key) draftReply.cancel();
      draftReply?.forget(key);
    }

    /**
     * Guarded on the item the run is STANDING ON, not on "a run is open". A confirmation can arrive from a flush
     * minutes after the press — by which time the user may have skipped past that message, or closed the run and
     * started a second one over a fresh snapshot of a pile that has moved. Advancing on the key alone would step over
     * a message nobody answered, which is the same lie in a rarer form. A late confirmation for a message the run is
     * no longer on still discharges the debt (`settle` does that), and simply does not move a cursor that has gone
     * elsewhere. `fr` is closed over rather than read from a ref because `useMailSend` re-points `settledRef` on
     * every render, so what runs here is always the latest committed run.
     */
    if (m.sendAt) return;
    const item = fr ? fr.items[fr.step] : undefined;
    if (!fr || !item || item.messageId !== key) return;
    setFrDone((s) => new Set(s).add(key));
    // The typed text is spent. `settle` has already removed the `localStorage` half.
    setFrValues((vals) => {
      if (!(key in vals)) return vals;
      const { [key]: _delivered, ...rest } = vals;
      return rest;
    });
    setFr({ ...fr, step: fr.step + 1 });
  });
  /*
   * SEND + DONE: the INTENT a press earned rides the SEND ITSELF, on its outbox row, and comes back
   * on its confirmation (`OutcomeDetail.andDone`) — a later boot's replay included. The release
   * and its Undo are read when it comes back (`releaseSendAndDone`), from the Ohbox as it is then.
   */

  /**
   * A LANE TAKES THE ROW ITS REFUSED SEND LEFT, when it holds none. The row the editor was seeded
   * from is that message's older copy, and it leaves as it does when the reply confirms.
   */
  const takeLaneRow = useStableCallback((lane: string, rowId: string) => {
    if (laneRowOf(lane) !== null) return;
    replyRows.current.set(lane, { row: rowId, seen: false });
    replyAutosave.rebind(lane);
    dropReplySeed(lane, rowId);
  });
  /** …and the row a WITHDRAWN send named or made, unless the lane holds it already. */
  const takeWithdrawnRow = useStableCallback((lane: string, rowId: string) => {
    if (replyRows.current.get(lane)?.row !== rowId) takeLaneRow(lane, rowId);
  });
  /** The lane's row while the hold leaves it free to send from; forgotten once the mirror loses it. */
  const laneRowOf = useStableCallback((lane: string): string | null => {
    const held = replyRows.current.get(lane);
    if (held === undefined) return null;
    // The listed drafts lag the mirror by a render: a row just taken is in the mirror first.
    if (drafts.some((x) => x.id === held.row)) held.seen = true;
    else if (held.seen && engine.read().get<EngineDraft>("draft", held.row) === undefined) {
      replyRows.current.delete(lane);
      return null;
    }
    return holdOf(engine, { lane, draftId: held.row, session: null }, scope).kind === "free"
      ? held.row
      : null;
  });

  /**
   * THE ROW A LANE STORED BEFORE A DOOR BOUND ITS OWN CREATE'S ROW: the same message's older copy. It goes
   * once the send from the bound row is confirmed, and only while it holds what this tab last wrote.
   */
  const priorRows = useRef(new Map<string, { id: string; holds: string | undefined; from: string }>());
  const dropPriorRow = useStableCallback((lane: string, sentRow: string | null) => {
    const prior = priorRows.current.get(lane);
    priorRows.current.delete(lane);
    if (prior === undefined || sentRow !== prior.from) return;
    const d = engine.store?.get<EngineDraft>("draft", prior.id);
    if (
      typeof d?.body !== "string" ||
      !replyContentMatches(prior.holds, { text: d.body, html: d.html ?? "" }, d.replyAlternate, true)
    )
      return;
    // `holdOf` parks every row past `draft`, so a free row is an ordinary draft.
    if (holdOf(engine, { lane, draftId: prior.id, session: null }, scope).kind !== "free") return;
    dropCopy(engine, lane, prior.id, sentRow, scope);
  });
  /** Lanes whose account row could not be read at the open: nothing writes for them. */
  const unreadableRows = useRef(new Set<string>());
  /** The account's reply row for a message — the newest one still a draft and free to write. */
  const accountReplyRow = useStableCallback((lane: string, under?: EngineMessage): EngineDraft | null => {
    const fwd = lane.startsWith("fwd:") ? lane.slice("fwd:".length) : null;
    const original = fwd !== null ? (under ?? reader.get<EngineMessage>("message", fwd) ?? null) : null;
    const bound = under === undefined ? null : laneRowOf(lane);
    let best: EngineDraft | null = null;
    for (const d of drafts) {
      if (d.invitationReply) continue;
      // `holdOf` parks every row past `draft`, so a free row is an ordinary draft.
      if (
        fwd === null
          ? d.inReplyToMessageId !== lane
          : d.forwardOfMessageId !== fwd || d.inReplyToMessageId != null
      )
        continue;
      if (
        composeRowWaits(engine, d.id) ||
        holdOf(engine, { lane, draftId: d.id, session: null }, scope).kind !== "free"
      )
        continue;
      // A manual Reply can keep its local create separate from the account's row.
      // A reader opening a saved draft can adopt either through the Drafts door.
      if (under === undefined && replyAutosave.ownsRow(lane, d.id)) continue;
      // The dock sends the derived subject and no other: a forward retitled in the composer, or held there, stays there.
      if (
        fwd !== null &&
        (original === null ||
          d.subject !== forwardSubject(original.subject) ||
          releaseDraftIdRef.current === d.id ||
          readComposeRow(scope) === d.id)
      )
        continue;
      // Or by its create, still waiting.
      const h = fwd !== null ? handleOf(engine, d) : null;
      if (h?.kind === "create" && autosave.holdsCreate(h.key)) continue;
      if (d.id === bound) return d;
      if (best === null || d.updatedAt > best.updatedAt) best = d;
    }
    return best;
  });
  const bindAdoptedReplyRow = (
    lane: string,
    d: EngineDraft,
    handle: ReturnType<typeof handleOf>,
    meta: ReturnType<typeof readReplyMeta>,
    fields: Parameters<typeof replyAutosave.awaits>[2],
    ours: boolean,
  ) => {
    const create = handle.kind === "create" ? handle.key : null;
    const id = handle.kind === "row" ? handle.id : d.id;
    const own = create === null && replyAutosave.ownsRow(lane, id);
    if (own) {
      // The row a create of this lane made is taken, never rebound past.
      replyAutosave.takeOwn(lane, id);
      const was = meta.row;
      if (was !== undefined && was.id !== id && was.made === true) {
        if (twins(accountSigOf(engine, was.id), accountSigOf(engine, id)))
          dropCopy(engine, lane, was.id, null, scope);
        else priorRows.current.set(lane, { id: was.id, holds: was.holds, from: id });
      }
    }
    // The version the lane's words are based on: the row's as this door reads it.
    const rev = (handle.kind === "row" ? handle.revision : null) ?? d.contentRevision ?? undefined;
    if (create === null) {
      // The row the lane last stored is the same message: its creates still waiting stay its own.
      if (!own && replyRows.current.get(lane)?.row !== id && meta.row?.id !== id) replyAutosave.rebind(lane);
      replyRows.current.set(lane, { row: id, seen: true, ...(rev ? { rev } : {}) });
    } else if (!ours) {
      replyRows.current.delete(lane);
      replyAutosave.awaits(lane, create, fields);
    }
    return { own, rev };
  };
  /** Reply all on a letter of one's own takes the people of the letter it answered too. */
  const answeredBy = (parent: EngineMessage | null, all: boolean) =>
    all && parent !== null ? answeredBefore(engine.read(), parent, ownAddresses) : null;
  const adoptRowAudience = (
    lane: string,
    d: EngineDraft,
    parent: EngineMessage | null,
    all: boolean,
    forward: boolean,
    holds: boolean,
    picked: string | null,
  ): void => {
    const plan = replyEnvelopePlan(parent, ownAddresses, all, null, answeredBy(parent, all));
    const who = (xs: readonly EmailAddress[]): string => xs.map((a) => a.address.toLowerCase()).join(",");
    // Comparison only chooses the presentation. Even a matching row owns its actual addresses.
    const edited =
      forward ||
      !d.to.length ||
      d.bcc.length > 0 ||
      (parent !== null && (who(d.to) !== who(plan.to ?? [parent.from]) || who(d.cc) !== who(plan.cc ?? [])));
    adoptedEdits.current = {
      lane,
      envelope: edited ? draftRecipientLines(d) : null,
      // A row opened WITH SAVED WORDS keeps the people they were written to: the words are the
      // person's own and the audience stands with them, whatever the letter names next. An empty
      // row stays a proposal, worked out again as the facts land — a late Reply-To still finds it.
      people: !edited && holds ? { to: d.to, cc: d.cc } : undefined,
      fromId: picked,
    };
  };
  /** A mailbox that is not the one the letter came to stands as picked. */
  const pickedFor = (mailboxId: string, parent: EngineMessage | null): string | null =>
    parent !== null && mailboxId !== parent.mailboxId ? mailboxId : null;
  /** Notes that name the row's mailbox know whether it was picked or only stood in for one that is switched off. */
  const rowPicked = (d: EngineDraft, parent: EngineMessage | null, noted?: LaneEnvelope): string | null =>
    noted?.mailboxId === d.mailboxId && noted.picked !== undefined
      ? noted.picked
      : pickedFor(d.mailboxId, parent);
  /** The people and the sender this lane's words were written under, as the editor showed them. */
  const adoptLaneEnvelope = (
    lane: string,
    envelope: LaneEnvelope,
    envelopeText: ReplyEditorMeta["envelopeText"],
    parent: EngineMessage | null,
    mode: "reply" | "forward",
  ): void => {
    adoptedEdits.current = {
      lane,
      people: { to: envelope.to, cc: envelope.cc },
      envelope:
        mode === "forward"
          ? (envelopeText ?? draftRecipientLines(envelope))
          : localReplyEdit(envelope, envelopeText),
      fromId: envelope.picked === undefined ? pickedFor(envelope.mailboxId, parent) : envelope.picked,
    };
  };
  /**
   * The audience a taken row leaves: the row's own, or the people and the sender this device chose
   * for the lane's words (`chosenHere`). Either way the lane marker drops, so the open's next render
   * re-derives what the editor shows.
   */
  const settleLaneAudience = (
    lane: string,
    d: EngineDraft,
    parent: EngineMessage | null,
    all: boolean,
    forward: boolean,
    chosenHere: boolean,
    meta: ReplyEditorMeta,
    holds: boolean,
    fromRow: string | null,
  ): void => {
    // A new row opened on the same parent must replace the previous editor's audience too.
    if (chosenHere && meta.envelope) {
      // Notes of an earlier version do not say whether a mailbox was picked: there the draft's tells.
      const { picked = fromRow } = meta.envelope;
      const left = { ...meta.envelope, picked };
      adoptLaneEnvelope(lane, left, meta.envelopeText, parent, forward ? "forward" : "reply");
    } else adoptRowAudience(lane, d, parent, all, forward, holds, fromRow);
    const memory = draftFrame.current?.undoFiles;
    if (adoptedEdits.current?.lane === lane) {
      adoptedEdits.current.attachments = engine.draftFilesPassed?.(d.id)
        ? undefined
        : (memory?.get(d.id) ?? engine.recoveredDraftFiles?.(d.id));
      memory?.delete(d.id);
    }
    setAudienceLane(null);
  };
  const keepsReaderScratch = (
    lane: string,
    scratch: RichValue | null,
    rowBody: RichValue,
    named: ReplyEditorMeta["row"],
  ): scratch is RichValue =>
    scratch !== null &&
    !sameReplyWords(scratch, rowBody) &&
    laneWordsAfterRow(named ?? {}, scratch, readReplyVersions(lane, scope)) !== "spent";

  /**
   * The people the lane's stored words carry, beside the row's: a different To, Cc or Bcc — or a
   * line the editor left unfinished — counts like words that differ. A lane holding no envelope has
   * no saved audience: the row's stands as the only opinion there.
   */
  const otherPeople = (d: EngineDraft, meta: ReplyEditorMeta): boolean => {
    const mine = meta.envelope;
    if (mine === undefined) return false;
    if (meta.envelopeText !== undefined && unfinishedRecipients(meta.envelopeText) !== undefined) return true;
    const who = (xs: readonly EmailAddress[]): string => xs.map((a) => a.address.toLowerCase()).join(",");
    return who(d.to) !== who(mine.to) || who(d.cc) !== who(mine.cc) || who(d.bcc) !== who(mine.bcc);
  };

  /**
   * THE LANE TAKES THE ROW, and the editor its text: the row's, unless this browser holds typing the
   * row has not had yet (it last wrote this row, which has not moved since). Typing this browser never
   * saved beside a row written elsewhere writes over neither: it opens as its own reply. `scratch`
   * null is an explicit open of the row. The audience, sender and subject live on the row only.
   */
  const adoptReplyRow = useStableCallback(
    (lane: string, d: EngineDraft, text: string, { scratch, all, fromReader }: ReplyAdoption) => {
      const meta = readReplyMeta(lane, scope);
      replyAutosave.restore(lane);
      const handle = handleOf(engine, d);
      const create = handle.kind === "create" ? handle.key : null;
      const id = handle.kind === "row" ? handle.id : d.id;
      const ours =
        create === null
          ? meta.row?.id === id || replyAutosave.ownsRow(lane, id)
          : replyAutosave.owns(lane, create);
      const sameRow = create === null && meta.row?.id === id;
      const moved =
        sameRow &&
        (meta.row?.rev && d.contentRevision
          ? meta.row.rev !== d.contentRevision
          : meta.row?.at !== d.updatedAt);
      // A door into the reply the lane already holds keeps the lane's newest words, never the row's older ones.
      const shown = scratch ?? (ours && !moved ? readReplyDraft(lane, scope) : null);
      const rowBody = openedWords(d, { body: text, html: d.html });
      // Reading can encounter a newer row before this browser's own edits have been saved.
      if (fromReader && (!ours || moved) && keepsReaderScratch(lane, scratch, rowBody, meta.row)) {
        if (moved) replyChanged(lane, id);
        restoreLocalReplyVersions(lane, scratch);
        return { body: scratch, adopted: false };
      }
      const saved = versionsOf(d.replyAlternate, rowBody);
      const scratchVersions =
        !moved && (ours || meta.row === undefined) ? readReplyVersions(lane, scope) : undefined;
      const matchingProposal =
        !ours &&
        shown !== null &&
        shown.text.trim() === rowBody.text.trim() &&
        scratchVersions !== undefined &&
        sameRich(shown, scratchVersions[scratchVersions.shown]);
      const local = ours
        ? scratchVersions
        : matchingProposal
          ? saved
            ? keepReplyVersions(scratchVersions, saved)
            : scratchVersions
          : undefined;
      const rowWins = shown === null || (isRichEmpty(shown) && !local) || moved;
      // Equal words alone do not make one reply: other people keep the local reply its own.
      if (!rowWins && !ours && (shown!.text.trim() !== rowBody.text.trim() || otherPeople(d, meta))) {
        restoreLocalReplyVersions(lane, shown!);
        return { body: shown!, adopted: false };
      }
      if (rowWins) replyAutosave.opened(lane);
      // The row's own markup seeds the editor and the baseline: a reply opened plain from a formatted
      // row could not be saved or sent.
      // A forward's lane names its original after `fwd:`; its row carries the original and the kept files.
      const forward = lane.startsWith("fwd:");
      const parentId = forward ? lane.slice("fwd:".length) : lane;
      const fields = adoptedFields(d, rowBody, forward ? parentId : null);
      if ((!ours || moved) && (d.attachmentNames !== undefined || meta.row !== undefined)) {
        keepReplyFileNames(lane, d.attachmentNames ?? []);
      }
      const { own, rev } = bindAdoptedReplyRow(lane, d, handle, meta, fields, ours);
      const parent = inlineOriginal(parentId);
      const derived = parent ? replySubject(parent.subject) : d.subject;
      // A forward's subject is the derived one (`accountReplyRow` adopts no other): nothing to keep.
      const subject = forward
        ? undefined
        : rowWins || meta.subject === undefined
          ? d.subject !== derived
            ? d.subject
            : undefined
          : meta.subject;
      const at = engine.read().get<EngineDraft>("draft", id)?.updatedAt ?? d.updatedAt;
      const body = rowWins ? rowBody : local ? local[local.shown] : shown!;
      // What was chosen for a forward's words as they stand is newer than the row. Else the row's people are shown.
      const chosenHere = forward
        ? ours && !moved && meta.by?.words === replyContentMarker(readReplyDraft(lane, scope))
        : ours && !rowWins;
      const { mailboxId, to, cc, bcc } = d;
      const picked = rowPicked(d, parent, ours && !moved ? meta.envelope : undefined);
      const people = { mailboxId, picked, subject: d.subject, to, cc, bcc };
      writeReplyMeta(
        lane,
        {
          ...readReplyMeta(lane, scope),
          ...(forward && !chosenHere
            ? { envelope: people, envelopeText: undefined, by: writtenHere(body) }
            : {}),
          subject,
          // A seal this opening could not undo: no block is offered over the words it stays in.
          sig: rowWins ? rowBody.sig : meta.sig,
          // The row's kept files when its words are shown: the row is what another device chose last.
          ...(forward && rowWins ? { forwardParts: d.forwardParts ?? undefined } : {}),
          row:
            create === null
              ? {
                  id,
                  at,
                  holds: replyContentMarker(rowBody, d.replyAlternate),
                  ...(own || (meta.row?.id === id && meta.row.made) ? { made: true as const } : {}),
                  ...(rev ? { rev } : {}),
                }
              : undefined,
        },
        scope,
      );
      settleLaneAudience(lane, d, parent, all, forward, chosenHere, meta, !isRichEmpty(rowBody), picked);
      if (forward) {
        if (rowWins) writeReplyDraft(lane, body, scope);
      } else {
        // An unsaved switch carries its own selection and alternate. The row's selection
        // only describes the row's body, even when both tabs hold the same row revision.
        const versions = rowWins ? saved : (local ?? saved);
        if (!sameRow || moved) draftReply?.forget(lane);
        if (versions) draftReply?.keep({ ...versions, messageId: lane });
        if ((versions || rowWins) && writeReplyDraft(lane, body, scope, versions))
          clearLegacyReplyVersions(lane);
        if (!versions) restoreLocalReplyVersions(lane, body);
      }
      if (rowWins || shown!.text.trim() === rowBody.text.trim()) {
        replyAutosave.baseline(lane, fields);
      }
      return { body, adopted: true };
    },
  );

  /**
   * THE SEND MACHINE'S ANSWER, and for Send + Done the release of the intent it carries. `accepted`
   * is the engine's confirmation and nothing weaker: without it nothing is dispatched. `true` is a
   * release made — the shell has spoken for this send, and `settle` neither discharges the reply's
   * debt nor raises "Reply sent." over it. One press, one sentence.
   */
  /**
   * ROWS AN UNSHOWN ENDING LEFT, with the line it said: the Drafts list says it on the row until the
   * message is sent or discarded, and the row with it leaves the list. Opening it is not sending it.
   * The toast can be replaced or missed; this cannot.
   */
  const [saidNotSentRows, setNotSentRows] = useState<ReadonlyMap<string, string>>(() => new Map());
  /**
   * The composer holds a message other than this row, with something in it worth keeping: not one
   * whose own send is carrying its words now (it waits read-only, and its send and row keep them).
   */
  const composerHoldsOther = useStableCallback(
    (rowId: string): boolean =>
      autosave.draftId !== rowId &&
      reopenWouldOverwrite(composeRef.current, EMPTY_COMPOSE) &&
      !(
        mailSend.pressHere(COMPOSE_SEND_KEY) &&
        SEND_IN_FLIGHT_PHASES.has(mailSend.stateOf(COMPOSE_SEND_KEY).phase)
      ),
  );
  /**
   * WHERE AN UNSHOWN ENDING'S OPEN GOES; `false` when nothing opened. A reply or forward opens its own
   * editor, which holds the words the press sent (the row can hold older ones when the save was
   * refused); the row only when that editor holds nothing. A letter opens by the row its refusal
   * left, with its own press's files (`m`): the composer stands for it only while it holds that row.
   * Never into the composer over a different message being written.
   */
  const openNotSent = useStableCallback(
    (lane: string, left: RefusedRow | undefined, m?: MailSendMutation, live = false): boolean => {
      const handedRow = handedPress.current.get(lane)?.row;
      const rowId = left?.rowId ?? (lane === COMPOSE_SEND_KEY && handedRow === m?.draftId ? handedRow : null);
      const row = rowId == null ? undefined : drafts.find((d) => d.id === rowId);
      const blocked = (): boolean => {
        if (row === undefined || !composerHoldsOther(row.id)) return false;
        toast(t("compose.notSentOpenBlocked"));
        return true;
      };
      if (lane === COMPOSE_SEND_KEY) {
        /* A SEND STILL ON ITS WAY opens its own letter: the composer while it holds it, else the row
         the press went from, with its files. Never the next letter under the first one's line. */
        if (live) {
          if (mailSend.pressHere(COMPOSE_SEND_KEY)) {
            go("compose");
            return true;
          }
          const own = m?.draftId == null ? undefined : drafts.find((d) => d.id === m.draftId);
          if (own === undefined) {
            go("drafts");
            return true;
          }
          openDraft(own, m?.attachments);
          return true;
        }
        if (!draftsAvailable && left !== undefined && row === undefined && autosave.draftId !== left.rowId) {
          toast(t("drafts.bodyUnavailable"));
          return false;
        }
        if (row === undefined || autosave.draftId === row.id) {
          go("compose");
          return true;
        }
        if (blocked()) return false;
        openDraft(row, m?.attachments);
        return true;
      }
      const forward = lane.startsWith(inlineForwardKey(""));
      const id = forward ? lane.slice(inlineForwardKey("").length) : lane;
      const parent = reader.get<EngineMessage>("message", id);
      if (parent && (forward || row === undefined || !isRichEmpty(readReplyDraft(lane, scope)))) {
        // A dock closed at the hand-off gets its audience, files and From back as it opens (`pressBackOf`).
        if (forward) openForward(id);
        else openReply(id);
        openWithReply(parent);
        return true;
      }
      if (row === undefined) return false;
      // `openDraft` takes the composer for a row whose parent is not here.
      if (replyParentOf(row) === null && blocked()) return false;
      openDraft(row);
      return true;
    },
  );
  /** Endings held while the window is hidden, all said at the next visible edge. */
  const heldEndings = useRef<UnshownEnding[]>([]);
  /**
   * What the standing notice covers, so a second ending widens it rather than replacing it. `own`:
   * it says one ending's own line ({@link keptNotSent}), which no count replaces while it stands. `rows`:
   * every row the standing report says, so a widening report takes them into its own stand and lets all
   * of them go when it is over.
   */
  const lastSaid = useRef<{
    at: number;
    lanes: ReadonlySet<string>;
    rows: readonly string[];
    own: boolean;
  } | null>(null);
  const onVisibleRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      heldEndings.current = [];
      if (onVisibleRef.current) document.removeEventListener("visibilitychange", onVisibleRef.current);
    },
    [],
  );
  /** One ending's own line, with the way back to its lane. */
  const sayEnding = useStableCallback(({ lane, ended, left }: UnshownEnding) => {
    const line = sendLine(ended, false);
    if (line === null) return;
    const scope = lane === COMPOSE_SEND_KEY ? "compose" : "reply";
    toast(t(`${scope}.${line.key}`, words.sendLineValues()), {
      action: t(`${scope}.notSentOpen`),
      onAction: () => {
        lastSaid.current = null;
        openNotSent(lane, left);
      },
      duration: NOT_SENT_TOAST_MS,
      // While the report stands the draft's own note yields: one refusal is not said twice at once.
      ...(left === undefined ? {} : { whileStanding: () => mailSend.reportSays([left.rowId]) }),
    });
  });
  const sayEndings = useStableCallback((list: readonly UnshownEnding[]) => {
    if (list.length === 0) return;
    const now = Date.now();
    const standing =
      lastSaid.current !== null && now - lastSaid.current.at < NOT_SENT_TOAST_MS ? lastSaid.current : null;
    /* AN ENDING THE COUNT MAY NOT NAME SAYS ITS OWN LINE, and its instruction outranks the count: an
       unverified send may have been delivered, a duplicate's first copy went or is going, and a refusal
       that named no row left nothing in Drafts. The latest such ending takes the notice; the kept ones
       beside it carry their line on their Drafts rows (`notSentRows`). */
    const own = [...list].reverse().find((e) => !keptNotSent(e));
    if (own !== undefined) {
      lastSaid.current = {
        at: now,
        lanes: new Set([own.lane]),
        rows: own.left === undefined ? [] : [own.left.rowId],
        own: true,
      };
      sayEnding(own);
      return;
    }
    // A standing ending's own line is not replaced by a count, nor widened into one.
    if (standing?.own === true) return;
    const lanes = new Set([...(standing?.lanes ?? []), ...list.map((e) => e.lane)]);
    if (lanes.size > 1) {
      /* The count says them for its stand, the rows the report that stands on already took over beside
         the new ones, so its own stand lets every one of them go when it is over. */
      const rows = [
        ...new Set([
          ...(standing?.rows ?? []),
          ...list.flatMap((e) => (e.left === undefined ? [] : [e.left.rowId])),
        ]),
      ];
      lastSaid.current = { at: now, lanes, rows, own: false };
      toast(t("compose.notSentMany", { count: lanes.size }), {
        action: t("compose.notSentOpen"),
        onAction: () => {
          lastSaid.current = null;
          if (draftsAvailable) {
            go("drafts");
            return;
          }
          // Without Drafts the way back is the notice slot's own Open on the last row; the report is over.
          const latest = list[list.length - 1]!;
          openNotSent(latest.lane, latest.left);
        },
        duration: NOT_SENT_TOAST_MS,
        whileStanding: () => mailSend.reportSays(rows),
      });
      return;
    }
    const last = list[list.length - 1]!;
    lastSaid.current = {
      at: now,
      lanes,
      rows: last.left === undefined ? [] : [last.left.rowId],
      own: false,
    };
    sayEnding(last);
  });
  /**
   * A SEND THAT ENDED WITHOUT DELIVERY WHILE NO SURFACE SHOWED ITS LANE: the line its editor would
   * say, as a toast with the way back, and on its Drafts row until it is sent or discarded. Without it a reply
   * pressed and left said nothing at all.
   */
  const markNotSentRow = useStableCallback((lane: string, ended: SendState, left: RefusedRow | undefined) => {
    const line = sendLine(ended, false);
    if (line === null || left === undefined) return;
    const said = t(`${lane === COMPOSE_SEND_KEY ? "compose" : "reply"}.${line.key}`, words.sendLineValues());
    setNotSentRows((was) => new Map(was).set(left.rowId, said));
  });
  const sayUnshownEnding = useStableCallback(
    (lane: string, ended: SendState, left: RefusedRow | undefined) => {
      const line = sendLine(ended, false);
      if (line === null) return;
      const scope = lane === COMPOSE_SEND_KEY ? "compose" : "reply";
      if (left !== undefined) {
        const said = t(`${scope}.${line.key}`, words.sendLineValues());
        setNotSentRows((was) => new Map(was).set(left.rowId, said));
      }
      if (!documentHidden()) {
        sayEndings([{ lane, ended, left }]);
        return;
      }
      heldEndings.current.push({ lane, ended, left });
      if (onVisibleRef.current !== null) return;
      const onVisible = (): void => {
        if (documentHidden()) return;
        document.removeEventListener("visibilitychange", onVisible);
        onVisibleRef.current = null;
        const held = heldEndings.current;
        heldEndings.current = [];
        sayEndings(held);
      };
      onVisibleRef.current = onVisible;
      document.addEventListener("visibilitychange", onVisible);
    },
  );

  const onSendOutcome = useStableCallback(
    (
      key: string,
      m: MailSendMutation,
      accepted: boolean,
      phase?: SendPhase,
      detail?: OutcomeDetail,
    ): boolean => {
      /* A COMPOSE SAVE REFUSED BECAUSE THE ROW MOVED ELSEWHERE: that row is the other version's, so it
       is neither marked not sent nor taken; the composer forks and says so once. */
      const changedRow = !accepted && detail?.ended?.code === "draft_changed";
      if (m.sendAt && m.inReplyTo) key = m.inReplyTo;
      if (!accepted && detail?.ended?.code === "sender_name_changed") rereadMailboxes?.();
      const changed = changedRow && key === COMPOSE_SEND_KEY;
      const leftRow = changedRow ? undefined : detail?.left;
      if (!accepted && detail?.ended !== undefined && detail.shown === false) {
        // The foot line says it, with Open: only the Drafts row is marked, no toast says it again.
        if (detail.line === true) markNotSentRow(key, detail.ended, leftRow);
        else sayUnshownEnding(key, detail.ended, leftRow);
      }
      // Ended away from its thread, where the report said it: the message it was leaves the thread too, so every
      // door back (the report's Open, Drafts, Reply) opens the words in their editor with what happened over them.
      if (m.sendAt && m.inReplyTo) return false;
      if (!accepted && detail?.shown === false) dropOutgoing(key);
      if (!accepted && phase === "failed") handBackLane(key);
      // The pressed draft can return the files even if the save refusal did not name a row.
      const owed = handedPress.current.get(key);
      if (!accepted && owed !== undefined) {
        const saveRefused = isSendSaveRefusal(detail?.ended?.code);
        const row =
          leftRow?.rowId ??
          (key === COMPOSE_SEND_KEY && owed.m === m && saveRefused ? (m.draftId ?? null) : null);
        if (row !== null) owed.row = row;
      }
      // Withdrawn before the wire (a Cancel answered late, or pressed in another window): the words are a
      // draft again, in the row the send named or made, which its ending names.
      if (!accepted && phase === "idle") {
        dropOutgoing(key);
        handedPress.current.delete(key);
        if (leftRow !== undefined && key !== COMPOSE_SEND_KEY) takeWithdrawnRow(key, leftRow.rowId);
        replyAutosave.cancelled(key);
      }
      // Cancelled in another window: the dock showing that send closes as its own Cancel closes it.
      if (!accepted && phase === "idle" && replyToRef.current !== null) {
        const target = replyToRef.current;
        if ((replyModeRef.current === "forward" ? inlineForwardKey(target) : target) === key)
          setReplyTo(null);
      }
      // A compose send refused for good names its row, and the composer takes it — one draft, not two.
      const left = detail?.left;
      if (!accepted && left !== undefined && key === COMPOSE_SEND_KEY) {
        settleComposeRef.current({ kind: changed ? "changedElsewhere" : "refusedWithRow", ...left });
      }
      // …and so does a reply or forward lane: its next press sends that row instead of making one.
      // A reply's row changed elsewhere is the other version's: the lane lets go, and its words fork once the phase settles.
      if (!accepted && left !== undefined && key !== COMPOSE_SEND_KEY && changedRow) {
        replyChanged(key, left.rowId);
        setTimeout(() => replyAutosave.fork(key), 0);
      } else if (!accepted && left !== undefined && key !== COMPOSE_SEND_KEY && phase !== "idle")
        takeLaneRow(key, left.rowId);
      // Nothing went: a create the press took back too late is the message's row again, or a copy.
      if (!accepted && phase === "failed" && key === COMPOSE_SEND_KEY) composeNotSentRef.current();
      if (!accepted && (phase === "failed" || phase === "idle") && key !== COMPOSE_SEND_KEY)
        replyAutosave.notSent(key);
      const intent = detail?.andDone;
      if (intent === undefined || !accepted) return false;
      const why = detail?.copy ? sentCopySay(detail.copy, words.scheduleLabel) : null;
      const releasingBy = draftFrame.current;
      if (releasingBy?.engine !== engine || releasingBy.scope !== scope) return false;
      return releaseSendAndDone({
        presented,
        intent,
        dispatch: async (mu) => draftFrame.current === releasingBy && (await dispatchFiling(mu, null)),
        say: (undo, complete, takeUndo) => {
          if (draftFrame.current !== releasingBy) return;
          const filing = t(complete ? "reply.toastSentAndDone" : "reply.toastSentFilingIncomplete");
          const take = () => (draftFrame.current === releasingBy ? takeUndo() : []);
          const sentence = why ? sentCopyReport(filing, t(why.key, why.values)) : filing;
          const receipt = complete ? rememberFilingUndo(scope, key, intent.source, undo) : undefined;
          if (receipt) offerFilingUndo(sentence, receipt, take);
          else toastWithUndo(sentence, undo.length > 0 ? take : undo);
        },
      });
    },
  );

  /** The strip's Try again hands its confirmed result here — see `send-release.tsx`. */
  const releaseConfirmed = useStableCallback((res: MutationResult) => {
    if (res.status !== "confirmed" || res.andDone === undefined) return;
    // The key is the send's own: a confirmed release reads no lane, only the intent.
    const copy = sentCopyNoteOf(res);
    onSendOutcome(res.key, { kind: "mail_send" } as unknown as MailSendMutation, true, undefined, {
      andDone: res.andDone,
      ...(copy ? { copy } : {}),
    });
  });

  /** The composer's binding epoch, late-bound like {@link settleComposeRef}: the sent beat's mark. */
  const composeEpochRef = useRef<() => number>(() => 0);
  const composeRowRef = useRef<() => string | null>(() => null);
  const mailSend = useMailSend(
    engine,
    scope,
    toast,
    useSendText(t, words.scheduleLabel),
    onSendSettled,
    onSendOutcome,
    (key) => (key === COMPOSE_SEND_KEY ? composeEpochRef.current() : null),
    !draftsAvailable,
    () => composeRowRef.current(),
  );
  /* THE ROWS THAT SAY "NOT SENT" IN DRAFTS: the ones an ending this window heard left (`saidNotSentRows`), and the
     ones whose own notes keep a refusal (`MailSendApi.refused`), which a window that never heard it says too, after
     a restart, in the words the line says. This window's own sentence stands where it has one. */
  const refusedRows = useSyncExternalStore(mailSend.subscribeLine, mailSend.refused, mailSend.refused);
  const notSentRows = useMemo((): ReadonlyMap<string, string> => {
    if (refusedRows.size === 0) return saidNotSentRows;
    const rows = new Map<string, string>();
    for (const [rowId, { lane, ended }] of refusedRows) {
      const line = sendLine(ended, false);
      if (line !== null)
        rows.set(
          rowId,
          t(`${lane === COMPOSE_SEND_KEY ? "compose" : "reply"}.${line.key}`, words.sendLineValues()),
        );
    }
    for (const [rowId, said] of saidNotSentRows) rows.set(rowId, said);
    return rows;
  }, [refusedRows, saidNotSentRows, t, words]);
  const showSend = useStableCallback((lane: string, seen?: () => boolean, says?: "ending") =>
    mailSend.showing(lane, seen ?? (lane === COMPOSE_SEND_KEY ? composeVisible : undefined), says),
  );
  /**
   * The body comes from REACT STATE, not from `readReplyDraft`. Private mode refuses the
   * `localStorage` write, so re-reading the scratch buffer at press time would send an empty
   * reply — or, with the empty guard in place, refuse to send at all — for anyone browsing
   * privately. The editor is only reachable while `replyTo` is this message, so the guard
   * below is a belt on the same waistband.
   */
  /**
   * WHICH ADDRESSES THIS ACCOUNT CAN SEND FROM. The rule is `compose-from.ts`; this is the one place the two sources
   * of mailboxes are reconciled. `GET /mailboxes` when we have it — it is the only source that knows an address is
   * `disabled`, and the only one with a `createdAt` to order by. The mirror's `"mailbox"` entities otherwise, which
   * is the demo: `"mailbox"` is not an `EntityType` in the change log, so those rows exist only where the
   * FixturesAdapter seeded them. An EMPTY list is "nothing can be named", and every consumer below renders no From
   * line and puts nothing extra on the wire rather than guessing. That is the demo without fixtures, and a Cloud tab
   * before its first poll lands — NOT the Desktop, whose window supplies the same probe on both doors.
   */
  const fromOptions = useMemo(
    () => (facts ? optionsFromFacts(facts) : optionsFromMirror(mailboxes)),
    [facts, mailboxes],
  );

  /**
   * THE INLINE REPLY IS A ROW ON THE ACCOUNT — `reply-autosave.ts`. The form is what the row
   * would hold: the typed body (the signature seals at the send), the subject, the audience as
   * the editor shows it (valid addresses only, as the compose form stores them) and the sender.
   */
  const replyParent = replyTo !== null && replyMode === "reply" ? inlineOriginal(replyTo) : null;
  const replyPlan =
    replyParent === null
      ? null
      : foldedPeople && !replyEnvelope
        ? {
            to: foldedPeople.to,
            cc: foldedPeople.cc.length ? foldedPeople.cc : null,
            bcc: null,
            invalid: { to: [], cc: [], bcc: [] },
          }
        : replyEnvelopePlan(
            replyParent,
            ownAddresses,
            replyAll,
            replyEnvelope,
            replyEnvelope ? null : answeredBy(replyParent, replyAll),
          );
  let replyForm: ReplyDraftForm | null = null;
  if (replyParent !== null && replyPlan !== null) {
    const plan = replyPlan;
    const typed = (line: string): EmailAddress[] => parseRecipients(line).addresses;
    const alternate = alternateOf(draftReply?.own.get(replyParent.id));
    const replyAlternate =
      alternate && draftOverCeiling(alternate.text, alternate.html) ? undefined : alternate;
    replyForm = {
      lane: replyParent.id,
      replyAlternate,
      threadId: replyParent.threadId ?? null,
      mailboxId:
        resolveReplyFrom(fromOptions, replyParent.mailboxId, replyFromId).mailboxId ?? replyParent.mailboxId,
      subject: replySubjectEdit ?? replySubject(replyParent.subject),
      subjectEdited: replySubjectEdit !== null,
      body: replyBody.text,
      html: replyBody.html,
      to: replyEnvelope ? typed(replyEnvelope.to) : (plan.to ?? [replyParent.from]),
      cc: replyEnvelope ? typed(replyEnvelope.cc) : (plan.cc ?? []),
      bcc: replyEnvelope ? typed(replyEnvelope.bcc) : [],
      attachmentNames: [...missingReplyFiles, ...replyAttachments.map((file) => file.filename)],
    };
  }
  /**
   * THE INLINE FORWARD IS A ROW TOO, on its own lane (`fwd:<id>`): the original it forwards, the files
   * kept, the audience typed, the note. An unanswered ask writes nothing, as it sends nothing.
   */
  const forwardParent = replyTo !== null && replyMode === "forward" ? inlineOriginal(replyTo) : null;
  const fwdLaneRow = forwardParent !== null ? laneRowOf(inlineForwardKey(forwardParent.id)) : null;
  /* The kept files: this lane's choice, else its row's (another device's). */
  const fwdKept =
    replyForwardParts ??
    (fwdLaneRow !== null ? (drafts.find((x) => x.id === fwdLaneRow)?.forwardParts ?? null) : null);
  let forwardForm: ReplyDraftForm | null = null;
  if (forwardParent !== null && forwardAsk === null) {
    const typed = (line: string): EmailAddress[] => parseRecipients(line).addresses;
    forwardForm = {
      lane: inlineForwardKey(forwardParent.id),
      threadId: null,
      mailboxId:
        resolveReplyFrom(fromOptions, forwardParent.mailboxId, replyFromId).mailboxId ??
        forwardParent.mailboxId,
      subject: forwardSubject(forwardParent.subject),
      subjectEdited: false,
      body: replyBody.text,
      html: replyBody.html,
      to: typed(replyEnvelope?.to ?? ""),
      cc: typed(replyEnvelope?.cc ?? ""),
      bcc: typed(replyEnvelope?.bcc ?? ""),
      forwardOf: forwardParent.id,
      forwardParts: fwdKept,
      attachmentNames: [...missingReplyFiles, ...replyAttachments.map((file) => file.filename)],
    };
  }
  /** Lanes whose last write the outbox took, until the mirror's row holds it. */
  const pendingLanes = useRef(new Set<string>());
  /** The row version a lane's words are based on: held in memory, or stored beside the lane (a reload). */
  const replyBaseOf = (lane: string, row: string): string | null => {
    const held = replyRows.current.get(lane);
    if (held?.row === row && held.rev) return held.rev;
    const r = readReplyMeta(lane, scope).row;
    return r?.id === row ? (r.rev ?? null) : null;
  };
  /**
   * THE LANE'S ROW MOVED ELSEWHERE: it holds the other version now, so the lane lets go of it, and it is
   * never a seed or prior row to discard. A waiting edit of the lane's own the engine already kept as a
   * new draft is the lane's row next, so one message stays two rows, never three.
   */
  const replyChanged = useStableCallback((lane: string, row: string) => {
    replyRows.current.delete(lane);
    if (replySeedDrafts.current.get(lane) === row) replySeedDrafts.current.delete(lane);
    const prior = priorRows.current.get(lane);
    if (prior !== undefined && (prior.id === row || prior.from === row)) priorRows.current.delete(lane);
    const meta = readReplyMeta(lane, scope);
    const own = replyAutosave.waitedOf(lane);
    const kept = (typeof engine.keptAsNewDrafts === "function" ? engine.keptAsNewDrafts() : [])
      .filter((k) => k.from === row && k.row !== null && own.has(k.key))
      .at(-1);
    if (kept?.row) {
      const rev =
        kept.revision ?? engine.read().get<EngineDraft>("draft", kept.row)?.contentRevision ?? undefined;
      replyRows.current.set(lane, { row: kept.row, seen: false, ...(rev ? { rev } : {}) });
      const at = engine.read().get<EngineDraft>("draft", kept.row)?.updatedAt ?? "";
      writeReplyMeta(lane, { ...meta, row: { id: kept.row, at, ...(rev ? { rev } : {}) } }, scope);
    } else if (meta.row?.id === row) writeReplyMeta(lane, { ...meta, row: undefined }, scope);
    replyAutosave.rebind(lane);
  });
  /** The row a lane's save took is known by reference alone; the reply's files follow it. */
  const [, followReplyRow] = useReducer((turn: number) => turn + 1, 0);
  const replyAutosave = useReplyAutosave(
    engine,
    replyForm ?? forwardForm,
    {
      rowOf: (lane) => laneRowOf(lane),
      // A send of this reply on its way, a row held for it, or a row it holds and may not write now.
      refuses: (lane) =>
        SEND_IN_FLIGHT_PHASES.has(mailSend.stateOf(lane).phase) ||
        sendPendingInOutbox(engine, lane) ||
        sendPendingInDurableOutbox(engine, lane) ||
        heldReplyRow(lane) !== null ||
        (replyRows.current.has(lane) && laneRowOf(lane) === null) ||
        (unreadableRows.current.has(lane) && accountReplyRow(lane) !== null),
      baseOf: (lane, row) => replyBaseOf(lane, row),
      changed: (lane, row) => replyChanged(lane, row),
      forked: (lane, kept) => {
        if (replyFileLane !== lane) return;
        const fwd = lane.startsWith("fwd:");
        toast(
          t(
            kept
              ? fwd
                ? "reply.forwardChangedElsewhere"
                : "reply.changedElsewhere"
              : fwd
                ? "reply.forwardChangedElsewhereUnsaved"
                : "reply.changedElsewhereUnsaved",
          ),
        );
      },
      took: (lane, row, content, confirmed, made, revision) => {
        const was = replyRows.current.get(lane);
        const meta = notesAtSave(readReplyMeta(lane, scope), lane, readReplyDraft(lane, scope), laneEnvelope);
        // A queued write keeps its base: the adapter moves it along this client's own saves when it lands.
        const rev = confirmed
          ? revision
          : was?.row === row
            ? was.rev
            : meta.row?.id === row
              ? meta.row.rev
              : undefined;
        replyRows.current.set(lane, { row, seen: true, ...(rev ? { rev } : {}) });
        if (was?.row !== row) followReplyRow();
        const at = engine.read().get<EngineDraft>("draft", row)?.updatedAt;
        const mine = made || (meta.row?.id === row && meta.row.made === true);
        // A queued write is not known to land: the row holds what it last confirmed, the write is pending.
        const holds = confirmed ? content : meta.row?.id === row ? meta.row.holds : undefined;
        const pending = confirmed ? undefined : content;
        if (pending !== undefined) pendingLanes.current.add(lane);
        if (at) {
          writeReplyMeta(
            lane,
            {
              ...meta,
              row: {
                id: row,
                at,
                ...(holds !== undefined ? { holds } : {}),
                ...(pending !== undefined ? { pending } : {}),
                ...(mine ? { made: true as const } : {}),
                ...(rev ? { rev } : {}),
              },
            },
            scope,
          );
        }
      },
    },
    scope,
  );
  const replyFiles = useDraftFiles(engine, {
    restoring: replyFileLane !== null && replyAutosave.restoringFiles(replyFileLane),
    slot: replyFileLane === null ? null : `reply:${replyFileLane}`,
    draftId:
      replyFileLane === null
        ? null
        : (replyRows.current.get(replyFileLane)?.row ??
          replySeedDrafts.current.get(replyFileLane) ??
          readReplyMeta(replyFileLane, scope).row?.id ??
          null),
    // Another reply opens one render before its own files are read in: until then the ones in hand are the last reply's.
    attachments: replyFilesOf === replyFileLane ? replyAttachments : undefined,
    open:
      replyFileLane !== null &&
      replyFilesOf === replyFileLane &&
      !SEND_IN_FLIGHT_PHASES.has(mailSend.stateOf(replyFileLane).phase),
    add: (files) => onReplyAttachments(withJoined(replyFilesNow.current, files)),
    drop: (files, missing) => {
      const next = replyFilesNow.current.filter((file) => !files.includes(file));
      if (missing) setReplyAttachments(next);
      else onReplyAttachments(next);
    },
    keptAfterAll: (file) => {
      onReplyAttachments(withJoined(replyFilesNow.current, [file]));
      toast(t("compose.fileNotRemoved", { filename: file.filename }));
    },
  });
  /* EVERY LANE'S STORED CREATES ARE JUDGED FROM THE MOUNT, shown or not: a reload's replayed create
     is not left standing beside the reply's row until Reply is pressed. This mount's lanes only. */
  useEffect(
    () =>
      whenComposerReady(() => {
        adoptLegacyReplyLanes(namesLane, scope);
        for (const lane of replyLanesOf(scope, "meta")) {
          if ((readReplyMeta(lane, scope).creates ?? []).length > 0) replyAutosave.restore(lane);
        }
      }, scope),
    [],
  );
  /* A QUEUED WRITE HAS LANDED once the confirmed mirror's row holds its words (never the overlaid
     list, which shows a queued write at once): they are what the row holds. */
  useEffect(() => {
    for (const lane of pendingLanes.current) {
      const row = readReplyMeta(lane, scope).row;
      if (row?.pending === undefined) {
        pendingLanes.current.delete(lane);
        continue;
      }
      const d = engine.store?.get?.<EngineDraft>("draft", row.id);
      if (
        d == null ||
        d.body == null ||
        !replyContentMatches(row.pending, { text: d.body, html: d.html ?? "" }, d.replyAlternate, true)
      )
        continue;
      pendingLanes.current.delete(lane);
      // The row holds the lane's words now: its version is their base.
      const rev = d.contentRevision ?? row.rev;
      const held = replyRows.current.get(lane);
      if (held?.row === row.id && rev) held.rev = rev;
      writeReplyMeta(
        lane,
        {
          ...readReplyMeta(lane, scope),
          row: {
            id: row.id,
            at: d.updatedAt,
            holds: row.pending,
            ...(row.made ? { made: true as const } : {}),
            ...(rev ? { rev } : {}),
          },
        },
        scope,
      );
    }
  }, [drafts]);
  /* The open editor's row ended on another device. Recovery belongs to that row too. */
  const openLane = replyTo === null ? null : replyMode === "forward" ? inlineForwardKey(replyTo) : replyTo;
  // Another window can hand the shared draft to the outbox while this editor is open.
  // Only let go of words we actually read or saved there. Private storage can refuse a write.
  const sharedBody = useRef<RichValue | null>(null);
  useEffect(() => {
    sharedBody.current =
      openLane && !isRichEmpty(replyBody) && sameReplyWords(readReplyDraft(openLane, scope), replyBody)
        ? replyBody
        : null;
  }, [openLane, replyBody, scope]);
  const takenByPlan = useStableCallback(
    (lane: string) =>
      sharedBody.current === replyBody &&
      isRichEmpty(readReplyDraft(lane, scope)) &&
      (sendPendingInDurableOutbox(engine, `later:${lane}`) ||
        drafts.some((d) => d.inReplyToMessageId === lane && d.status === "scheduled")),
  );
  const endedRows = useRef(new Set<string>());
  useEffect(() => {
    // This editor's own press ends its lane through the send's settlement.
    if (openLane === null || replyTo === null || pressRows.current.has(openLane)) return;
    if (takenByPlan(openLane)) {
      replyRows.current.delete(openLane);
      replySeedDrafts.current.delete(openLane);
      replyAutosave.forget(openLane);
      draftReply?.forget(openLane);
      setReplyBody(EMPTY_RICH);
      reopenReply();
      return;
    }
    const named = readReplyMeta(openLane, scope).row;
    const binding = replyRows.current.get(openLane);
    const id = binding?.row ?? named?.id;
    if (id === undefined || endedRows.current.has(id)) return;
    const ended = endedElsewhereOf(openLane, id) || engine.store?.isTombstoned?.("draft", id) === true;
    if (!ended) return;
    endedRows.current.add(id);
    // The original's removal already owns this lane. A second recovery could restore its spent body.
    if (engine.messageIsGone(replyTo)) {
      setReplyTo((cur) => (cur === replyTo ? null : cur));
      return;
    }
    const [at, mode] = [replyTo, replyMode];
    replyRows.current.delete(openLane);
    resumeLane(
      openLane,
      (body) => {
        if (!isRichEmpty(body) || hasEditedQuotedHistory(body.html)) {
          setReplyBody(body);
          return;
        }
        setReplyTo((cur) => (cur === at && replyModeRef.current === mode ? null : cur));
      },
      replyAll,
      id,
    );
  }, [drafts, openLane]);

  /**
   * THE LANE KEEPS THE ENVELOPE IT IS WRITTEN UNDER — sender, subject on screen, audience as shown —
   * while it holds text, so a promotion after the parent is gone sends the words to the same people
   * (`promotionPlanFor`). A reply reads it off the form above, a forward off the rows it typed.
   */
  const typedLine = (line: string): EmailAddress[] => parseRecipients(line).addresses;
  const laneEnvelope: {
    lane: string;
    envelope: LaneEnvelope;
    envelopeText?: { to: string; cc: string; bcc: string };
  } | null =
    replyForm !== null && replyForm.mailboxId
      ? {
          lane: replyForm.lane,
          envelope: {
            mailboxId: replyForm.mailboxId,
            picked: replyFromId,
            subject: replyForm.subject,
            to: replyForm.to,
            cc: replyForm.cc,
            bcc: replyForm.bcc,
          },
          ...(replyEnvelope !== null ? { envelopeText: replyEnvelope } : {}),
        }
      : forwardParent !== null
        ? {
            lane: inlineForwardKey(forwardParent.id),
            envelope: {
              mailboxId:
                resolveReplyFrom(fromOptions, forwardParent.mailboxId, replyFromId).mailboxId ??
                forwardParent.mailboxId,
              picked: replyFromId,
              subject: forwardSubject(forwardParent.subject),
              to: typedLine(replyEnvelope?.to ?? ""),
              cc: typedLine(replyEnvelope?.cc ?? ""),
              bcc: typedLine(replyEnvelope?.bcc ?? ""),
            },
            ...(replyEnvelope !== null ? { envelopeText: replyEnvelope } : {}),
          }
        : null;
  /* THE INLINE FORWARD'S FILES — the lane meta's list, else the lane row's (`forward-files.ts`). */
  const replyForward = useForwardFiles(engine, forwardParent?.id ?? null, {
    kept: fwdKept,
    addedBytes: totalBytes(replyAttachments),
    maxMessageBytes:
      forwardParent !== null
        ? resolveReplyFrom(fromOptions, forwardParent.mailboxId, replyFromId).maxMessageBytes
        : null,
    refusedCode:
      forwardParent !== null ? (mailSend.stateOf(inlineForwardKey(forwardParent.id)).code ?? null) : null,
  });
  const removeReplyPart = useStableCallback((id: string) => {
    if (forwardParent === null || replyForward === null) return;
    const next = replyForward.kept.filter((k) => k !== id);
    setReplyForwardParts(next);
    setReplyForwardSaid(false);
    const lane = inlineForwardKey(forwardParent.id);
    writeReplyMeta(lane, { ...readReplyMeta(lane, scope), forwardParts: next }, scope);
  });
  const replyForwardFiles: { plan: ForwardFilesPlan; onRemove: (id: string) => void; said: boolean } | null =
    replyForward === null ? null : { plan: replyForward, onRemove: removeReplyPart, said: replyForwardSaid };
  const laneEnvelopeKey =
    laneEnvelope === null || (!holdsReplyWords(replyBody) && replySubjectEdit === null)
      ? null
      : JSON.stringify(laneEnvelope);
  useEffect(() => {
    if (laneEnvelopeKey === null) return;
    const { lane, envelope, envelopeText } = JSON.parse(laneEnvelopeKey) as {
      lane: string;
      envelope: LaneEnvelope;
      envelopeText?: { to: string; cc: string; bcc: string };
    };
    // The envelope belongs to the words this editor holds. When another window has written
    // different words into this lane's store since, that version owns the envelope: it is left
    // alone, and this window keeps its own choice for its own save.
    if (!sameReplyWords(readReplyDraft(lane, scope), replyBodyRef.current)) return;
    const notes = readReplyMeta(lane, scope);
    // Without a word only a subject of this lane's own counts, not that of the reply this editor just left.
    if (notes.subject === undefined && !holdsReplyWords(replyBodyRef.current)) return;
    const by = writtenHere(replyBodyRef.current);
    writeReplyMeta(lane, { ...notes, envelope, envelopeText, by }, scope);
  }, [laneEnvelopeKey]);
  /**
   * A forward is written to somebody before it has a word. Without one the effect above keeps nothing, so what the
   * person changes is kept as it is changed, and only that: another window's people stay when the sender changes here.
   */
  const keepForwardChoice = (chosen: Partial<LaneEnvelope>, envelopeText?: ReplyEnvelopeEdit): void => {
    if (forwardParent === null || laneEnvelope === null) return;
    const { lane } = laneEnvelope;
    const words = readReplyDraft(lane, scope);
    if (!isRichEmpty(words) || !isRichEmpty(replyBody)) return;
    const meta = readReplyMeta(lane, scope);
    const by = writtenHere(words);
    const base = meta.envelope && meta.by?.words === by.words ? meta : laneEnvelope;
    const envelope = { ...laneEnvelope.envelope, ...base.envelope, ...chosen };
    writeReplyMeta(lane, { ...meta, envelope, envelopeText: envelopeText ?? base.envelopeText, by }, scope);
  };
  const onReplyEnvelope = useStableCallback((next: ReplyEnvelopeEdit | null) => {
    setReplyEnvelope(next);
    if (next === null || sameLines(next, replyEnvelope)) return;
    keepForwardChoice({ to: typedLine(next.to), cc: typedLine(next.cc), bcc: typedLine(next.bcc) }, next);
  });
  const onReplyFrom = useStableCallback((id: string | null) => {
    setReplyFromId(id);
    if (forwardParent === null || id === replyFromId) return;
    const { mailboxId } = resolveReplyFrom(fromOptions, forwardParent.mailboxId, id);
    keepForwardChoice({ mailboxId: mailboxId ?? forwardParent.mailboxId, picked: id });
  });

  /**
   * The body comes from REACT STATE, not from `readReplyDraft`: private mode refuses the `localStorage` write, so
   * re-reading the scratch buffer at press time would send an empty reply — or refuse to send at all — for anyone
   * browsing privately. The editor is only reachable while `replyTo` is this message, so the guard below is a belt on
   * the same waistband. It names a mailbox only to OVERRIDE one: a reply sends from the mailbox the message arrived
   * in, already derived by `Engine.enrich` from the parent, so the ordinary case adds nothing. `mailboxId` is
   * attached only when the resolved sender is NOT the parent's — the parent's mailbox is disabled or gone and
   * `resolveReplyFrom` named a substitute (the reply editor saying so on screen), or the reader picked an address in the
   * From selector (`replyFromId`); wire and sentence come from the same call over the same override.
   */

  /**
   * When nothing can be named the field stays off — `sendingMailboxId`'s newest-message guess is a COMPOSE fallback
   * and must never reach a reply.
   */

  /**
   * The envelope reads `ownAddresses`, and it must be the CURRENT one: a callback that captured
   * it once would answer with the identity the account had when the closure was made — on a
   * cold tab the empty list, the unknown-reader envelope — for as long as the closure lived.
   * `useStableCallback` makes that unrepresentable rather than a dependency array: the body is
   * rebuilt every render and reached through a ref, so there is no capture to go stale and no
   * list of names to keep in step with the reads above.
   */
  /**
   * The hand-off for a dock: close only the dock that pressed (a reply or forward opened since on
   * another message stays), and keep its press for every door back to the lane (`pressBackOf`).
   */
  const handOffDock =
    (lane: string, messageId: string, mode: "reply" | "forward") =>
    (m: MailSendMutation): void => {
      handedPress.current.set(lane, { m, row: null });
      setReplyTo((cur) => (cur === messageId && replyModeRef.current === mode ? null : cur));
    };
  const sendReply = useStableCallback((messageId: string, choice?: ReplyPress) => {
    const sendAt = typeof choice === "string" ? choice : undefined;
    const andDone = typeof choice === "object" ? choice : null;
    if (sendAt !== undefined && (replyMode === "forward" || !sendAt)) return;
    const withDone = <T extends object>(o: T): T => (andDone !== null ? { ...o, andDone } : o);
    if (messageId !== replyTo || missingReplyNow.current.length > 0) return;
    if (replyMode === "reply" && takenByPlan(messageId)) return;
    const files = replyFilesNow.current;
    if (
      replyMode !== "forward" &&
      sendNeedsContent({
        kind: "mail_send",
        inReplyTo: messageId,
        body: replyBody.text,
        attachments: files,
      })
    )
      return;
    if (replyMode !== "forward" && draftReply?.preview !== undefined && draftReply.messageId === messageId)
      return;
    // A forward of a row the mirror does not hold reads the row its open resolved (`openForward`).
    const fwdGate = replyMode === "forward" && forwardGate?.id === messageId ? forwardGate : null;
    const parent =
      inlineOriginal(messageId) ??
      (replyMode === "forward"
        ? (engine.verbRead().get<EngineMessage>("message", messageId) ?? fwdGate?.seed ?? null)
        : null);
    const parentMailbox = parent?.mailboxId ?? null;
    const from = resolveReplyFrom(fromOptions, parentMailbox, replyFromId);
    /**
     * THE SIGNATURE, DERIVED EXACTLY AS THE BLOCK RENDERS IT — same state, same map, same
     * resolved sender — and sealed into the mutation by `withSignature` at THIS press, so a
     * send mid-edit ships the block's current text and never a torn mix. `null` (struck,
     * empty, sender stores none, signatures not yet server-confirmed) leaves the mutation
     * byte-identical to one built before signatures existed.
     */
    const sigText = effectiveSignature(
      replySig,
      consent.signaturesKnown ? consent.signatures : {},
      from.mailboxId,
    );
    /**
     * AND THE MARKUP HALF, from the SAME state and the SAME resolved sender (mail 0098). It is
     * non-null only while the block is showing what the mailbox stores, which is exactly when
     * the block renders the document rather than the text — so the html part of the message
     * carries what was on screen. `null` takes the escaped-text path, byte-identical to the
     * send this line did not exist for.
     */
    const sigHtml = effectiveSignatureHtml(
      replySig,
      consent.signaturesKnown ? consent.signaturesHtml : {},
      from.mailboxId,
    );
    /**
     * THE INLINE FORWARD'S ARM — the same builder the editor's lock judged
     * (`forwardSend`/`forwardEnvelopePlan`, one derivation), sent on the INLINE surface so
     * the outcome lands on the dock's own lane (`inlineForwardKey`) rather than the compose
     * form's. Recipients are the user's edit alone; the server quotes the original and
     * streams its attachments (`mail_send.forwardOf`). Nothing below this block changes for
     * a reply.
     */
    if (replyMode === "forward") {
      if (!parent) return;
      // An unanswered ask sends nothing: the dock shows the ask, not an editor, until confirmed.
      if (fwdGate !== null && !fwdGate.confirmed) return;
      // Files still being read, or too large: said in place of sending.
      if (replyForward?.refusal) {
        setReplyForwardSaid(true);
        return;
      }
      const fwdPlan = forwardEnvelopePlan(
        replyEnvelope,
        fromOptions.map((o) => o.address),
      );
      // With every field empty, the chord says why Send is waiting. Typos have their own message.
      const typo = fwdPlan.invalid.to.length + fwdPlan.invalid.cc.length + fwdPlan.invalid.bcc.length > 0;
      if (!hasSendRecipients(fwdPlan) && !typo) {
        toast(t("compose.needRecipient"));
        return;
      }
      const fwdLane = inlineForwardKey(messageId);
      const fwdRow = laneRowOf(fwdLane);
      // The version the lane's words are based on: a row moved elsewhere refuses the send.
      const fwdBase = fwdRow !== null ? replyBaseOf(fwdLane, fwdRow) : null;
      // The words this press sends are not saved again, and a create still in the air is undone.
      const unsealFwd = replyAutosave.seal(fwdLane);
      // Shown in the thread from the press on (`noteOutgoing`): nothing is handed to the sidebar's foot.
      const fwdHandOff =
        undoSendMs === undefined && mayHandOffFor?.(from.mailboxId ?? parent.mailboxId) === true
          ? handOffDock(fwdLane, messageId, "forward")
          : undefined;
      const atPress = { row: replyRows.current.get(fwdLane)?.row ?? null, seed: null };
      noteReplyPress(messageId);
      // The signature seals into the forward's note, and the server appends the quoted
      // original AFTER the body it is handed (`send-service.ts`) — so the block the editor
      // showed sits ABOVE the quoted history in what the recipient reads.
      const fwdPressed = withLaneRow(
        fwdRow,
        fwdBase,
        withSignature(
          forwardSend(parent, {
            clock: words.clock(),
            body: replyBody.text,
            html: replyBody.html ? replyBody.html : null,
            // The resolved sender, or the receiving mailbox — the editor's lock judged the
            // same fallback (the reply editor), so the button and the wire agree everywhere the
            // facts are unreadable.
            mailboxId: from.mailboxId ?? parent.mailboxId,
            ...(files.length > 0 ? { attachments: files } : {}),
            plan: fwdPlan,
            confirmed: fwdGate?.confirmed === true && parent.sensitivity?.no_forward === true,
            // The kept files, only once one was removed — the plan the dock's rows were drawn from.
            ...(replyForward?.wire !== undefined ? { forwardParts: replyForward.wire } : {}),
          }),
          sigText,
          sigHtml,
        ),
      );
      const fwdLeaves = replyFiles.press(
        shownUnder(fwdPressed, from.mailboxId ?? parent.mailboxId, senderNameShown),
      );
      if (fwdLeaves === null) return unsealFwd();
      const went = mailSend.send(
        fwdLeaves,
        withDone({
          surface: "inline" as const,
          // The row this lane holds or last wrote: one sent elsewhere refuses the press.
          heldRow: replyRows.current.get(fwdLane)?.row ?? readReplyMeta(fwdLane, scope).row?.id ?? null,
          ...(sigText !== null ? { signed: { text: sigText, html: sigHtml } } : {}),
          ...(fwdHandOff ? { handOff: fwdHandOff } : {}),
          ...(undoSendMs !== undefined ? { undoMs: undoSendMs, undoAfterPaint: true } : {}),
        }),
      );
      // The send carries the words: a create the pause left on the outbox goes, as a reply's does.
      // A new press owes back nothing of the last; its own hand-off keeps it (`handOffDock`).
      if (went) {
        replyAutosave.sending(fwdLane);
        handedPress.current.delete(fwdLane);
        pressRows.current.set(fwdLane, atPress);
        noteOutgoing(fwdLane, fwdPressed, parent);
      } else unsealFwd();
      return;
    }
    // The same plan the head and the autosave saw, including a restored audience.
    if (replyPlan === null) return;
    const plan = replyPlan;
    // A row still held for this message is the hold's to judge, never a row to send from.
    const laneRow = heldReplyRow(messageId) === null ? laneRowOf(messageId) : null;
    // The version the lane's words are based on: a row moved elsewhere refuses the send.
    const laneBase = laneRow !== null ? replyBaseOf(messageId, laneRow) : null;
    // The text this press sends is not saved again, and a create still in the air is undone.
    const unseal = replyAutosave.seal(messageId);
    // Healthy: the dock closes once the send is on disk, and the sidebar's foot finishes it.
    const replyHandOff = sendAt
      ? (m: MailSendMutation) => {
          if (sameReplyWords(readReplyDraft(messageId, scope), replyBody)) clearReplyLane(messageId, scope);
          onSendSettled(messageId, m, true);
          if (replyToRef.current === messageId && replyModeRef.current === "reply") setReplyBody(EMPTY_RICH);
        }
      : undoSendMs === undefined && mayHandOffFor?.(from.mailboxId ?? parentMailbox) === true
        ? handOffDock(messageId, messageId, "reply")
        : undefined;
    const atPress = {
      row: replyRows.current.get(messageId)?.row ?? null,
      seed: replySeedDrafts.current.get(messageId) ?? null,
    };
    // The reader brings the sent copy into view, whichever door pressed (`sent-reveal.ts`).
    if (!sendAt) noteReplyPress(messageId);
    const replyPressed = withSignature<MailSendMutation>(
      {
        kind: "mail_send",
        inReplyTo: messageId,
        ...(sendAt ? { sendAt } : {}),
        // THE ROW A REFUSED SEND LEFT, when this lane took one: sent again rather than made again.
        ...(laneRow !== null ? { draftId: laneRow } : {}),
        ...(laneBase !== null ? { ifContentRevision: laneBase } : {}),
        // The PLAIN half in `body`, always — it is what `canSend` judges and what the
        // optimistic row shows. The markup, when there is any, goes in `html` and the adapter
        // sends it INSTEAD of `body`, so the recipient's plaintext part is the server's own
        // rendering of the same markup rather than this client's second opinion.
        body: replyBody.text,
        html: replyBody.html ? replyBody.html : null,
        // The quote names the original's date on the reader's clock, as a forward's does.
        forwardClock: words.clock(),
        // OVERRIDE ENRICH ONLY TO CHANGE THE SENDER. `Engine.enrich` derives the parent's mailbox
        // (`engine.ts:1899`), so the ordinary reply attaches NOTHING and the envelope is unchanged
        // byte-for-byte. `mailboxId` rides only when the resolved sender is genuinely NOT the
        // parent's — a substitution (parent gone/disabled) or an explicit pick of a different
        // address. The last term is what keeps a bare default off the wire: with no facts and no
        // pick, `resolveReplyFrom` still names a fallback id, and forcing THAT would put a guess on
        // the wire the old `from.substituted` path left to `enrich` — which is the byte-identity
        // the untouched-reply guard pins.
        ...(from.mailboxId !== null &&
        from.mailboxId !== parentMailbox &&
        (from.substituted || replyFromId !== null)
          ? { mailboxId: from.mailboxId }
          : {}),
        // FILES, when the user attached any — carried to the send request and stored nowhere
        // (`ComposeAttachment`). Absent on a plain reply, so the untouched mutation is unchanged.
        ...(files.length > 0 ? { attachments: files } : {}),
        // THE SUBJECT, only when the reader retitled it — `null` attaches nothing, so the
        // untouched reply's mutation stays byte-identical and `Engine.enrich` derives the
        // `Re:` subject exactly as before. Threading never reads this text: the server sends
        // `In-Reply-To`/`References` from the parent row whatever the subject says.
        ...(replySubjectEdit !== null ? { subject: replySubjectEdit } : {}),
        ...replyEnvelopeOnWire(plan),
      },
      sigText,
      sigHtml,
    );
    const replyLeaves = replyFiles.press(
      shownUnder(replyPressed, from.mailboxId ?? parentMailbox, senderNameShown),
    );
    if (replyLeaves === null) return unseal();
    const went = mailSend.send(
      replyLeaves,
      withDone({
        heldRow:
          heldReplyRow(messageId) ??
          replyRows.current.get(messageId)?.row ??
          readReplyMeta(messageId, scope).row?.id ??
          null,
        ...(sigText !== null ? { signed: { text: sigText, html: sigHtml } } : {}),
        ...(replyHandOff ? { handOff: replyHandOff } : {}),
        ...(undoSendMs !== undefined ? { undoMs: undoSendMs, undoAfterPaint: true } : {}),
      }),
    );
    // The send carries the words and makes its own row: a create the pause left on the outbox goes.
    // A new press owes back nothing of the last; its own hand-off keeps it (`handOffDock`).
    if (went) {
      replyAutosave.sending(messageId);
      handedPress.current.delete(messageId);
      pressRows.current.set(messageId, atPress);
      takeBack.leaves(laneRow);
      if (!sendAt) noteOutgoing(messageId, replyPressed, parent ?? null);
    } else {
      // Refused at the door: nothing was sent, and the lane's waiting create is still its row.
      unseal();
    }
  });

  /**
   * SEND + DONE, PRESSED — the SAME send through the same door, carrying its intent. There is one
   * path to SMTP, and the lock, the empty-body guard and the whole failure surface belong to it.
   * The press names the source and the members it saw; the release is read at the confirmation. A
   * source the engine's rule declines is an ordinary Send — the button is not offered there.
   */
  const pressSendAndDone = useStableCallback((messageId: string) => {
    const offered = sendAndDonePlanFor(presented, messageId);
    sendReply(messageId, offered === null ? undefined : intentOf(offered, messageId));
  });

  /**
   * THE COMPOSE PLAN — the mutation, the rejected recipients and the empty-subject note, all derived in one place
   * from the form (`compose.ts`). The mailbox is resolved here rather than left to `Engine.enrich`, even though
   * enrich would fill a value: the BUTTON has to know whether a mailbox exists, because offering Send on an account
   * with nothing to send from is the inert affordance Compose used to be. One derivation, two consumers — the same
   * discipline as `canSend`. AND IT IS NO LONGER `sendingMailboxId` THAT DECIDES: `sendingMailboxId` answers with the
   * mailbox of the account's NEWEST MESSAGE, which on an account with two connected addresses flips the From line
   * every time the other one receives mail.
   */

  /**
   * It survives only as the last resort for the case `resolveComposeFrom` cannot speak to — no facts and no seeded
   * mirror rows — where it is still better than refusing to send, and where there is no From line on screen for it to
   * contradict.
   */
  /**
   * ── AND THE RECIPIENT MOVES IT, WHILE NOBODY HAS PICKED ─────────────────────────────────
   *
   * `compose.to` is passed so a message addressed to a domain this account itself sends from
   * leaves from THAT address (`domainMatchedFrom`) — the two-businesses case, where the oldest
   * connected mailbox is the wrong company half the time. It is still a derived default: nothing
   * writes `compose.fromMailboxId`, so it re-derives as the recipients change and the selector
   * overrides it, and the id reaches the wire through `composeMailbox` below exactly as the
   * oldest-connected default does. One resolution, one From line, one `mailboxId`.
   */
  const composeFrom = useMemo(
    () => resolveComposeFrom(fromOptions, compose.fromMailboxId, compose.to),
    [fromOptions, compose.fromMailboxId, compose.to],
  );
  const composeMailbox = composeFrom.mailboxId ?? fallbackMailboxId;
  const recoveredRows = useMemo(
    () =>
      localLetters.map((letter): EngineDraft => {
        const f = letter.fields;
        const at = new Date().toISOString();
        return {
          id: letter.id,
          mailboxId:
            resolveComposeFrom(fromOptions, f.fromMailboxId, f.to).mailboxId ?? fallbackMailboxId ?? "",
          threadId: null,
          inReplyToMessageId: null,
          status: "draft",
          rationale: null,
          createdAt: at,
          updatedAt: at,
          subject: f.subject,
          body: f.body,
          html: f.html || null,
          to: parseRecipients(f.to).addresses,
          cc: parseRecipients(f.cc ?? "").addresses,
          bcc: parseRecipients(f.bcc ?? "").addresses,
          attachmentNames: missingComposeFiles(f),
          forwardOfMessageId: f.forwardOf,
          forwardParts: f.forwardParts,
          forwardSources: forwardSourcesForSave(f.forwardSources),
          replyAlternate: alternateOf(f.draftVersions),
        };
      }),
    [localLetters, fromOptions, fallbackMailboxId],
  );
  useEffect(() => {
    if (!composerReady) return;
    const frame = draftFrame.current;
    for (const [index, letter] of localLetters.entries()) {
      const row = recoveredRows[index]!;
      if (!row.mailboxId || attempted.current.has(row.id) || !letter.available()) continue;
      const base = letter.row ? engine.confirmedDraft?.(letter.row) : undefined;
      // Never recreate a possibly spent revision while the mirror is still catching up.
      if (
        letter.pending ||
        pressedCopy(letter.session, letter.fields) ||
        letter.creates.some((key) => createLive(engine, key)) ||
        (letter.row && !letter.edited) ||
        (letter.row && !base && !engine.store.isTombstoned?.("draft", letter.row)) ||
        (letter.fields.forwardSources && !row.forwardSources)
      )
        continue;
      if (
        base?.body === null &&
        base.contentRevision &&
        !checkedBody.current?.(base.id, base.contentRevision)
      )
        continue;
      const hold = holdOf(
        engine,
        {
          lane: COMPOSE_SEND_KEY,
          draftId: base?.id ?? null,
          session: letter.session,
        },
        scope,
      );
      if (
        hold.kind !== "free" ||
        sendPendingInOutbox(engine, COMPOSE_SEND_KEY) ||
        sendPendingInDurableOutbox(engine, COMPOSE_SEND_KEY)
      )
        continue;
      const update = base?.status === "draft" && base.contentRevision === letter.revision;
      attempted.current.add(row.id);
      const {
        mailboxId,
        subject,
        body,
        html,
        to,
        cc,
        bcc,
        attachmentNames,
        forwardSources,
        forwardParts,
        replyAlternate,
      } = row;
      const fail = () => {
        if (draftFrame.current === frame) refreshLetters();
      };
      const f = letter.fields;
      const meta: ReplyEditorMeta = {
        sig: f.sig,
        recipientText: unfinishedRecipients(f),
        recovery: {
          draftVersions: f.draftVersions,
          aiDraft: f.aiDraft,
          missingAttachmentNames: f.missingAttachmentNames,
          holdMissingAttachments: f.holdMissingAttachments,
        },
      };
      // Early refusals can return before the engine registers onSettled. A queued
      // save keeps the local copy until its eventual receipt arrives.
      let settled = false;
      const save = engine.mutate(
        {
          kind: "draft_save",
          draftId: update ? base.id : null,
          ifContentRevision: update ? letter.revision : undefined,
          mailboxId,
          subject,
          body: body ?? "",
          html: html ?? null,
          to,
          cc,
          bcc,
          attachmentNames,
          forwardSources,
          forwardParts: forwardParts ?? undefined,
          forwardOfMessageId: f.forwardOf ?? undefined,
          replyAlternate: replyAlternate ?? undefined,
        },
        { key: letter.mutation, onSettled: settle },
      );
      void save.then(settle).catch(fail);
      // Declared after the call so its status reads sit in the press reader census; hoisted for onSettled.
      function settle(result: MutationResult) {
        if (settled || result.status === "queued") return;
        settled = true;
        if (draftFrame.current !== frame || !letter.available()) return;
        const savedId = update ? base.id : result.entityId;
        if (result.status !== "confirmed" || !savedId) {
          fail();
          return;
        }
        const lane = "draft:" + savedId;
        if (
          (f.sig || meta.recipientText || f.draftVersions || f.missingAttachmentNames?.length || f.aiDraft) &&
          !writeReplyMeta(lane, { ...readReplyMeta(lane, scope), ...meta }, scope)
        ) {
          fail();
          return;
        }
        letter.remove();
        refreshLetters();
      }
    }
  }, [
    bodyChecks,
    composerReady,
    localLetters,
    recoveredRows,
    engine,
    drafts,
    scope,
    refreshLetters,
    pressedCopy,
  ]);
  // The local id names storage only. A send still belongs to the original row and session.
  // Leave its edits on disk until the normal held row has been resolved.
  const allowLetter = useCallback(
    (letter: ClosedLetter, action: "list" | "open" | "discard") => {
      if (!letter.available() || pressedCopy(letter.session, letter.fields)) return false;
      const hold = holdOf(
        engine,
        { lane: COMPOSE_SEND_KEY, draftId: letter.row, session: letter.session },
        scope,
      );
      if (hold.kind === "free") return true;
      // An empty mirror has no account row to show yet. Keep the excerpt visible,
      // but never turn an unanswered send check into permission to open or discard.
      if (action === "list" && hold.kind === "unknown") return true;
      if (letter.row === null || !letter.edited) return false;
      if (hold.kind === "parked")
        return hold.by === "status" && draftWasSent(engine.confirmedDraft(letter.row));
      return (
        engine.store.isTombstoned?.("draft", letter.row) === true &&
        !sendRecordNames(COMPOSE_SEND_KEY, letter.row, letter.session, scope)
      );
    },
    [engine, scope, pressedCopy],
  );
  /**
   * THE COMPOSE LANE'S LAST PRESS LET GO OF ITS COMPOSER (`sendCompose`'s hand-off): the person was
   * sent on at the press, and wherever they are when it settles is theirs — the composer opened on it
   * again included (it empties there, and stays).
   */
  const composeHandedOff = useRef(false);
  /**
   * WHETHER A SEND CARRIES THE LETTER ON SCREEN, asked of this letter only: its own press on its way,
   * a send from the last session holding it, or a send still naming the row it holds. A send of
   * another letter on the lane leaves this one writable; only its Send waits for the lane's lock.
   */
  const pressedHere =
    mailSend.pressHere(COMPOSE_SEND_KEY) &&
    SEND_IN_FLIGHT_PHASES.has(mailSend.stateOf(COMPOSE_SEND_KEY).phase);
  const restoredHere = mailSend.restoredPending(COMPOSE_SEND_KEY);
  const rowWaits = composeRowWaits(engine, readComposeRow(scope));
  const sendCarriesThis = pressedHere || restoredHere || rowWaits;
  /** Read-only for a send this mount did not press here: the last session's, or the row's. */
  const composeHeldBySend = restoredHere || (rowWaits && !pressedHere);
  /**
   * THE COMPOSE FORM IS A ROW ON THE ACCOUNT — see `compose-autosave.ts`.
   *
   * `active` follows the route. When Write closes, autosave cancels the timer and keeps the latest
   * words after any save already on the wire. Every edit also reaches the local reload buffer.
   */
  const autosave = useComposeAutosave({
    updates,
    engine,
    scope,
    onRestoredSent: mailSend.reportRestoredSent,
    onDiscardRefused: (id, result) => {
      const current = engine.confirmedDraft?.(id);
      if (current && updates.refusedTwice(current)) toast(t("drafts.discardReview"));
      else if (result.error?.code === "draft_changed") toast(t("drafts.discardChanged"));
      else {
        const reason = result.error?.message.trim();
        toast(reason ? t("drafts.discardRefused", { reason }) : t("drafts.discardRefusedUnnamed"));
      }
    },
    onSwitchRefused: ({ localId }) => {
      // A refused background update stays reachable alongside the account version.
      const copy = closedLetters(scope).find((letter) => letter.id === localId);
      if (!copy) return;
      attempted.current.add(localId);
      setLocalLetters((previous) => [copy, ...previous.filter((letter) => letter.id !== localId)]);
      toast(t("compose.draftNotSaved"));
    },
    fields: compose,
    mailboxId: composeMailbox,
    /* A reopened draft whose mailbox cannot send resolves to a substitute; autosave leaves the
       row's own mailbox alone, and Send (or a pick) writes the new one. */
    keepRowMailbox: composeFrom.substituted,
    active: route.view === "compose",
    /* THE PRESS-BEFORE-FIRST-SAVE RACE, CLOSED FROM THE WRITE SIDE. While a send of this surface's
       message is on the wire, the armed save must not CREATE a row: the send that carried none
       makes the adapter create one, and a create here would be the second row for one message.
       Read off the lane's live phase rather than a ref, so it clears with the outcome.

       AND OFF THE DURABLE OUTBOX BESIDE IT, which is the half a phase cannot supply: React state
       starts empty on every mount, so a RELOAD inside that window came back with no row, no phase
       and no reason to wait — and the timer created the second row while the replay was still
       carrying the first. `derived` is in this component's render path, so the read re-runs as the
       queue drains. */
    /* PER MESSAGE: the press of the letter on screen; a send restored from the last session, which
       leaves the queue BEFORE it is dispatched (the record answers it, and releases itself at the
       settle); and a send the durable outbox holds that names or made this letter's row. */
    sendInFlight: sendCarriesThis,
    /* THE SURFACE HALF OF INVARIANT T's CLEAR. The hook owns the binding and ends it; emptying
       the form, dropping the reading selection and arriving at the list are this component's
       state, so they are passed in rather than moved. A SEND-LATER confirm lands on the Drafts
       view's Scheduled group — the Ohbox has nothing to show for mail that has not left, and
       arriving at a list that visibly holds the promise is what makes "Scheduled for Fri 18:00"
       a fact rather than a toast. */
    // The editor shows its own conflict. Explain a split in the list or after a Send refusal.
    onForked: (kept) => {
      if (!composeVisible() && composeHandedOff.current)
        toast(t(kept ? "compose.changedElsewhere" : "compose.changedElsewhereUnsaved"));
    },
    onKeptAsNew: (why) => {
      if (routeViewRef.current === "drafts")
        toast(t(why === "sent" ? "compose.sentElsewhereMovedToDrafts" : "compose.keptAsNewElsewhere"));
    },
    onCleared: (toList) => {
      setCompose(EMPTY_COMPOSE);
      // A send that finished after the person moved on (the hand-off, or by themselves) leaves them where they are.
      if (routeViewRef.current !== "compose") return;
      if (composeHandedOff.current || composeLeft.current) {
        setComposeResumed(false);
        return;
      }
      go(toList, { open: null });
    },
    onEmptied: () => {
      setCompose(EMPTY_COMPOSE);
      setComposeResumed(false);
    },
  });
  // Write already shows the editor as a selected row until its first save is adopted.
  const pendingCreate = onComposeView && autosave.draftId === null ? autosave.firstSave()?.key : undefined;
  const activeDraft = onComposeView ? autosave.draftId : null;
  const updatesVersion = useSyncExternalStore(updates.subscribe, updates.snapshot, updates.snapshot);
  useEffect(() => updates.reconcile(), [updates, drafts]);
  const listedDrafts = useMemo(
    () => [
      ...recoveredRows.filter(
        (_, index) =>
          allowLetter(localLetters[index]!, "list") &&
          !drafts.some((d) => d.pendingCreate === localLetters[index]!.mutation),
      ),
      ...drafts
        .filter(
          (draft) =>
            (!pendingCreate || draft.pendingCreate !== pendingCreate) &&
            !updates.hidden(draft, updatesVersion),
        )
        .map((draft) => updates.visible(draft, draft.id === activeDraft ? compose : undefined))
        .sort((a, b) => updates.editTime(b) - updates.editTime(a)),
    ],
    [
      drafts,
      recoveredRows,
      localLetters,
      allowLetter,
      pendingCreate,
      activeDraft,
      compose,
      updates,
      updatesVersion,
    ],
  );

  rebaselineCompose.current = autosave.adopt;
  const restoreDeletedDraft = useStableCallback(() => go("compose"));
  settleComposeRef.current = autosave.settleCompose;
  // The engine's kept-as-new-draft list, handed to the composer on each change: it takes its own.
  const keptAsNew = useSyncExternalStore(
    keptSubscriber(engine),
    () => (typeof engine.keptAsNewDrafts === "function" ? engine.keptAsNewDrafts() : NO_KEPT),
    () => NO_KEPT,
  );
  const keptToComposer = useRef(autosave.keptAsNew);
  keptToComposer.current = autosave.keptAsNew;
  useEffect(() => {
    if (keptAsNew.length > 0) keptToComposer.current(keptAsNew);
  }, [keptAsNew]);
  composeEpochRef.current = autosave.epochNow;
  composeRowRef.current = autosave.rowNow;
  restoredRef.current = autosave.restored;
  releaseDraftIdRef.current = autosave.draftId;
  releaseBindingRef.current = autosave.release;
  composeNotSentRef.current = autosave.notSent;
  /**
   * RULE W: a letter whose own send is on its way gives way to another only once an account row
   * holds exactly its words, asked of this letter alone — the composer's own confirmed save of
   * what is on screen, or this press's own save, found by its send key. A waiting send alone
   * never counts: offline, or pressed before its save landed, the words are on no row. A press
   * already confirmed (its sent beat) has gone, and holds nothing back. `null` when it may give way,
   * else the sentence why not.
   */
  const waitingHold = useStableCallback((): "compose.waitingNotSaved" | "compose.waitingUntilSent" | null => {
    if (pressedHere && mailSend.stateOf(COMPOSE_SEND_KEY).phase === "sent") return null;
    const row = readComposeRow(scope);
    const pressRows = sendRecordsNaming(COMPOSE_SEND_KEY, row, composeSessionId(scope), scope)
      .map((r) => pressSavedRow(engine, r.key, r.fp))
      .filter((id): id is string => id !== null);
    // If Send pressed through the first save, that row can still hold an earlier version of the
    // letter. Its own save must confirm the pressed words before the composer gives way.
    const firstSave = lastComposePress.current?.draftCreateKey;
    if (
      row !== null &&
      !pressRows.includes(row) &&
      (firstSave !== undefined || !composeRowWaits(engine, row))
    )
      return "compose.waitingUntilSent";
    return autosave.rowHoldsOnScreen() || pressRows.length > 0 ? null : "compose.waitingNotSaved";
  });
  /** The rows the waiting letter on screen is: the one it holds, and the one its press saved. */
  const waitingRows = useStableCallback((): ReadonlySet<string> => {
    const rows = new Set<string>();
    const held = readComposeRow(scope);
    if (held !== null) rows.add(held);
    for (const r of sendRecordsNaming(COMPOSE_SEND_KEY, held, composeSessionId(scope), scope)) {
      const saved = pressSavedRow(engine, r.key, r.fp);
      if (saved !== null) rows.add(saved);
    }
    return rows;
  });
  /** Why a door left the waiting letter on screen; said only while a send carries it. */
  const [waitNote, setWaitNote] = useState<string | null>(null);
  useEffect(() => {
    if (!sendCarriesThis) setWaitNote(null);
  }, [sendCarriesThis]);
  /** The last compose press's message, for the files a letter let go of while it waits (no row stores them). */
  const lastComposePress = useRef<MailSendMutation | null>(null);
  /** Hand the recovery details to the saved draft before replacing its active buffer. */
  const keepDraftRecovery = useStableCallback((fields = composeRef.current) => {
    const id = autosave.rowNow();
    if (id === null) return;
    const { draftVersions, aiDraft, holdMissingAttachments } = fields;
    const names = missingComposeFiles(fields);
    const recovery =
      draftVersions || names.length > 0
        ? {
            draftVersions,
            aiDraft,
            holdMissingAttachments,
            missingAttachmentNames: names.length > 0 ? names : undefined,
          }
        : undefined;
    const lane = `draft:${id}`;
    const meta = readReplyMeta(lane, scope);
    const recipientText = unfinishedRecipients(fields);
    if (recovery || recipientText || meta.recovery || meta.recipientText) {
      writeReplyMeta(lane, { ...meta, recovery, recipientText }, scope);
    }
  });
  /** The waiting letter is let go of: its binding ends, and its files stay with its press. */
  const letGoOfWaiting = useStableCallback(() => {
    autosave.endWaiting();
    const pressed = lastComposePress.current;
    if (
      (composeRef.current.attachments?.length ?? 0) > 0 &&
      pressed !== null &&
      !handedPress.current.has(COMPOSE_SEND_KEY)
    ) {
      handedPress.current.set(COMPOSE_SEND_KEY, { m: pressed, row: null });
    }
  });
  /**
   * A NEW LETTER IN THE COMPOSER — writeTo's identity move, for every door that starts one. The row a
   * parked send's record names by session alone is bound first, so the park stays reachable by row;
   * then the binding is let go, and the form, the buffer and the session are the new letter's.
   */
  const replaceComposer = useStableCallback((seeded: ComposeFields) => {
    // Another letter takes the composer: the one leaving lets its own text go, and a draft still out for it fills none.
    draftReply?.moved(NEW_LETTER);
    const outgoing = readComposeRow(scope);
    const held = holdOf(
      engine,
      {
        lane: COMPOSE_SEND_KEY,
        draftId: outgoing,
        session: composeSessionId(scope),
      },
      scope,
    );
    if (held.kind === "parked" && held.session !== null) {
      attachSendLockDraft(COMPOSE_SEND_KEY, [`compose:${held.session}`], outgoing, scope);
    }
    keepDraftRecovery();
    if (sendCarriesThis) letGoOfWaiting();
    autosave.release();
    openedLocal.current = null;
    setCompose(seeded);
    // A NEW message, so a new compose session — see `openDraft` and `compose.ts`.
    clearComposeDraft(scope);
    const stored = writeComposeDraft(seeded, scope);
    // One editor at a time: an open inline reply would sit under the composer.
    setReplyTo(null);
    composeSeeded.current = true;
    setComposeResumed(false);
    setWaitNote(null);
    return stored;
  });
  const putBackLocal = useStableCallback(() => {
    const fields = composeRef.current;
    if (
      openedLocal.current !== fields ||
      fields.attachments?.length ||
      autosave.draftId ||
      sendCarriesThis ||
      readComposeCreates(scope).length ||
      !writeComposeDraft(fields, scope) ||
      !parkLocalLetter(scope)
    )
      return false;
    openedLocal.current = null;
    refreshLetters(true);
    return true;
  });
  useEffect(() => {
    if (!onComposeView && putBackLocal()) {
      autosave.release();
      setCompose(EMPTY_COMPOSE);
    }
  }, [onComposeView, putBackLocal, autosave]);

  /**
   * WORDS NO SAVE HOLDS, ON A LETTER NOT ON SCREEN. A refusal there would name a letter nobody can
   * see, finish or put aside (Drafts lists no row for it), and every Write would be refused for good.
   * So the letter gives way without loss: kept as a draft of its own, or let go when a door only
   * addressed it. Where only this browser can hold it, it is brought on screen with the sentence.
   * `true`: the door may put its letter in the composer.
   */
  const giveWayOffScreen = useStableCallback(async (): Promise<boolean> => {
    if (await autosave.putAside()) return true;
    go("compose");
    toast(t("drafts.reopenBlockedUnsaved"));
    return false;
  });
  /**
   * MAY A DOOR PUT ANOTHER LETTER WHERE THIS ONE IS? A waiting letter by Rule W, kept on screen with
   * its sentence when refused; any other with words on screen once its own save holds them. The
   * refusal is only said over a letter on screen (`giveWayOffScreen`).
   */
  const mayReplace = useStableCallback((seeded: ComposeFields): boolean | Promise<boolean> => {
    if (sendCarriesThis) {
      const why = waitingHold();
      if (why === null) return true;
      setWaitNote(t(why));
      go("compose");
      return false;
    }
    if (!reopenWouldOverwrite(composeRef.current, seeded)) return true;
    if (putBackLocal()) return true;
    return autosave.flush().then(() => {
      if (autosave.holdsOnScreen()) return true;
      if (!composeVisible()) return giveWayOffScreen();
      toast(t("drafts.reopenBlockedUnsaved"));
      return false;
    });
  });
  const forwardingSelection = useRef(false);
  const forwardSelection = useStableCallback(
    async (picked: readonly EngineMessage[], conversations: readonly string[] = []): Promise<boolean> => {
      const messages = selectedMessages(engine.verbRead(), picked, conversations);
      const first = messages[0];
      if (!first || forwardingSelection.current) return false;
      if (messages.some((message) => message.local === true)) {
        toast(t("reader.replyCopyWaiting"));
        return false;
      }
      if (messages.length === 1) {
        openForward(first.id, first);
        return true;
      }
      if (messages.some((message) => forwardPress(message).ask !== null)) {
        toast(t("write.forwardSelection.sensitive"));
        return false;
      }
      const count = messages.length;
      if (count > SEND_MAX_ATTACHMENT_PARTS) {
        toast(t("write.forwardSelection.count", { count: SEND_MAX_ATTACHMENT_PARTS }));
        return false;
      }
      const seed = {
        ...EMPTY_COMPOSE,
        subject: selectionSubject(messages, () => t("write.forwardSelection.subject", { count })),
        forwardSources: forwardSourcesOf(messages, () => t("compose.noSubject")),
      };
      const cap = letterCap(
        resolveComposeFrom(fromOptions, null, "").maxMessageBytes,
        attachmentLimit?.surface ?? "strict",
      ).bytes;
      const frame = draftFrame.current;
      const view = routeViewRef.current;
      const epoch = autosave.epochNow();
      const stillHere = () =>
        draftFrame.current === frame && routeViewRef.current === view && autosave.epochNow() === epoch;
      forwardingSelection.current = true;
      try {
        const attachments = await loadForwardSources(
          seed.forwardSources,
          cap,
          (id, maxBytes) => engine.fetchForwardSource(id, maxBytes),
          stillHere,
        );
        if (attachments === null) return false;
        const fields = { ...seed, ...withForwardFiles(seed.forwardSources, attachments) };
        if (!(await mayReplace(fields)) || !stillHere()) return false;
        replaceComposer(fields);
        go("compose");
        return true;
      } catch (err) {
        if (!stillHere()) return false;
        if (err instanceof MutationRejectedError && err.status === 403) {
          toast(t("write.forwardSelection.sensitive"));
        } else if (err instanceof MutationRejectedError && err.status === 413) {
          toast(t("write.files.refused", { size: attachmentLimit?.size(cap) ?? `${cap} B` }));
        } else {
          toast(t("write.files.unreadable"));
        }
        return false;
      } finally {
        forwardingSelection.current = false;
      }
    },
  );

  /** Write starts a new letter after the current letter's words have somewhere to stay. */
  const composeNew = useStableCallback(() => {
    const start = (): void => {
      const binding = autosave.epochNow();
      const open = (): void => {
        if (autosave.epochNow() !== binding) return;
        replaceComposer(EMPTY_COMPOSE);
        go("compose");
      };
      const may = mayReplace(EMPTY_COMPOSE);
      if (may === true) open();
      else if (may !== false)
        void may.then((kept) => {
          if (kept) open();
        });
    };
    if (composerReady) start();
    else void composerSettled().then(start);
  });
  useEffect(() => {
    setComposeDoor(composeNew);
    return () => setComposeDoor(null);
  }, [composeNew]);
  /**
   * The signature state follows the autosaved row through this device's editor metadata.
   */
  useEffect(() => {
    if (!autosave.draftId || !composerReady) return;
    const { sig } = compose;
    const lane = `draft:${autosave.draftId}`;
    const { forwardSources, recovery, recipientText, plannedFor, plannedTold, notSent } = readReplyMeta(
      lane,
      scope,
    );
    writeReplyMeta(
      lane,
      {
        sig: sig?.kind !== "following" ? sig : undefined,
        forwardSources,
        recovery,
        recipientText,
        plannedFor,
        plannedTold,
        notSent,
      },
      scope,
    );
  }, [autosave.draftId, compose.sig, composerReady, scope]);

  /**
   * The drafts list, and the two things a row can do. `draftsList` lists what the user can
   * still act on: `draft` rows, plus `unverified` and stranded-`sending` ones — a send that did
   * not confirm holds the only copy of its text, and hiding it made an undelivered message
   * invisible on every surface; `sent` rows and live sends stay out. Opening one: a draft that
   * answers a message THIS DEVICE HOLDS opens in that message's inline editor, where its
   * conversation is on screen; anything else opens in Compose. `repliesHere` is the same
   * predicate the row is labelled from, so badge and destination cannot disagree.
   */

  /**
   * Opening a compose draft ADOPTS its id, so the next autosave PUTs the opened row rather than creating a second
   * beside it. Opening an UNCONFIRMED send does NOT adopt, with two endings: a row this browser holds no unresolved
   * record for is STRANDED (another device sent it, or the record was resolved) — the server refuses to send a row
   * past `draft` again, so the text is recovered into a fresh row (`recoverySeed`) and the stranded one discarded
   * once the fresh send confirms; a row this browser IS still waiting on is PARKED — no fresh row, no fresh session,
   * the record's identity restored and Send refused with the warning. The parked branch decides from the RECORD,
   * never the row's status.
   */

  /**
   * And opening a reply adopts the row into the REPLY lane, never the compose hook (which would point the next
   * compose at a reply row): the inline reply writes that row after a pause and sends from it (`adoptReplyRow`).
   */
  /**
   * ── THE UNCONFIRMED REPLY ROW THIS MESSAGE ALREADY HAS ──────────────────────────────────
   *
   * The inline reply's lane holds only a row the hold leaves free, so its press asked the hold
   * about `null` and got `free` — while the row the previous press created sat at
   * `unverified` and the Drafts list said so. This is the only name that surface has for it.
   *
   * A stale sending row whose own delivery was confirmed belongs to the previous reply.
   * A new local record still holds it while the next attempt waits for an answer.
   */
  const heldReplyRow = useStableCallback((messageId: string): string | null => {
    const findReply = (held: (draft: EngineDraft) => boolean) =>
      drafts.find((d) => d.inReplyToMessageId === messageId && d.status !== "scheduled" && held(d))?.id;
    return (
      findReply(
        (d) =>
          d.status !== "draft" &&
          (!engine.confirmedReplyDraft?.(d) || sendRecordNames(messageId, d.id, null, scope)),
      ) ??
      // A missing response can leave the mirror behind the local hold. Only a recorded
      // unverified press on this very row can make a plain draft answerable.
      findReply((d) => sendRecordsNaming(messageId, d.id, null, scope).some((record) => record.unverified)) ??
      null
    );
  });
  const replyParentOf = useStableCallback((draft: EngineDraft): EngineMessage | null => {
    const parent = draft.inReplyToMessageId;
    return parent ? (reader.get<EngineMessage>("message", parent) ?? null) : null;
  });
  const draftRepliesHere = useStableCallback((draft: EngineDraft) => replyParentOf(draft) !== null);
  /**
   * THE WORDS A ROW OPENS WITH. A press writes the signature into the row's words; refused, the row comes back with it
   * and the next press would add it again. The note of the refusal holds what that press added and to which words
   * (`RefusedHere.sealed`). Only a row that still holds exactly those words gives it back to the block under them;
   * every other text stays as it is. Where the markup came back in another form the words stay and this opening
   * offers no block.
   */
  const openedWords = useStableCallback(
    (
      d: EngineDraft,
      words: { body: string; html?: string | null },
    ): { text: string; html: string; sig?: SignatureState } => {
      const kept = { text: words.body, html: words.html ?? "" };
      const reply = Boolean(d.inReplyToMessageId);
      const sealed = refusedRows.get(d.id)?.sealed;
      const signed = sealed?.body === words.body ? sealed : reply ? mailboxSignature(d.mailboxId) : null;
      const bare = signed && withoutSignature(words, signed.sig, signed.html);
      const lane = `draft:${d.id}`;
      const notes = readReplyMeta(lane, scope);
      if (bare) {
        if (reply && notes.sig) writeReplyMeta(lane, { ...notes, sig: undefined }, scope);
        return { text: bare.body, html: bare.html ?? "" };
      }
      /* A planned reply holds the signature chosen for it, on every device. In markup that came back in another form,
         or with one written for this letter alone, it stays in the words. */
      const held = signed?.sig && words.body.endsWith(`\n\n${signed.sig}`);
      return held || (reply && (d.sendError || notes.sig?.kind === "removed"))
        ? { ...kept, sig: { kind: "removed" } }
        : kept;
    },
  );
  const mailboxSignature = useStableCallback((mailboxId: string) =>
    consent.signaturesKnown
      ? {
          sig: effectiveSignature(SIG_FOLLOWING, consent.signatures, mailboxId),
          html: effectiveSignatureHtml(SIG_FOLLOWING, consent.signaturesHtml, mailboxId),
        }
      : null,
  );
  /**
   * A DRAFT IS NEVER OPENED WITH A BODY THIS CLIENT DOES NOT HAVE: A bounded sync page can carry a draft row without
   * its text (`EngineDraft.body` is `null` then), and the resume freshen applies page 1 over the mirror on every
   * session older than five minutes. Seeded as "" that row becomes an empty editor, and autosave's next PUT writes
   * the blank over what the person actually wrote. So the text is asked for — `GET /drafts/:id`, one read, the route
   * the AI draft already reads back — and the editor opens only once it has arrived. If it cannot be had, the draft
   * does not open and the row says so; a refusal is the only honest arm, because every other one presents a message
   * as shorter than it is.
   */
  const openDraft = useStableCallback(
    (d: EngineDraft, files?: ComposeAttachment[], stillCurrent?: () => boolean, under?: ReaderDraftOpen) => {
      const openedBy = draftFrame.current;
      if (openedBy?.engine !== engine || openedBy.scope !== scope) return;
      const canOpen = guardDraftOpen(d.id, true);
      const current = () => canOpen() && (stillCurrent?.() ?? true);
      if (d.id.startsWith("local-compose:")) {
        const letter = localLetters.find((item) => item.id === d.id);
        if (!letter?.available() || !allowLetter(letter, "open")) return;
        void Promise.resolve(mayReplace(letter.fields)).then((allowed) => {
          if (!allowed || !current() || !letter.available() || !allowLetter(letter, "open")) return;
          const stored = replaceComposer(letter.fields);
          openedLocal.current = letter.fields;
          if (stored) letter.remove();
          refreshLetters();
          go("compose");
        });
        return;
      }
      d = updates.visible(engine.read().get<EngineDraft>("draft", d.id) ?? d);
      void openDraftDecision(d, {
        readDraftBody: async (id) => {
          const content = await engine.readDraftBody(id);
          if (content && typeof content !== "string" && content.contentRevision === d.contentRevision)
            updates.remember(d, { ...d, replyAlternate: undefined, ...content });
          return content;
        },
        openWithBody: (row, body) => {
          if (!current()) return;
          bindLandedUndoCopies(engine, scope);
          const recovery = recoverUndoCopyFor(engine, row, scope, current);
          const open = () => {
            if (current()) void openDraftWithBody(row, body, files, current, under);
          };
          if (recovery)
            void recovery.then(open, (error: unknown) => {
              // A temporary receipt failure leaves the known body and saved recovery metadata intact.
              const temporary =
                error instanceof MutationRejectedError &&
                error.retryable &&
                (error.status === null ||
                  error.status === 408 ||
                  error.status === 429 ||
                  error.status >= 500);
              if (temporary && syncMayRead(engine)) open();
              else if (current()) toast(t("drafts.bodyUnavailable"));
            });
          else open();
        },
        unavailable: () => {
          if (current()) toast(t("drafts.bodyUnavailable"));
        },
      });
    },
  );
  const showInlineDraft = (
    parent: EngineMessage,
    mode: "reply" | "forward",
    body: RichValue,
    under?: ReaderDraftOpen,
  ) => {
    setReplyBody(body);
    if (mode === "forward") {
      prepareForward(parent, reader.get("message", parent.id) != null, forwardPress(parent).ask);
    }
    setReplyAll(false);
    setReplyMode(mode);
    setReplyFocusOnOpen(under === undefined);
    if (under) {
      setReplyTo(parent.id);
      under.opened();
    } else openWithReply(parent);
  };
  /** Another draft takes this reply's place: its files stay on this device with its own draft; with none, it stays open. */
  const keepsLaneFiles = (
    lane: string,
    files: ComposeAttachment[],
    frame: { undoFiles: Map<string, ComposeAttachment[]> },
  ): boolean => {
    if (files.length === 0) return true;
    const row = laneRowOf(lane);
    if (row === null) {
      toast(t("drafts.heldReopenBlocked"));
      return false;
    }
    frame.undoFiles.set(row, files);
    // Memory still holds them when the disk refuses.
    void engine.updateRecoveredDraftFiles(row, files).catch(() => undefined);
    return true;
  };
  /**
   * OPEN A DRAFT WHOSE TEXT IS KNOWN. `body` is a parameter and not read off the row, so the
   * type carries the invariant: this door cannot be reached with a body the mirror does not
   * hold — {@link openDraft} above is the one that decides. `pressed`: the files of the press that
   * left this row, when the door holds that press ({@link openNotSent}); no row stores them.
   */
  const openDraftWithBody = useStableCallback(
    async (
      d: EngineDraft,
      body: string,
      pressed?: ComposeAttachment[],
      stillCurrent?: () => boolean,
      under?: ReaderDraftOpen,
    ) => {
      const openedBy = draftFrame.current;
      if (openedBy?.engine !== engine || openedBy.scope !== scope) return;
      if (d.inReplyToMessageId && composeRowWaits(engine, d.id)) return;
      const parent = under?.original ?? replyParentOf(d);
      /**
       * THE HOLD IS ASKED FIRST, AND THE REPLY ARM IS WHY: This used to be computed BELOW the reply arm, which meant
       * a held REPLY never reached it: a draft whose parent message is in the mirror was seeded straight into the
       * inline reply editor with Send live, and `replySeedDrafts` marked it for discard on the next confirmed reply.
       * So the one row that must not be re-sent — a message we could not confirm the delivery of — was the one row
       * that opened with a Send button and a second copy of its text, while the same draft opened from the Drafts
       * list was correctly parked. The row in the report that found this IS a reply, which is how it slipped past
       * every check. Moving the read above the arm makes the hold a property of OPENING THE ROW rather than of which
       * surface happens to open it.
       */

      /**
       * A held reply now takes the held view below — the banner, the two verbs, the frozen text — like any other held
       * row.
       */
      const heldRow = readComposeRow(scope);
      const hold = holdOf(
        engine,
        {
          lane: COMPOSE_SEND_KEY,
          draftId: d.id,
          session: heldRow !== null && heldRow === d.id ? composeSessionId(scope) : null,
        },
        scope,
      );
      const parked = hold.kind !== "free";
      const handle = handleOf(engine, d);
      const undoFiles = parked || engine.draftFilesPassed?.(d.id) ? undefined : openedBy.undoFiles.get(d.id);
      // The composer's own letter, its first save still on its way: the newest words stay on screen.
      if (!parent && handle.kind === "create" && autosave.holdsCreate(handle.key)) {
        composeSeeded.current = true;
        go("compose");
        return;
      }
      if (under && parked) return;
      if (parent && !parked) {
        const mode = d.inReplyToMessageId == null ? "forward" : "reply";
        const lane = replyDraftKey(mode, parent.id);
        // A different draft in the same editor skips the save on close.
        const own =
          handle.kind === "create"
            ? replyAutosave.owns(lane, handle.key)
            : laneRowOf(lane) === handle.id || replyAutosave.ownsRow(lane, handle.id);
        if (!under && !own) {
          const files = replyFilesOf === lane && !replyFiles.safe ? replyFilesNow.current : [];
          if (replyAutosave.needsSave(lane)) {
            await replyAutosave.flush();
            if (draftFrame.current !== openedBy || stillCurrent?.() === false) return;
            if (replyAutosave.needsSave(lane)) {
              toast(t("drafts.reopenBlockedUnsaved"));
              return;
            }
          }
          if (!keepsLaneFiles(lane, files, openedBy)) return;
        }
        draftOriginal.current = under && reader.get("message", parent.id) == null ? parent : null;
        leaveThread(lane);
        const scratch = under ? readReplyDraft(lane, scope) : null;
        const adoption = adoptReplyRow(lane, d, body, {
          scratch,
          all: false,
          fromReader: under !== undefined,
        });
        if (adoption.adopted) {
          /* The lane's handed-off press comes back with its own refused row only. */
          const owed = handedPress.current.get(lane);
          if (owed !== undefined && owed.row !== d.id) handedPress.current.delete(lane);
          const { recovery: recovered, recipientText } = readDraftEditorMeta(d, scope);
          const adopted = adoptedEdits.current;
          if (adopted?.lane === lane) {
            adoptedEdits.current = {
              ...adopted,
              envelope: recipientText ? draftRecipientLines(d, recipientText) : adopted.envelope,
              attachments: adopted.attachments ?? filesOfRow(d),
            };
            if (openLane === lane && !own) reopenReply();
          }
          if (recovered?.draftVersions) draftReply?.keep({ ...recovered.draftVersions, messageId: lane });
          // What the letter had: the names its last save wrote, and the row's own list of files, whether or not a save
          // ever wrote those names. One that leaves the letter later without the person's hand is then named.
          const names = [...(d.attachmentNames ?? recovered?.missingAttachmentNames ?? [])];
          const written = [...names];
          for (const file of d.files ?? []) {
            const at = written.indexOf(file.filename);
            if (at < 0) names.push(file.filename);
            else written.splice(at, 1);
          }
          if (names.length) keepReplyFileNames(lane, names);
        }
        if (mode === "reply") {
          // The reply's settlement drops an older seed only when it sends from a different row.
          if (!under && adoption.adopted && handle.kind === "row")
            replySeedDrafts.current.set(lane, handle.id);
          else replySeedDrafts.current.delete(lane);
        }
        showInlineDraft(parent, mode, adoption.body, under);
        return;
      }
      /* OVER A LETTER WHOSE SEND IS ON ITS WAY: its own row just shows it; another row opens only
         once an account row holds the waiting letter's words (`waitingHold`). */
      const waiting = sendCarriesThis;
      if (waiting && waitingRows().has(d.id)) {
        composeSeeded.current = true;
        go("compose");
        return;
      }
      const why = waiting ? waitingHold() : null;
      if (why !== null) {
        toast(t(why));
        return;
      }
      // Keep this row's unsaved edits on screen. A flush could save them while the
      // row captured by this click still contains the earlier version.
      if (!waiting && !parked && heldRow === d.id && !autosave.holdsOnScreen()) {
        composeSeeded.current = true;
        go("compose");
        return;
      }
      /* THE ROW A HANDED-OFF SEND'S REFUSAL LEFT gets that press's files back: no row stores them,
         and the composer that held them has moved on (or holds them still, and is replaced here). */
      const owedFiles = [...handedPress.current].find(([, p]) => p.row === d.id);
      if (owedFiles !== undefined) handedPress.current.delete(owedFiles[0]);
      const live = d.status === "draft" && autosave.rowNow() === d.id ? composeRef.current : undefined;
      const storedFiles = parked ? undefined : engine.recoveredDraftFiles?.(d.id);
      const files = parked
        ? []
        : (owedFiles?.[1].m.attachments ??
          pressed ??
          live?.attachments ??
          undoFiles ??
          storedFiles ??
          filesOfRow(d) ??
          []);
      // `formatRecipientChips`, never a bare join: the seeded string must end in a separator
      // or the LAST stored recipient reopens as raw text in the input — no ×, typing appends
      // to the address — while the others are chips.
      // Use the live signature on this editor's own row and device metadata on any other row.
      const meta = d.status === "draft" && !live ? readReplyMeta(`draft:${d.id}`, scope) : {};
      const editorMeta = !live && d.pendingCreate ? readDraftEditorMeta(d, scope) : meta;
      const sig = live?.sig ?? editorMeta.sig;
      // A refusal's pressed seal, where this row is the one the note refuses, comes off: the
      // editor opens on the words as they stood before the press.
      const opened = openedWords(d, { body, html: d.html });
      // The block's state for this opening: the row's own, unless the html could not be undone.
      const seedSig = opened.sig ?? sig;
      const recovery = live
        ? {
            draftVersions: live.draftVersions,
            missingAttachmentNames: live.missingAttachmentNames,
            holdMissingAttachments: live.holdMissingAttachments,
            aiDraft: live.aiDraft,
          }
        : editorMeta.recovery;
      const pickedNames = !live && d.status === "draft" ? d.attachmentNames : undefined;
      const missingPickedNames =
        pickedNames === undefined
          ? undefined
          : unmatchedFileNames(
              pickedNames,
              files.filter((file) => forwardSourceOf(file) === undefined),
            );
      const forwardSources = d.forwardSources ?? (live ?? editorMeta).forwardSources;
      const local = !parked && handle.kind === "row" ? updates.get(handle.id) : undefined;
      const seeded: ComposeFields = local?.fields ?? {
        ...(forwardSources !== undefined
          ? withForwardFiles(forwardSources, files)
          : files.length > 0
            ? { attachments: files }
            : {}),
        ...(seedSig && seedSig.kind !== "following" ? { sig: seedSig } : {}),
        missingAttachmentNames:
          missingPickedNames ??
          (undoFiles
            ? unmatchedFileNames(recovery?.missingAttachmentNames ?? [], files)
            : recovery?.missingAttachmentNames),
        holdMissingAttachments:
          missingPickedNames === undefined
            ? recovery?.holdMissingAttachments
            : missingPickedNames.length
              ? true
              : undefined,
        draftVersions:
          live?.draftVersions ??
          versionsOf(d.replyAlternate, { text: opened.text, html: opened.html }) ??
          recovery?.draftVersions,
        ...draftRecipientLines(d, editorMeta.recipientText),
        subject: d.subject,
        body: opened.text,
        // The row's own markup. Opened as plain text, a formatted draft could be neither saved nor
        // sent. A row whose html the sync page left out opens plain, and the engine
        // then keeps its save from flattening it (`Engine.enrich`).
        html: opened.html,
        aiDraft: recovery?.aiDraft ?? typeof d.rationale === "string",
        fromMailboxId: d.mailboxId,
        // THE ROW'S FORWARD: a forward kept as a draft reopens as a forward, and its
        // send carries the original — an id, never a copy of the original's words, which the
        // server quotes itself.
        forwardOf: d.forwardOfMessageId ?? null,
        // The files it keeps, as the row holds them (another device's choice included).
        forwardParts: d.forwardOfMessageId ? (d.forwardParts ?? null) : null,
      };
      /**
       * IS THIS ROW A MESSAGE WE ARE STILL WAITING TO LEARN THE FATE OF?: Asked FIRST — before the form is touched —
       * because it decides which of the doors below this is, and one of them does not open at all. `holdOf` and not a
       * reading of its own: the SAME question is asked when a reload brings this surface back (`compose-autosave.ts`)
       * and when Send is pressed, and the three answering differently was a duplicate delivery each time. It answers
       * with the record's own names as well as a verdict, because "yes" is not enough here — the parked branch has to
       * put the message's identity BACK, which means knowing what it was. THE SESSION IS ASKED ABOUT ONLY WHEN THE
       * ROW BEING OPENED IS THE ONE THIS COMPOSE IS HOLDING. Passing it unconditionally would park every draft in the
       * account behind one unresolved send, because the session names whichever message the composer has open.
       */

      /**
       * Passing it NEVER misses the message whose record names a session and no row: a send pressed before the first
       * save has only `compose:<session>`, autosave then creates the row moments later, and nothing had attached it
       * to the record — so the row that appears in Drafts belonged to a parked message that the row alone could not
       * identify. `readComposeRow` is the link: that row IS this compose's row, so this compose's session speaks for
       * it.
       */
      /**
       * AND IT DOES NOT OPEN OVER SOMETHING SOMEBODY IS STILL WRITING: The parked door deliberately does NOT re-mint
       * the compose session or clear the scratch buffer — that is what keeps the reopened message recognisable as
       * itself. The cost is that `writeComposeDraft` below then overwrites the buffer of whatever WAS on screen, and
       * that buffer is the only copy of a message the account has not been given yet. Measured on the release
       * candidate: write s2, reopen the held s1, and s2's text was gone with nothing having asked. Saving s2 first is
       * not the alternative — that is a write, and this door has no business writing a row on the way through. So the
       * reopen is REFUSED and says why. Only against unsaved text, and only for a row this composer is not already
       * holding: reopening the very row on screen changes nothing about it.
       */
      if (!waiting && parked && reopenWouldOverwrite(composeRef.current, seeded)) {
        toast(t("drafts.heldReopenBlocked"));
        return;
      }
      const openSeeded = (recovered: RecoveredComposeRow | null): void => {
        if (recovered === null && undoFiles) openedBy.undoFiles.delete(d.id);
        if (waiting) letGoOfWaiting();
        if (recovered === null && d.contentRevision) {
          composeBaseline.current = { id: d.id, revision: d.contentRevision, sig: holdsSig(seeded) };
        }
        const fields = recovered?.fields ?? seeded;
        setCompose(
          recovered !== null && storedFiles?.length && !fields.attachments?.length
            ? { ...fields, attachments: storedFiles, missingAttachmentNames: seeded.missingAttachmentNames }
            : fields,
        );
        /**
         * A DIFFERENT MESSAGE, SO A DIFFERENT COMPOSE SESSION. The id is what parks an unresolved send (`compose.ts`),
         * and leaving it in place made one session span every draft this surface opened: a send of the FIRST one that
         * came back unverified then parked whichever draft replaced it, with the warning above a refused Send button.
         * Cleared before the new buffer is written, so the next read of `composeSessionId` mints a fresh id. NOT for a
         * parked row, and that exception is the whole of the defect above. Re-minting is what makes the reopened
         * message a NEW one, and a new message is exactly what the record must not be told: both names it carries — the
         * row and the session — would be off the message at once, the park could not recognise it, Send would light up,
         * and one press would deliver a second copy under a fresh key. Measured end to end, recipient total 2.
         */

        /**
         * `unknown` keeps the session for the same reason, on weaker evidence: this browser cannot read its own record,
         * so it cannot say the message is new either.
         */
        // Over a waiting letter its identity ends first, or the held row would speak for that send.
        if (recovered === null) {
          if (!parked || waiting) clearComposeDraft(scope);
          writeComposeDraft(seeded, scope);
        }
        if (parked) {
          /**
           * The held message, reopened as itself. No new row, no re-minted session, nothing released and nothing
           * deleted: the record still names this message, so `canSend` refuses the press and the surface shows the
           * sentence that is true about it. Not adopted either, whatever the row's status: a row past `draft` refuses
           * every PUT (`SendService` reserves only from `status='draft'`), and a row still at `draft` is deliberately
           * not adopted, so this branch has ONE behaviour rather than two that differ by a status nobody on this path
           * acts on.
           */

          /**
           * This is also where the recovery door used to be: a stranded `sending` row took a third branch that seeded
           * the text into a FRESH row and sent that — invariant S(2) forbids it (the row whose send is most likely in
           * flight is the last one to send again), and `holdOf` calls every non-`draft` status parked, so the branch is
           * unreachable and gone rather than left as a dead arm.
           */

          /**
           * The identity is RESTORED, not merely left alone. "Left alone" was true only for the door the user came
           * through immediately: any door in between (writing to a contact, a mail link) legitimately mints a new
           * session, so the browser arrives back holding NEITHER of the record's names — the park was recognised but
           * presented under a session the record never heard of: no warning, Send live, one press, a second copy. So
           * both names go back: the record's own session (what `canSend` compares against), and the row, HELD
           * (`writeComposeRow`) and not adopted — the composer takes no row, so nothing PUTs to it and a Discard cannot
           * delete it, while the save effect's create block reads the held id and mints nothing beside it.
           */

          /**
           * `autosave.release()` first, because it clears the held row on its way past and would otherwise erase what
           * is written next; a hold with no session of its own leaves the current session standing — it is named by its
           * row, which is the id being held.
           */
          autosave.release();
          writeComposeRow(hold.kind === "parked" ? (hold.draftId ?? d.id) : d.id, scope);
          if (hold.kind === "parked" && hold.session != null) writeComposeSession(hold.session, scope);
        } else {
          /* FREE, so it is an ordinary draft and it is adopted: the next autosave PATCHes the row
             that was opened rather than creating a second one beside it. `holdOf` answers `free`
             only for a row the mirror positively calls `draft`, so there is no second arm here for
             a status this branch would have to decide about. */
          // A letter whose first save is still on its way is bound by that create, never its local id.
          if (handle.kind === "create") autosave.awaitCreate(handle.key, seeded);
          else autosave.adopt(handle.id, seeded, recovered?.revision ?? handle.revision);
          // A forward row the dock wrote is the composer's now: the dock lets go of it, as `resumeLane` does.
          const fwdLane = d.forwardOfMessageId ? inlineForwardKey(d.forwardOfMessageId) : null;
          if (fwdLane !== null && handle.kind === "row") letGoOfForwardRow(fwdLane, handle.id);
          else if (fwdLane !== null && handle.kind === "create" && replyAutosave.owns(fwdLane, handle.key)) {
            // Or of its create still waiting, which lands as the composer's row; the dock's words go when they are its.
            replyAutosave.rebind(fwdLane);
            if (sigOf(readReplyDraft(fwdLane, scope).text.trim()) === sigOf(body.trim()))
              clearReplyLane(fwdLane, scope);
          }
        }
        if (!composeVisible()) {
          composeSeeded.current = true;
          go("compose");
        } else setComposeResumed(false);
      };
      const openKept = (): void => {
        const outgoing = composeRef.current;
        // Preserve this editor’s recovery details before another draft takes its slot.
        if (autosave.rowNow() !== d.id) {
          keepDraftRecovery();
          draftReply?.moved(NEW_LETTER);
        }
        const current = () =>
          draftFrame.current === openedBy && composeRef.current === outgoing && (stillCurrent?.() ?? true);
        if (parked || waiting || handle.kind !== "row") openSeeded(null);
        // Only a moved editor hands its edits back through Drafts. Other tabs leave theirs for Restore in Write.
        else recoverClosedComposeRow(scope, d.id, current, openSeeded, "detached");
      };
      // Compare with this row's own saved version, even when both drafts have identical words.
      const switching = !waiting && !parked && heldRow !== null && heldRow !== d.id && handle.kind === "row";
      if (switching && autosave.switchAway(composeRef.current)) {
        openKept();
        return;
      }
      /* WORDS ON SCREEN NO SAVE HOLDS (a refused save): the composer's own save goes first. Still unheld,
         the row they are bound to opens with them on screen, and another row is not opened over them. */
      if (switching || (!waiting && !parked && reopenWouldOverwrite(composeRef.current, seeded))) {
        void autosave.flush().then(() => {
          if (draftFrame.current !== openedBy || stillCurrent?.() === false) return;
          if (autosave.holdsOnScreen()) openKept();
          else if (readComposeRow(scope) === d.id) {
            composeSeeded.current = true;
            go("compose");
          } else if (!composeVisible()) {
            void giveWayOffScreen().then((kept) => {
              if (kept && draftFrame.current === openedBy && stillCurrent?.() !== false) openKept();
            });
          } else toast(t("drafts.reopenBlockedUnsaved"));
        });
        return;
      }
      openKept();
    },
  );
  /** The scheduled sends' two verbs: a cancel, and a cancel that opens the letter (`scheduled-take-back.ts`). */
  const openReplyRow = openLane === null ? null : laneRowOf(openLane);
  const takeBack = useScheduledTakeBack({
    engine,
    scope,
    toast,
    t,
    editing: openLane === null ? activeDraft : openReplyRow,
    detaching: () => detaching.current,
    blocked: (d) => {
      // A reply that is only a file has no draft to go to, so it is not replaced.
      const lane = d.inReplyToMessageId;
      const only =
        replyFilesNow.current.length > 0 && !replyFiles.safe && lane === openLane && replyFilesOf === lane;
      return only && lane != null && laneRowOf(lane) === null && !replyAutosave.needsSave(lane);
    },
    holdFiles: (id, files) => {
      if (files) draftFrame.current?.undoFiles.set(id, files);
      else draftFrame.current?.undoFiles.delete(id);
    },
    open: (d) => {
      // Opened from the row that says it was not sent: the foot line has nothing left to say of it.
      mailSend.toldRefused(d.id);
      openDraft(d);
    },
  });
  // A delayed answer can settle only the keys held when the person pressed the action.
  const captureDraftSendRelease = useStableCallback((draftId: string, session: string | null) => {
    const parent = engine.confirmedDraft(draftId)?.inReplyToMessageId;
    const lanes = parent ? [COMPOSE_SEND_KEY, parent] : [COMPOSE_SEND_KEY];
    const records = lanes.flatMap((lane) =>
      sendRecordsNaming(lane, draftId, lane === COMPOSE_SEND_KEY ? session : null, scope).map((record) => ({
        ...record,
        lane,
      })),
    );
    return () => {
      const owed = sendLockOwed(engine);
      for (const { key, fp, lane } of records) {
        const released = releaseSendLock(lane, fp, owed, scope, key);
        if (released && lane === parent) mailSend.answeredReply(lane, key);
      }
    };
  });
  const answeringDrafts = useRef(new WeakMap<OhmailEngine, Set<string>>());
  const answerHeldDraft = useStableCallback(
    async (shown: EngineDraft, outcome: "arrived" | "not_arrived", reopen = false) => {
      const answeredBy = draftFrame.current;
      if (answeredBy?.engine !== engine || answeredBy.scope !== scope) return;
      const { id: draftId } = shown;
      const starting = engine.confirmedDraft(draftId);
      if (starting !== shown || starting.status === "sent" || starting.status === "scheduled") return;
      let answering = answeringDrafts.current.get(engine);
      if (!answering) answeringDrafts.current.set(engine, (answering = new Set()));
      if (
        answering.has(draftId) ||
        [...engine.pendingMutations(), ...engine.inFlightMutations()].some(
          ({ mutation }) => mutation.kind === "draft_resolve" && mutation.draftId === draftId,
        )
      )
        return;

      const session = readComposeRow(scope) === draftId ? composeSessionId(scope) : null;
      const release = captureDraftSendRelease(draftId, session);
      answering.add(draftId);
      try {
        const res = await engine.mutate(
          { kind: "draft_resolve", draftId, outcome, ifUpdatedAt: starting.updatedAt },
          {
            onSettled: (result) => {
              if (result.status === "confirmed") release();
            },
          },
        );
        if (res.status !== "confirmed") {
          if (res.status !== "superseded" && draftFrame.current === answeredBy)
            toast(
              t(
                res.error?.code === "send_still_running"
                  ? "drafts.resolveStillRunning"
                  : "drafts.resolveFailed",
              ),
            );
          return;
        }
        if (!reopen || draftFrame.current !== answeredBy) return;
        const current = engine.confirmedDraft(draftId);
        if (!current || current === starting || current.status !== "draft") return;
        const stillCurrent = () =>
          engine.confirmedDraft(draftId) === current &&
          engine.read().get<EngineDraft>("draft", draftId) === current &&
          !sendRecordsNaming(COMPOSE_SEND_KEY, draftId, session, scope).some((record) => record.unverified);
        if (stillCurrent()) openDraft(current, undefined, stillCurrent);
      } finally {
        answering.delete(draftId);
      }
    },
  );
  const resolveHeldSend = useCallback(
    (draftId: string, outcome: "arrived" | "not_arrived") => {
      const shown = drafts.find((d) => d.id === draftId);
      if (shown) void answerHeldDraft(shown, outcome);
    },
    [drafts, answerHeldDraft],
  );
  const sendAgain = useStableCallback((d: EngineDraft) => {
    void answerHeldDraft(d, "not_arrived", true);
  });
  /**
   * ── WHERE A LANE'S REPLY HAS GOT TO, THE ROW INCLUDED ───────────────────────────────────
   *
   * `mailSend.stateOf` alone reads the durable RECORD, which a sweep, a seven-day TTL or another
   * device can leave this browser without — and the reply reported in the field had been held for
   * a month. The server's `unverified` on the row is the witness that outlives all three, so the
   * same projection the compose form renders through is applied here.
   *
   * A forward's lane (`fwd:<id>`) names no reply row, so it passes through untouched.
   */
  const replySendState = useStableCallback((lane: string): SendState => {
    if (pressRows.current.has(lane)) {
      const plan = mailSend.stateOf(`later:${lane}`);
      if (plan.phase === "sending") return plan;
    }
    const state = replyDockState(engine, mailSend.stateOf(lane), lane);
    const row = heldReplyRow(lane);
    if (row === null) return state;
    return heldRowUnverified(
      state,
      row,
      holdOf(engine, { lane, draftId: row, session: null }, scope),
      null,
      lane,
    );
  });
  /**
   * THE LAST REFUSED DISCARD, AND WHY — rendered by the Drafts list in that row as a sentence and
   * focused there. Stamped rather than cleared: the effect that reads it fires once per press, and
   * a value left standing can only be re-read by another press, which carries its own stamp.
   */
  const [discardRefusal, setDiscardRefusal] = useState<DiscardRefusal | null>(null);
  /** Capture the editors bound to this row before withdrawing its first save removes their claim. */
  const discardEditorsOf = useStableCallback(
    (draftId: string, heldRow: string | null, row?: EngineDraft, create: string | null = null) => {
      const composer =
        create !== null
          ? autosave.holdsCreate(create)
          : releaseDraftIdRef.current === draftId || heldRow === draftId;
      const epoch = composer ? autosave.epochNow() : null;
      const lanes = new Map<string, number>();
      const remember = (lane: string) => lanes.set(lane, replyAutosave.bindingOf(lane));
      for (const [lane, seed] of replySeedDrafts.current) if (seed === draftId) remember(lane);
      for (const [lane, held] of replyRows.current) if (held.row === draftId) remember(lane);
      for (const lane of [
        row?.inReplyToMessageId,
        row?.forwardOfMessageId ? inlineForwardKey(row.forwardOfMessageId) : null,
      ]) {
        if (
          lane &&
          (readReplyMeta(lane, scope).row?.id === draftId ||
            (create !== null && replyAutosave.owns(lane, create)))
        )
          remember(lane);
      }
      const clearCompose = (withdrawn = false) => {
        if (epoch === null || autosave.epochNow() !== epoch) return;
        if (withdrawn) void autosave.discard();
        else releaseBindingRef.current();
        draftReply?.forget(NEW_LETTER);
        setCompose(EMPTY_COMPOSE);
        clearComposeDraft(scope);
        setComposeCloseRefusal(null);
      };
      const clearAll = (withdrawn = false) => {
        clearCompose(withdrawn);
        for (const [lane, binding] of lanes) {
          if (replyAutosave.bindingOf(lane) !== binding) continue;
          replySeedDrafts.current.delete(lane);
          replyRows.current.delete(lane);
          replyAutosave.forget(lane);
          draftReply?.forget(lane);
          clearReplyLane(lane, scope);
          setReplyTo((cur) =>
            cur !== null && (replyModeRef.current === "forward" ? inlineForwardKey(cur) : cur) === lane
              ? null
              : cur,
          );
        }
      };
      return { clearAll, clearCompose };
    },
  );
  const discardHandle = useStableCallback((listed: string, original?: EngineDraft) => {
    const row = engine.read().get<EngineDraft>("draft", listed) ?? original;
    return row === undefined ? null : handleOf(engine, row);
  });
  const decideDraftDiscard = useStableCallback((listed: string) => {
    const handle = discardHandle(listed);
    const draftId = handle?.kind === "row" ? handle.id : listed;
    const heldRow = readComposeRow(scope);
    const decision = discardDecision(
      holdOf(
        engine,
        {
          lane: COMPOSE_SEND_KEY,
          draftId,
          session: heldRow === draftId ? composeSessionId(scope) : null,
        },
        scope,
      ),
    );
    return decision.kind === "refuse" ? decision : ({ kind: "go" } as const);
  });

  const waitingForDiscard = useStableCallback((listed: string) => {
    const handle = discardHandle(listed);
    const draftId = handle?.kind === "row" ? handle.id : listed;
    return (engine.waitingSends?.() ?? []).filter(
      (w) => w.draftId === draftId || (w.draftId === null && w.paintId === listed),
    );
  });
  const withdrawDraftWaiting = useStableCallback(async (listed: string): Promise<WithdrawResult> => {
    const waiting = waitingForDiscard(listed);
    if (!waiting.length) return "none";
    for (const w of waiting) {
      const said = await mailSend.withdrawKey(w.key);
      if (said === "already_sent") return "already_sent";
      if (said !== "close") return "unknown";
    }
    return waiting.every((w) => w.draftId === null) ? "placeholder-withdrawn" : "withdrawn";
  });

  const discardConflict = useStableCallback(async (id: string, code: "draft_changed" | "not_found") => {
    await engine.syncOnce().catch(() => undefined);
    const latest = engine.confirmedDraft?.(id) ?? engine.read().get<EngineDraft>("draft", id);
    return draftWasSent(latest) || code === "not_found" ? "settled" : "changed";
  });
  const reportQueuedDiscard = useStableCallback(
    (id: string, result: MutationResult, frame: typeof draftFrame.current) => {
      if (draftFrame.current !== frame) return;
      const code = result.error?.code;
      const current = engine.confirmedDraft?.(id);
      if (current && updates.refusedTwice(current)) {
        toast(t("drafts.discardReview"));
        return;
      }
      if (code === "draft_changed" || code === "not_found") {
        void discardConflict(id, code).then((outcome) => {
          if (draftFrame.current === frame)
            toast(t(outcome === "settled" ? "drafts.discardSettled" : "drafts.discardChanged"));
        });
      } else if (result.status === "confirmed") {
        toast(t("drafts.reportDiscarded"));
      } else if (code === "discard_unsupported") {
        toast(t("drafts.discardUnsupported"));
      }
    },
  );

  const discardLocalLetter = useStableCallback((listed: string): DiscardResult => {
    const letter = localLetters.find((item) => item.id === listed);
    if (!letter || !allowLetter(letter, "discard") || !letter.remove()) return { kind: "changed" };
    refreshLetters();
    return { kind: "applied" };
  });

  /** The same final check and delete for an editor's immediate Discard and a list's expiring Undo. */
  const discardDraftRow = useStableCallback(
    async (press: DiscardPress, original?: DraftDiscardTarget, check = false): Promise<DiscardResult> => {
      const files = typeof press === "string" ? undefined : press;
      const listed = typeof press === "string" ? press : press.id;
      if (listed.startsWith("local-compose:")) return discardLocalLetter(listed);
      if (check && !original) return { kind: "refused", refusal: undefined };
      const discardingBy = draftFrame.current;
      const saving = updates.get(listed);
      if (saving) await saving.done;
      if (draftFrame.current !== discardingBy) return { kind: "silent" };
      const mirror = engine.read().get<EngineDraft>("draft", listed);
      const current = mirror && updates.latestRow(mirror);
      const shown = check ? (updates.afterSave(listed, original?.saveTicket) ?? original) : undefined;
      if (shown && draftWasSent(current)) return { kind: "settled" };
      if (shown && current && draftChanged(shown, current)) return { kind: "changed" };
      const listedRow = current ?? original;
      const handle = listedRow ? handleOf(engine, listedRow) : null;
      let draftId = handle?.kind === "row" ? handle.id : listed;
      let clearCreateEditors: ((withdrawn?: boolean) => void) | undefined;
      if (handle?.kind === "create") {
        const initial = decideDraftDiscard(listed);
        if (initial.kind === "refuse") return { kind: "blocked", why: initial.why };
        if (waitingForDiscard(listed).length) return { kind: "blocked", why: "still-sending" };

        clearCreateEditors = discardEditorsOf(listed, readComposeRow(scope), current, handle.key).clearAll;
        const answer = await engine.withdrawQueued?.(handle.key);
        if (answer === "withdrawn") {
          if (!shown || draftFrame.current === discardingBy) clearCreateEditors(true);
          return { kind: "applied" };
        }
        // Only the server ID can go on the wire.
        const made =
          answer === "on_the_wire"
            ? await engine.settledDraftCreate(handle.key)
            : landedOf(engine, handle.key)?.id;
        if (!made) return { kind: "refused", refusal: undefined };
        draftId = made;
      }
      if (shown && draftFrame.current !== discardingBy) return { kind: "silent" };
      const row = engine.read().get<EngineDraft>("draft", draftId);
      const target = discardTarget(engine, updates, draftId, row, shown, files);
      if (!target) return { kind: "changed" };
      const { version, revision, confirmedRow } = target;
      // A send may have started while a create was finishing. Check the actual row at deletion.
      const decision = decideDraftDiscard(draftId);
      if (decision.kind === "refuse") return { kind: "blocked", why: decision.why };
      if (waitingForDiscard(draftId).length) return { kind: "blocked", why: "still-sending" };
      const heldRow = readComposeRow(scope);
      const session = heldRow === draftId ? composeSessionId(scope) : null;
      const { clearAll, clearCompose } = discardEditorsOf(draftId, heldRow, row);
      const composeAtPress = composeRef.current;
      const releaseRefusedCompose = () => {
        if (shown && draftFrame.current === discardingBy && composeRef.current === composeAtPress)
          clearCompose();
      };
      if (!shown) clearAll();
      ownDraftDiscard(draftId, true);
      let queued = false;
      try {
        const release = captureDraftSendRelease(draftId, session);
        const confirmed = () => {
          clearEndedComposeCopies(
            { draftId, session },
            scope,
            confirmedRow?.contentRevision === revision ? confirmedRow : undefined,
          );
          if (!shown || draftFrame.current === discardingBy) {
            if (shown) clearAll();
            clearCreateEditors?.();
          }
          release();
          writeReplyMeta(`draft:${draftId}`, {}, scope);
          discardingBy?.undoFiles.delete(draftId);
        };
        const res = await updates.discard(
          draftId,
          version,
          async (version, onSettled) => {
            const res = await engine.mutate({ kind: "draft_discard", draftId, ...version }, { onSettled });
            queued = res.status !== "awaiting_organizer" && pressVerdict(res).kind === "queued";
            return res;
          },
          () =>
            draftFrame.current === discardingBy &&
            decideDraftDiscard(draftId).kind === "go" &&
            !waitingForDiscard(draftId).length,
          (result) => {
            files?.answer(result);
            ownDraftDiscard(draftId, false);
            if (result.status === "confirmed") confirmed();
            if (!shown) return;
            if (result.error?.code === "send_recorded") releaseRefusedCompose();
            reportQueuedDiscard(draftId, result, discardingBy);
          },
          original?.saveTicket,
          files,
        );
        files?.answer(res);
        if (res.status === "rolled_back" && res.error?.code === "send_recorded") {
          releaseRefusedCompose();
          return { kind: "blocked", why: "still-sending" };
        }
        const refused = engine.confirmedDraft?.(draftId);
        if (res.error?.code === "draft_changed" && refused && updates.refusedTwice(refused)) {
          toast(t("drafts.discardReview"));
          return { kind: "silent" };
        }
        if (res.error?.code === "draft_changed" || (shown && res.error?.code === "not_found")) {
          const kind = await discardConflict(draftId, res.error.code);
          if (shown && draftFrame.current !== discardingBy) return { kind: "silent" };
          return { kind };
        }
        if (res.status === "confirmed") confirmed();
        return pressVerdict(res);
      } finally {
        if (!queued) ownDraftDiscard(draftId, false);
      }
    },
  );

  const discardDraft = useStableCallback(async (listed: DiscardPress) => {
    const id = typeof listed === "string" ? listed : listed.id;
    // With no waiting send the editors must empty during this press, before discardReply checks the binding.
    try {
      const withdrawn = waitingForDiscard(id).length ? await withdrawDraftWaiting(id) : "none";
      if (withdrawn === "already_sent" || withdrawn === "unknown") {
        setDiscardRefusal({
          draftId: id,
          why: withdrawn === "already_sent" ? "still-sending" : "cancel-unknown",
          at: Date.now(),
        });
        return;
      }
      if (withdrawn === "placeholder-withdrawn") {
        toast(t("drafts.discardedNotSent"));
        return;
      }
      const v = await discardDraftRow(listed);
      switch (v.kind) {
        case "blocked":
          setDiscardRefusal({ draftId: id, why: v.why, at: Date.now() });
          return;
        case "settled":
          toast(t("drafts.discardSettled"));
          return;
        case "changed":
          toast(t("drafts.discardChanged"));
          return;
        case "refused": {
          const reason = v.refusal?.message?.trim();
          toast(reason ? t("drafts.discardRefused", { reason }) : t("drafts.discardRefusedUnnamed"));
          return;
        }
        case "queued":
          toast(t(v.wait === "organizer" ? "drafts.discardAwaitingOrganizer" : "drafts.discardQueued"));
          return;
        case "applied":
          if (withdrawn === "withdrawn") toast(t("drafts.discardedNotSent"));
          return;
        case "silent":
          return;
        default: {
          const unhandled: never = v;
          return unhandled;
        }
      }
    } catch {
      toast(t("drafts.discardRefusedUnnamed"));
    }
  });
  /* `autosave.draftId` goes on the mutation, so Send uses the row autosave already wrote instead
     of creating a second one — the whole point of one draft from first keystroke to delivery. */
  /* THE ORIGINAL'S FILES ON A COMPOSED FORWARD — the form's own list, else the bound row's, so another
     device's choice is honoured live until something is removed here (`forward-files.ts`). */
  const composeRowParts =
    autosave.draftId !== null ? (drafts.find((x) => x.id === autosave.draftId)?.forwardParts ?? null) : null;
  const composeForward = useForwardFiles(engine, compose.forwardOf ?? null, {
    kept: compose.forwardParts ?? composeRowParts,
    addedBytes: totalBytes(compose.attachments ?? []),
    maxMessageBytes: composeFrom.maxMessageBytes,
    refusedCode: mailSend.stateOf(COMPOSE_SEND_KEY).code ?? null,
  });
  const composeWire = composeForward?.wire;
  const composeWireKey = composeWire === undefined ? "" : composeWire.join(",");
  const plan = useMemo(
    () => composePlan({ ...compose, forwardParts: composeWire ?? null }, composeMailbox, autosave.draftId),
    // `composeWireKey` stands for the list, which is a fresh array each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compose, composeMailbox, autosave.draftId, composeWireKey],
  );
  /** A press refused for the forward's files: said in place of sending, until something changes. */
  const [composeForwardSaid, setComposeForwardSaid] = useState(false);
  const removeComposePart = useStableCallback((id: string) => {
    if (composeForward === null) return;
    const next = (compose.forwardParts ?? composeRowParts ?? composeForward.kept).filter((k) => k !== id);
    setComposeForwardSaid(false);
    onComposeFields({ ...composeRef.current, forwardParts: next });
  });
  const takeOfferedDraft = useStableCallback(async (id: string) => {
    const draft = engine.read().get<EngineDraft>("draft", id);
    if (id !== "draft-compose" || !draft || draft.accepted || draft.status !== "draft") return;
    const fields = composeRef.current;
    onComposeFields({
      ...fields,
      to: fields.to || formatRecipientChips(draft.to),
      cc: fields.cc || formatRecipientChips(draft.cc),
      subject: fields.subject || draft.subject,
      body: draft.body ?? fields.body,
      html: "",
      aiDraft: false,
    });
    await engine.mutate({ kind: "draft_accept", draftId: draft.id });
  });
  const detaching = useRef(false);
  const [detachingCompose, setDetachingCompose] = useState(false);
  const onComposeFields = useStableCallback((input: ComposeFields) => {
    if (detaching.current) return;
    /* The person's first change in the new letter ends the reload's wait (see `returningRow`): the old draft
       stays in Drafts, it does not open over the change. */
    composeTouched.current = true;
    returningRow.current = null;
    // The composer's own edit of a recipient line: typed text, unlike a door's prefill.
    const prev = composeRef.current;
    let next =
      input.recipientsTyped !== true &&
      (input.to !== prev.to || (input.cc ?? "") !== (prev.cc ?? "") || (input.bcc ?? "") !== (prev.bcc ?? ""))
        ? { ...input, recipientsTyped: true as const }
        : input;
    if (input.forwardSources?.length && input.attachments !== prev.attachments) {
      const removed = new Set(
        prev.attachments
          ?.filter((file) => !input.attachments?.includes(file))
          .map((file) => forwardSourceOf(file)?.id),
      );
      const forwardSources = input.forwardSources.filter(({ id }) => !removed.has(id));
      if (forwardSources.length !== input.forwardSources.length) next = { ...next, forwardSources };
    }
    if (input.missingAttachmentNames?.length && input.attachments !== prev.attachments) {
      const missing = [...input.missingAttachmentNames];
      for (const file of input.attachments ?? []) {
        if (forwardSourceOf(file) || prev.attachments?.includes(file)) continue;
        const index = missing.indexOf(file.filename);
        if (index >= 0) missing.splice(index, 1);
      }
      if (missing.length !== input.missingAttachmentNames.length)
        next = { ...next, missingAttachmentNames: missing };
    }
    if (next.attachments !== prev.attachments) keepChangedFiles(autosave.rowNow(), next.attachments);
    if (openedLocal.current === composeRef.current) openedLocal.current = next;
    composeRef.current = next;
    setCompose(next);
    writeComposeDraft(next, scope);
    if (next.attachments !== prev.attachments) composeFiles.changed(prev.attachments, next.attachments);
    if (
      next.holdMissingAttachments &&
      (next.attachments !== prev.attachments || next.missingAttachmentNames !== prev.missingAttachmentNames)
    )
      keepDraftRecovery(next);
    // The close's refusal was about the text as it stood; an edit makes it a stale sentence.
    setComposeCloseRefusal(null);
  });
  /**
   * The form's own edits: a typed word, a recipient, a sender. Each spreads the letter as the screen has it, so what
   * its files became since is taken from the letter as it stands, or a word typed as a file lands would take it off.
   */
  const onComposeEdit = useStableCallback((input: ComposeFields) => {
    const now = composeRef.current;
    const next = { ...input };
    if (now !== compose)
      for (const field of FILE_FIELDS)
        if (input[field] === compose[field]) Object.assign(next, { [field]: now[field] });
    onComposeFields(next);
  });
  /** The letter's files, read and set over the letter as it stands, ahead of the screen. */
  const composeAttached = useMemo(
    () => ({
      now: () => composeRef.current.attachments ?? NO_FILES,
      set: (attachments: ComposeAttachment[]) => onComposeFields({ ...composeRef.current, attachments }),
    }),
    [onComposeFields],
  );
  /** The letter's files on the account's server: one letter of this editor is one slot. */
  const composeFiles = useDraftFiles(engine, {
    slot: `compose:${autosave.editorEpochNow()}`,
    draftId: autosave.draftId,
    attachments: compose.attachments,
    restoring: autosave.restoringFiles,
    open: composerReady && !sendCarriesThis,
    add: (files) => {
      const current = composeRef.current;
      onComposeFields({ ...current, attachments: withJoined(current.attachments ?? [], files) });
    },
    drop: (files, missing) => {
      const current = composeRef.current;
      onComposeFields({
        ...current,
        ...(missing
          ? {
              missingAttachmentNames: [
                ...(current.missingAttachmentNames ?? []),
                ...files.map((file) => file.filename),
              ],
              holdMissingAttachments: true,
            }
          : {}),
        attachments: (current.attachments ?? []).filter((file) => !files.includes(file)),
      });
    },
    keptAfterAll: (file) => {
      const current = composeRef.current;
      onComposeFields({ ...current, attachments: withJoined(current.attachments ?? [], [file]) });
      toast(t("compose.fileNotRemoved", { filename: file.filename }));
    },
  });
  const forwardSources = compose.forwardSources;
  const pendingSources = useMemo(() => {
    const attached = new Set(compose.attachments?.map((file) => forwardSourceOf(file)?.id));
    return forwardSources?.filter(({ id }) => !attached.has(id)) ?? [];
  }, [forwardSources, compose.attachments]);
  const [sourceFailure, setSourceFailure] = useState<{
    pending: typeof pendingSources;
    allowance: number;
    size: boolean;
  } | null>(null);
  const forwardCap = letterCap(composeFrom.maxMessageBytes, attachmentLimit?.surface ?? "strict").bytes;
  const forwardBytes = forwardSources?.length ? totalBytes(compose.attachments ?? []) : 0;
  const allowance = forwardCap - forwardBytes;
  const sourceError =
    sourceFailure?.pending === pendingSources && sourceFailure.allowance === allowance ? sourceFailure : null;
  // Re-read through the same account and bounded source endpoint as the first forward.
  // The saved references keep Send blocked until every remaining original has its bytes.
  useEffect(() => {
    if (!composeVisible() || sendCarriesThis || !pendingSources.length || sourceError) return;
    const frame = draftFrame.current;
    let active = true;
    const stillHere = () =>
      active && draftFrame.current === frame && composeRef.current.forwardSources === forwardSources;
    void loadForwardSources(
      pendingSources,
      allowance,
      (id, maxBytes) => engine.fetchForwardSource(id, maxBytes),
      stillHere,
    )
      .then((files) => {
        if (!files || !stillHere()) return;
        const current = composeRef.current;
        onComposeFields({
          ...current,
          ...withForwardFiles(forwardSources ?? [], [...(current.attachments ?? []), ...files]),
        });
      })
      .catch((err: unknown) => {
        if (stillHere())
          setSourceFailure({
            pending: pendingSources,
            allowance,
            size: err instanceof MutationRejectedError && err.status === 413,
          });
      });
    return () => {
      active = false;
    };
  }, [
    engine,
    route.view,
    composeVisible,
    sendCarriesThis,
    pendingSources,
    sourceError,
    forwardSources,
    allowance,
    onComposeFields,
  ]);
  const removePendingSource = useStableCallback((id: string) => {
    const current = composeRef.current;
    onComposeFields({
      ...current,
      forwardSources: current.forwardSources?.filter((source) => source.id !== id),
    });
  });
  const originalNotes =
    sourceError?.size || allowance < 0
      ? t("write.forwarded.totalTooLarge", { limit: attachmentLimit?.size(forwardCap) ?? `${forwardCap} B` })
      : sourceError
        ? t("write.forwardSelection.unavailable")
        : pendingSources.length
          ? t("write.forwardSelection.loading")
          : null;
  /**
   * A SECOND PRESS AFTER `unverified` IS A FRESH SEND, AND IT HAS TO BUILD A FRESH ROW. The warning's contract
   * ("check your Sent folder before retrying") predates autosave, and autosave silently broke it for Compose: the
   * plan still carried the row's id, the row is `unverified`, and `SendService` refuses any key on a row past `draft`
   * — so the retry answered 409 "cannot be sent from status 'unverified'" forever. The press releases the stranded
   * row (kept, as the record of the unconfirmed first attempt — it is in Drafts saying so) and sends WITHOUT a row
   * id, so the adapter writes a fresh draft and a fresh reservation: exactly what the inline reply has always done.
   * When this send confirms, `onSendSettled` discards the stranded copy. AND THIS PATH IS NOT REACHED FOR A MESSAGE
   * THIS BROWSER IS STILL WAITING ON.
   */

  /**
   * "The next press is a deliberate fresh send" was the whole contract once and is no longer: while an unresolved
   * record names the message, `canSend` refuses the press, so there is no second press to build a row for. What
   * arrives here is a message with no such record — the stranded row above, or a record already resolved. A fresh
   * send of a message whose outcome nobody knows is precisely the duplicate delivery, and it is refused rather than
   * rebuilt.
   */
  const sendCompose = useStableCallback((sendAt?: string) => {
    if (pendingSources.length || allowance < 0 || requiredMissingAttachments(composeRef.current).length > 0)
      return;
    if (draftReply?.preview !== undefined && draftReply.messageId === NEW_LETTER) return;
    /**
     * THE SIGNATURE, DERIVED EXACTLY AS THE BLOCK RENDERS IT — the form's own state, the server-confirmed map, and
     * the SAME `composeFrom.mailboxId` the block was handed — sealed at this press by `withSignature`, so a send
     * mid-edit ships the block's current text and never a torn mix. `null` (struck, empty, sender stores none,
     * signatures not yet confirmed) leaves the mutation byte-identical to one built before signatures existed.
     * Deliberately NOT serialized into `plan.mutation` itself: `canSend` judges the TYPED body, and a signature must
     * never light Send up over an empty message.
     */

    /**
     * SEND LATER (mail 0077) is the SAME press with `sendAt` on the mutation — the one send machine keeps its lock
     * and its rules, the adapter turns the field into an appointment instead of a delivery, and the recovery branch
     * below applies identically (a recovered unverified message may be scheduled as legitimately as it may be
     * resent).
     */
    // A forward whose files are still being read, or too large, answers in words and sends nothing.
    if (composeForward?.refusal) {
      setComposeForwardSaid(true);
      return;
    }
    if (sendNeedsContent(plan.mutation)) return;
    const sigText = effectiveSignature(
      compose.sig ?? SIG_FOLLOWING,
      consent.signaturesKnown ? consent.signatures : {},
      composeFrom.mailboxId,
    );
    // The markup half, same state, same resolved sender (mail 0098) — see the reply arm above.
    const sigHtml = effectiveSignatureHtml(
      compose.sig ?? SIG_FOLLOWING,
      consent.signaturesKnown ? consent.signaturesHtml : {},
      composeFrom.mailboxId,
    );
    // The version the words on screen are based on rides too: the send's save states it, so a row
    // moved elsewhere refuses the edit and sends nothing.
    const withWhen = (m: MailSendMutation): MailSendMutation => {
      const at = sendAt ? { ...m, sendAt } : m;
      const based = autosave.baseNow();
      return based !== null && at.draftId ? { ...at, ifContentRevision: based } : at;
    };
    /**
     * NO FRESH-KEY RESEND AFTER AN UNVERIFIED SEND. This used to shed the draft id and send again. Every part of that
     * was the duplicate: a send with no draft id creates a NEW draft, `useMailSend` mints a NEW key for it, and the
     * server's uniqueness is `(account_id, idempotency_key)` — so the second reservation collides with nothing and
     * both can deliver the same message. `unverified` is terminal-UNKNOWN, not failed. The reservation may already
     * have gone. The send therefore parks: `canSend` refuses while the phase stands, the durable lock keeps the
     * original key rather than releasing it, and the person is shown that it needs checking. A retry that reuses the
     * key is safe; nothing here may invent a new one.
     */
    /* HEALTHY, AND NOT SEND LATER: the composer lets go once the send is on disk and the sidebar's foot
       finishes it. The form, the buffer and the session stay bound to this message until it settles.
       Its press is kept for the files a door back to its row would otherwise lose (`handedPress`). */
    const handOff =
      !sendAt && undoSendMs === undefined && mayHandOffFor?.(composeMailbox ?? null) === true
        ? (m: MailSendMutation): void => {
            handedPress.current.set(COMPOSE_SEND_KEY, { m, row: null });
            composeHandedOff.current = true;
            if (routeViewRef.current !== "compose") return;
            go("ohbox", { open: null });
          }
        : undefined;
    const row = autosave.rowNow();
    const firstSave = autosave.firstSave();
    const pressed =
      row !== null
        ? { ...plan.mutation, draftId: row }
        : firstSave !== null
          ? { ...plan.mutation, draftCreateKey: firstSave.key, draftCreateAt: firstSave.at }
          : plan.mutation;
    const pressOpts = {
      ...(handOff ? { handOff } : {}),
      ...(sigText !== null ? { signed: { text: sigText, html: sigHtml } } : {}),
      ...(undoSendMs !== undefined ? { undoMs: undoSendMs, undoAfterPaint: true } : {}),
    };
    const composePressed = withWhen(withSignature(pressed, sigText, sigHtml));
    // The files as this press may take them; one of them only on another device still: the letter says so and waits.
    const composeLeaves = composeFiles.press(
      shownUnder(composePressed, composeFrom.mailboxId, senderNameShown),
    );
    if (composeLeaves === null) return;
    if (mailSend.send(composeLeaves, pressOpts)) {
      takeBack.leaves(row);
      noteOutgoing(COMPOSE_SEND_KEY, composePressed, null);
      lastComposePress.current = pressed;
      autosave.sending(firstSave?.key);
      handedPress.current.delete(COMPOSE_SEND_KEY);
      composeHandedOff.current = false;
      composeLeft.current = false;
    }
  });

  /**
   * ABANDONING THE COMPOSE — the row, the buffer and the form, in that order. `ComposeView` decides whether to ask
   * first (`worthSaving`); this is what happens once the answer is yes, and it has to be the shell's because the
   * draft id is. All three copies of the message are named here on purpose — the account row (`autosave.discard`),
   * the `localStorage` scratch buffer (`clearComposeDraft`) and the in-memory form — because leaving any one of them
   * is a message the user threw away coming back: the row would sit in Drafts, and the buffer would refill the form
   * the next time Compose opened. `discard` is not awaited. It is fire-and-forget for the same reason `discardDraft`
   * above is: the delete is queued through the engine, which owns the retry, and holding the view open until the wire
   * answers would make leaving a message feel like a network operation.
   */
  /** Whether Discard would keep the composer's row, and why — the question and the press ask it. */
  const discardKeepsCompose = useStableCallback(
    (row = autosave.draftId ?? readComposeRow(scope)): "held" | "unknown" | null => {
      return discardKeepsRow(
        holdOf(engine, { lane: COMPOSE_SEND_KEY, draftId: row, session: composeSessionId(scope) }, scope),
        row,
      );
    },
  );
  /**
   * Discard keeps the editor's words for Undo. An untransmitted delete can be withdrawn and the
   * restored editor can bind its original revision. If the delete has left, Undo keeps the words
   * as a new draft. An unresolved send still holds its row.
   */
  const abandonCompose = useStableCallback((undo: boolean) => {
    const snapshot = composeRef.current;
    const guard = undo
      ? fileDiscard(engine, autosave.rowNow(), snapshot.attachments, autosave.baseNow())
      : undefined;
    const binding = autosave.epochNow();
    const saved = guard && autosave.holdsOnScreen();
    const closesSentLetter = autosave.elsewhere?.why === "sent" && !autosave.elsewhere.typedSince;
    void (async () => {
      /**
       * CANCEL CANCELS, AND THE SEND IS THE FIRST THING IT CANCELS. A queued send is an intent
       * standing on the outbox, which the next reconnect or the next boot delivers; abandoning
       * the compose used to leave it there, so a message somebody had cancelled still went.
       * Withdrawn before the row and the buffer go, or it would race its own cleanup.
       *
       * `already_sent` withdraws nothing — the request has left this device — so the compose
       * stays as it is and the reader is told. Emptying the form over a delivery nobody can take
       * back would be the product claiming to have cancelled something it did not.
       */
      /* ONLY THIS MESSAGE'S SEND: the composer may hold the next message while the last one waits on
         the outbox (the hand-off left it at the press), and throwing this one away withdraws nothing
         of that one's. */
      const own = mailSend.pressHere(COMPOSE_SEND_KEY);
      const said = own ? await mailSend.withdraw(COMPOSE_SEND_KEY) : "close";
      if (said === "already_sent") {
        toast(t("compose.cancelAlreadySent"));
        return;
      }
      // Nothing was cancelled: the compose stays as it is, and pressing again asks again.
      if (said === "unknown") {
        toast(t("compose.cancelUnknown"));
        return;
      }
      // The server could not be asked about a send that may have left: held, and the Cancel stays owed.
      if (said === "unreachable") {
        toast(t("compose.cancelUnreachable"));
        return;
      }
      /* A HELD ROW IS KEPT, AND THE PRESS SAYS SO — `discard` releases it rather than deleting it,
         and closing in silence after a question that promised a delete left the person thinking it
         was gone. Asked before the discard, which spends the binding it reads. */
      if (
        guard &&
        (binding !== autosave.epochNow() || snapshot !== composeRef.current || guard.id !== autosave.rowNow())
      )
        return;
      const keeps = discardKeepsCompose();
      // A discard retires its proposal. Undo can still restore a purchase that has yet to answer.
      draftReply?.forget(NEW_LETTER);
      // This message's own press, withdrawn or thrown away with it, owes no door anything.
      if (own) handedPress.current.delete(COMPOSE_SEND_KEY);
      takeBack.leaves(autosave.rowNow());
      const discarding = guard ? autosave.discard(guard) : autosave.discard();
      if (keeps !== null) toast(t(keeps === "held" ? "compose.discardHeld" : "compose.discardUnknown"));
      else if (undo && (worthSaving(snapshot) || (snapshot.attachments?.length ?? 0) > 0)) {
        const frame = draftFrame.current;
        const back = (): void => {
          if (draftFrame.current !== frame) return;
          // Until the editor takes over, a reload can recover the words without the discarded row.
          const copy = guard ? keepSwitchCopy(scope, null, snapshot, null) : null;
          const open = async (): Promise<void> => {
            const withdraw = await discarding.catch(() => undefined);
            if (draftFrame.current !== frame || (!guard && !(await mayReplace(snapshot)))) return;
            const before = composeRef.current;
            const restore = await withdraw?.();
            if (draftFrame.current !== frame) return;
            if (guard && !restore && saved) {
              copy?.remove();
              return;
            }
            const fields: ComposeFields =
              guard && !restore
                ? {
                    ...snapshot,
                    attachments: snapshot.attachments?.filter((file) => forwardSourceOf(file) !== undefined),
                    missingAttachmentNames: missingComposeFiles(snapshot),
                    holdMissingAttachments: true,
                  }
                : snapshot;
            const current = composeRef.current;
            const epoch = autosave.epochNow();
            if ((guard || current !== before) && !(await mayReplace(fields))) return;
            if (draftFrame.current !== frame) return;
            if (guard && (epoch !== autosave.epochNow() || current !== composeRef.current)) {
              toast(t("compose.discardUndoUnsaved"), { action: t("compose.restoreDraft"), onAction: back });
              return;
            }
            if (guard && restore?.draftId && (!guard.unchanged() || discardKeepsCompose(restore.draftId)))
              return;
            if (replaceComposer(fields)) copy?.remove();
            if (restore && discardKeepsCompose(restore.draftId) === null) restore.bind(snapshot);
            draftReply?.restore(NEW_LETTER);
            go("compose");
          };
          void open().finally(copy?.release);
        };
        if (!closesSentLetter) {
          toast(t("compose.toastDiscard"), {
            action: t("ohbox.undo"),
            duration: UNDO_MS,
            undo: true,
            onAction: back,
          });
        }
      }
      setCompose(EMPTY_COMPOSE);
      clearComposeDraft(scope);
      setComposeCloseRefusal(null);
      // Discard removes this compose entry. Replacing it keeps browser Back on the source
      // letter instead of reopening the now-empty composer we just cleared.
      go("ohbox", { replace: true });
    })();
  });
  const cancelCompose = useStableCallback(() => abandonCompose(false));
  const discardCompose = useStableCallback(() => abandonCompose(true));
  /**
   * One turn per removal press, letter and reply alike: an Undo belongs to the removal that made it. A
   * later removal anywhere moves the turn, so an older report's Undo writes nothing.
   */
  const sigUndoTurn = useRef(0);
  /**
   * TAKING THE SIGNATURE OFF THIS LETTER, with its Undo. The letter's state before the press is held, and the report
   * offers it back for the undo window: Undo writes that state back exactly as it stood — a following signature,
   * including its formatting, comes back as it was written; an edited one comes back with its words.
   */
  const removeComposeSig = useStableCallback(() => {
    const letter = composeRef.current;
    const prior = letter.sig;
    const turn = ++sigUndoTurn.current;
    onComposeFields({ ...letter, sig: { kind: "removed" } });
    toast(t("compose.signatureRemoved"), {
      action: t("ohbox.undo"),
      duration: UNDO_MS,
      // Undo belongs to the letter standing without its signature at the press: once it has been sent or
      // discarded, there is no letter to write back into, and nothing is.
      onAction: () => {
        if (sigUndoTurn.current !== turn) return;
        if (composeRef.current.sig?.kind !== "removed") return;
        onComposeFields({ ...composeRef.current, sig: prior });
      },
    });
  });
  /**
   * THE REPLY'S DISCARD, with its Undo. The open lane is read whole first. A lane with a row goes through
   * `discardDraft` (its holds and refusals stand; a refusal keeps the lane and offers nothing back); a lane with words
   * alone is forgotten as `discardEditorsOf` forgets one. Undo opens the reply again and puts each part back through the
   * composition's own setters; the reply's autosave then keeps them as a new row. A send on its way is never discarded.
   */
  const replyDiscardSnapshot = (mode: "reply" | "forward") => {
    return {
      all: replyAll,
      body: replyBody,
      envelope: replyEnvelope,
      foldedPeople,
      from: replyFromId,
      sig: replySig,
      subject: replySubjectEdit,
      files: replyAttachments,
      missing: missingReplyFiles,
      parts: mode === "forward" ? fwdKept : null,
      people: laneEnvelope,
    };
  };
  const restoreDiscardedReply = (
    id: string,
    lane: string,
    mode: "reply" | "forward",
    snapshot: ReturnType<typeof replyDiscardSnapshot>,
    kept: OwnText | undefined,
    withFiles: boolean,
  ): void => {
    // The discard forgot this reply's versions, so they are written back with its words.
    setReplyBody(snapshot.body);
    writeReplyDraft(lane, snapshot.body, scope, kept);
    if (kept) draftReply?.keep(kept);
    setReplyEnvelope(snapshot.envelope);
    setFoldedPeople(snapshot.foldedPeople);
    setReplyFromId(snapshot.from);
    onReplySig(snapshot.sig);
    if (snapshot.subject !== null) onReplySubject(snapshot.subject);
    if (mode === "reply" || withFiles)
      keepReplyFileNames(lane, [...snapshot.missing, ...snapshot.files.map((file) => file.filename)]);
    setReplyAttachments(snapshot.files);
    if (mode === "forward" && snapshot.people?.lane === lane) {
      const { envelope, envelopeText } = snapshot.people;
      const by = writtenHere(snapshot.body);
      writeReplyMeta(lane, { ...readReplyMeta(lane, scope), envelope, envelopeText, by }, scope);
    }
    if (mode === "forward" && snapshot.parts !== null) {
      setReplyForwardParts(snapshot.parts);
      writeReplyMeta(lane, { ...readReplyMeta(lane, scope), forwardParts: snapshot.parts }, scope);
    }
    if (mode === "reply") draftReply?.restore(id);
  };

  const keepReplyCopy = (
    frame: typeof draftFrame.current,
    form: ReplyDraftForm | null,
    snapshot: ReturnType<typeof replyDiscardSnapshot>,
    kept: OwnText | undefined,
    back: () => void,
    source?: string,
  ): void => {
    if (draftFrame.current !== frame) return;
    const retry = () =>
      toast(t("compose.discardUndoUnsaved"), { action: t("compose.restoreDraft"), onAction: back });
    if (form === null) {
      retry();
      return;
    }
    const key = crypto.randomUUID();
    const names = [...snapshot.missing, ...snapshot.files.map((file) => file.filename)];
    const draftVersions = kept === undefined ? undefined : { ...kept, [kept.shown]: snapshot.body };
    const meta: ReplyEditorMeta = {
      sig: snapshot.sig.kind === "following" ? undefined : snapshot.sig,
      recipientText: unfinishedRecipients(snapshot.envelope),
      recovery:
        draftVersions || names.length
          ? {
              draftVersions,
              ...(names.length ? { missingAttachmentNames: names, holdMissingAttachments: true } : {}),
            }
          : undefined,
    };
    const keepCreateReceipt = keepUndoCopy(key, meta, scope);
    void engine.mutate(saveReplyDraft(form, null, undefined, source), {
      key,
      keepCreateReceipt,
      onSettled: (result) => {
        if (draftFrame.current !== frame) return;
        if (result.status !== "confirmed" || !result.entityId) {
          forgetUndoCopy(key, scope);
          if (result.status !== "superseded") retry();
          return;
        }
        const row = engine.confirmedDraft?.(result.entityId);
        const files =
          source && row
            ? snapshot.files.filter((file) => {
                const mark = serverFileOf(file);
                return mark?.here !== false || row.files?.some((other) => other.id === mark.id);
              })
            : snapshot.files;
        if (files.length) frame?.undoFiles.set(result.entityId, files);
        finishUndoCopy(engine, key, result.entityId, scope, meta);
        toast(t("compose.discardUndoKept"));
      },
    });
  };

  const discardReply = useStableCallback(() => {
    const id = replyToRef.current;
    if (id === null) return;
    const mode = replyModeRef.current;
    const lane = mode === "forward" ? inlineForwardKey(id) : id;
    if (SEND_IN_FLIGHT_PHASES.has(mailSend.stateOf(lane).phase)) return;
    const kept = mode === "reply" ? draftReply?.own.get(id) : undefined;
    const snapshot = replyDiscardSnapshot(mode);
    const form = mode === "forward" ? forwardForm : replyForm;
    const frame = draftFrame.current;
    const row =
      replyRows.current.get(lane)?.row ??
      replySeedDrafts.current.get(lane) ??
      readReplyMeta(lane, scope).row?.id ??
      null;
    const guard = fileDiscard(engine, row, snapshot.files, row && replyBaseOf(lane, row));
    const saved = guard && form && replyAutosave.saved(form);
    let discarding: Promise<void> | undefined;
    if (row !== null) {
      discarding = discardDraft(guard ?? row);
      // Refused at once: the lane still holds its row, the refusal stands in `discardRefusal`, nothing comes back.
      if (replyRows.current.get(lane)?.row === row || replySeedDrafts.current.get(lane) === row) return;
    } else {
      replyAutosave.forget(lane);
      clearReplyLane(lane, scope);
    }
    setReplyTo((cur) => (cur === id ? null : cur));
    // A discarded reply's own text, kept beside a draft of it, goes with it; Undo puts it back.
    if (mode === "reply") draftReply?.forget(id);
    const hasRecipients =
      snapshot.envelope !== null && Object.values(snapshot.envelope).some((line) => line.trim() !== "");
    if (
      isRichEmpty(snapshot.body) &&
      snapshot.files.length === 0 &&
      snapshot.missing.length === 0 &&
      !hasRecipients &&
      snapshot.parts === null &&
      snapshot.subject === null &&
      snapshot.sig.kind !== "edited" &&
      !alternateOf(kept)
    )
      return;
    const binding = replyAutosave.bindingOf(lane);
    const restore = (outcome?: "deleted" | "withdrawn" | "refused"): void => {
      if (draftFrame.current !== frame) return;
      const open = guard
        ? replyToRef.current !== null || binding !== replyAutosave.bindingOf(lane)
        : replyToRef.current === id && replyModeRef.current === mode;
      const source = outcome === "deleted" ? guard?.id : undefined;
      const keepCopy = () => keepReplyCopy(frame, form, snapshot, kept, back, source);
      const keepWords = () => {
        if (!saved) keepReplyCopy(frame, form, { ...snapshot, files: [] }, kept, back);
      };
      if (outcome === "refused") return keepWords();
      const stored = readReplyMeta(lane, scope);
      const accountDraft = accountReplyRow(lane);
      if (
        open ||
        !isRichEmpty(readReplyDraft(lane, scope)) ||
        (accountDraft !== null && accountDraft.id !== row) ||
        stored.row ||
        stored.creates?.length ||
        stored.envelope ||
        stored.forwardParts ||
        stored.subject !== undefined ||
        stored.sig?.kind === "edited"
      ) {
        if (outcome === "withdrawn") keepWords();
        else keepCopy();
        return;
      }
      if (outcome === "withdrawn" && guard) {
        if (!guard.unchanged() || decideDraftDiscard(guard.id).kind !== "go") return keepWords();
        replyRows.current.set(lane, { row: guard.id, rev: guard.revision, seen: false });
      }
      const apply = () => {
        if (draftFrame.current !== frame) return;
        if (guard && (binding !== replyAutosave.bindingOf(lane) || (source && laneRowOf(lane)))) {
          if (source) keepCopy();
          else keepWords();
          return;
        }
        if (source) replyAutosave.restoreFiles(lane, source);
        restoreDiscardedReply(id, lane, mode, snapshot, kept, !!guard);
      };
      undoneReply.current = { lane, apply };
      if (mode === "forward") openForward(id);
      else openReply(id, snapshot.all);
    };
    const back = (): void => {
      if (!guard || !discarding) return restore();
      void discarding.then(() => guard.undo(() => ownDraftDiscard(guard.id, false))).then(restore);
    };
    toast(t("compose.toastDiscard"), {
      action: t("ohbox.undo"),
      duration: UNDO_MS,
      undo: true,
      onAction: back,
    });
  });
  /**
   * TAKING THE SIGNATURE OFF THIS REPLY, with its Undo: the same door as the new letter's, held for the open lane.
   * The lane open at the press is held with the prior state: Undo belongs to that reply alone — if the lane has
   * closed or moved to another letter in the undo window, nothing is written, and the other reply keeps its own.
   */
  const removeReplySig = useStableCallback(() => {
    const id = replyToRef.current;
    if (id === null) return;
    const mode = replyModeRef.current;
    const prior = replySig;
    const turn = ++sigUndoTurn.current;
    onReplySig({ kind: "removed" });
    toast(t("compose.signatureRemoved"), {
      action: t("ohbox.undo"),
      duration: UNDO_MS,
      onAction: () => {
        if (sigUndoTurn.current !== turn) return;
        if (replyToRef.current !== id || replyModeRef.current !== mode) return;
        onReplySig(prior);
      },
    });
  });

  /**
   * LEAVING THE COMPOSER SAVES WHAT IS IN IT FIRST — Escape and the close control, the two exits
   * that are NOT a discard. "Saved to your drafts after a moment" was false for the length of the
   * debounce: Escape inside those two seconds cancelled the armed save with its timer. The write
   * is AWAITED here so a refusal can keep the composer standing with a sentence rather than close
   * over a message nothing holds; `flush` is the pause's own write and answers `nothing` for the
   * refusals the composer already states, so only `failed` stops the exit. Every other way out
   * takes the hook's belt, which cannot stay open and does not need to.
   */
  /* A RESTART FROM THE UPDATE LINE OR SETTINGS writes what the open composer, inline reply or
     forward holds first, as a close does (`app-update.ts`). Files the account's server does not hold live in
     memory only, so while the form or an open reply holds any, the restart waits for them instead. */
  const composeOpen = route.view === "compose";
  useEffect(() => (composeOpen ? holdForRestart(autosave.flush) : undefined), [composeOpen, autosave.flush]);
  useEffect(() => holdForRestart(replyAutosave.flush), [replyAutosave.flush]);
  const holdsFiles =
    ((compose.attachments?.length ?? 0) > 0 && !composeFiles.safe) ||
    (replyTo !== null && replyAttachments.length > 0 && !replyFiles.safe);
  useEffect(() => (holdsFiles ? holdFilesForRestart() : undefined), [holdsFiles]);

  const closing = useRef(false);
  const closeCompose = useStableCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const frame = draftFrame.current;
    void (async () => {
      let flushed: ComposeFlush = { kind: "nothing" };
      try {
        flushed = await autosave.flush();
      } finally {
        closing.current = false;
      }
      if (draftFrame.current !== frame || routeViewRef.current !== "compose") return;
      // A body past the ceiling is a message the account cannot hold: its note says how to shorten it.
      if (flushed.kind === "tooLong") {
        setComposeCloseRefusal(t("compose.closeNotSaved"));
        return;
      }
      if (flushed.kind === "failed") {
        setComposeCloseRefusal(
          flushed.reason === null
            ? t("compose.closeNotSaved")
            : t("compose.closeNotSavedReason", { reason: flushed.reason }),
        );
        return;
      }
      // The words were kept as a new draft beside a version changed elsewhere: said as the composer goes.
      if (flushed.kind === "forked") toast(t("compose.changedElsewhere"));
      setComposeCloseRefusal(null);
      go("ohbox");
    })();
  });

  const detachCompose = useStableCallback(
    async (id: string, open: (files?: boolean) => boolean | Promise<boolean>) => {
      if (closing.current || routeViewRef.current !== "compose" || sendCarriesThis || composeHeldBySend)
        return false;
      closing.current = true;
      detaching.current = true;
      setDetachingCompose(true);
      const frame = draftFrame.current;
      const epoch = autosave.epochNow();
      try {
        const flushed = await autosave.flush();
        if (
          flushed.kind === "failed" ||
          flushed.kind === "tooLong" ||
          draftFrame.current !== frame ||
          routeViewRef.current !== "compose" ||
          autosave.epochNow() !== epoch
        )
          return false;
        const source = composerId();
        const fields = composeRef.current;
        const files = fields.attachments?.filter((file) => forwardSourceOf(file) === undefined) ?? [];
        const whole = (file: string) => engine.draftFilesUp?.wholeAs(file) ?? null;
        const transfer = files.length ? offerComposeWindowFiles(scope, id, files, whole) : null;
        if (files.length && !transfer) return false;
        let moved = false;
        let opened = false;
        try {
          moved = writeComposeDraft(fields, scope) && moveComposeWindow(scope, source, id);
          if (moved)
            opened = (await open(transfer !== null)) && (transfer === null || (await transfer.received));
        } finally {
          transfer?.cancel();
          if (moved && !opened) moveComposeWindow(scope, id, source);
        }
        if (opened) composeFiles.moved();
        if (!opened) return false;
        // The destination already has the binding and words. Release only this editor.
        if (draftFrame.current === frame && autosave.epochNow() === epoch) {
          autosave.release();
          setCompose(EMPTY_COMPOSE);
          setComposeResumed(false);
          setComposeCloseRefusal(null);
          go("ohbox");
        }
        return true;
      } finally {
        closing.current = false;
        detaching.current = false;
        setDetachingCompose(false);
      }
    },
  );

  /**
   * WRITE TO ONE PERSON — the contact popover's Write verb (viewer redesign). A NEW message with the To line
   * prefilled, in the same `Name <address>` shape `openDraft`'s `line()` writes and `parseRecipients` reads back. The
   * ADDRESS is the stored wire form — the chip decodes only its face — so what reaches the envelope is what the
   * mirror holds. IT RELEASES THE AUTOSAVE FIRST: This seeds a NEW message. Without the release, `composePlan` would
   * still carry the `draftId` of whatever the form last held — an unrelated draft, possibly one opened from the
   * drafts list — so this send would overwrite that row and send from it. `openDraft` adopts for exactly the opposite
   * reason; this is the same rule read the other way round.
   */

  /**
   * (The rule used to be stated on `forwardMessage`, the compose-seeding forward this shell no longer has — Forward
   * is the thread's inline dock now, `openForward`, and never touches the compose form at all.)
   */
  const writeTo = useStableCallback(
    (address: string, name?: string, more?: Pick<ComposeFields, "subject" | "body" | "diag">) => {
      const seeded: ComposeFields = {
        ...EMPTY_COMPOSE,
        // Settings › Help & contact's Write to us: the subject and the diagnostics block in the body.
        ...more,
        // The chips form: a prefilled recipient is settled, so it must open as a chip, not as
        // raw text in the input — the same rule as `openDraft`.
        to: formatRecipientChips([{ name: name ?? null, address }]),
      };
      /* A NEW-MESSAGE DOOR MUST NOT ORPHAN A HELD MESSAGE, nor replace words no row holds: the
         identity move is `replaceComposer`, and `mayReplace` decides first. */
      const open = (): void => {
        replaceComposer(seeded);
        go("compose");
      };
      const may = mayReplace(seeded);
      if (may === true) open();
      else if (may !== false)
        void may.then((ok) => {
          if (ok) open();
        });
    },
  );

  /**
   * WHETHER A MAIL LINK WAITS: only over something to protect (a waiting letter that may not give
   * way yet, or words no save holds), and only while the launch has not answered what a save needs:
   * the row the last session held adopted, and the mailboxes read. Never for a mailbox to appear.
   */
  const linkWaits = useStableCallback((seeded: ComposeFields): boolean => {
    const atRisk = sendCarriesThis
      ? waitingHold() !== null
      : reopenWouldOverwrite(composeRef.current, seeded) && !autosave.holdsOnScreen();
    return atRisk && (!autosave.adoptionAnswered() || (composeMailbox === null && facts === null));
  });

  /**
   * A MAILTO CLICK, DELIVERED — the host's `mailtoDraft` prop becoming the compose form, by `writeTo`'s
   * door, opened by the operating system rather than by a click inside the app. Recipients go through
   * the chip formatter so a prefilled address opens settled; the body is plain text and `html` stays
   * empty. An EFFECT because the trigger is a prop from outside this tree. Each link is taken once
   * (`onMailtoDraftSeeded` tells the host to drop its copy), once the composer holds what the last
   * session left and can say whether a row holds it; what is on screen is saved first, and a link
   * refused for words no row holds is not tried again.
   */
  const takenLink = useRef<ComposePrefill | null>(null);
  useEffect(() => {
    if (!mailtoDraft || takenLink.current === mailtoDraft) return;
    takenLink.current = mailtoDraft;
    const chips = (list: string[]): string =>
      formatRecipientChips(list.map((address) => ({ name: null, address })));
    const seeded: ComposeFields = {
      ...EMPTY_COMPOSE,
      to: chips(mailtoDraft.to),
      cc: chips(mailtoDraft.cc),
      bcc: chips(mailtoDraft.bcc),
      subject: mailtoDraft.subject,
      body: mailtoDraft.body,
    };
    void (async () => {
      await composerSettled();
      /* Bounded, and only over something to protect (`linkWaits`); otherwise at once, a mailbox or
         none: with none the composer opens with the link's fields and the shell says what is missing. */
      for (let waited = 0; waited < RESTART_FLUSH_MS && linkWaits(seeded); waited += 50) {
        await new Promise((r) => setTimeout(r, 50));
      }
      onMailtoDraftSeeded?.();
      if (!(await mayReplace(seeded))) return;
      replaceComposer(seeded);
      go("compose");
    })();
  }, [mailtoDraft, autosave, go, onMailtoDraftSeeded]);

  /** Settings › Help & contact's Write to us: `writeTo`'s door, with the subject and the block. */
  const writeSupport = useStableCallback((seed: SupportSeed) => {
    writeTo(seed.to, undefined, { subject: seed.subject, body: seed.body, diag: seed.diag });
  });
  /** A reader visit uses the same draft door as Drafts, with its letter already on screen. */
  const restoreMessageDraft = useStableCallback(
    (
      opened: EngineMessage,
      messages: readonly EngineMessage[],
      visit: {
        reloadedReply?: string;
        current: () => boolean;
        tryDraft: (row: EngineDraft) => boolean;
        opened: () => void;
      },
    ): void => {
      const active = replyToRef.current;
      if (active === opened.id || messages.some((message) => message.id === active)) {
        visit.opened();
        return;
      }
      const parents = [opened, ...messages.filter((message) => message.id !== opened.id)].filter(
        (message) => !engine.messageIsGone(message.id),
      );
      for (const parent of parents) {
        const reply = accountReplyRow(parent.id, parent);
        const forward = accountReplyRow(inlineForwardKey(parent.id), parent);
        const row = reply && (!forward || reply.updatedAt >= forward.updatedAt) ? reply : forward;
        // Only this tab knows which editor was open before the first save.
        const key = visit.reloadedReply;
        const mode = key === parent.id ? "reply" : key === inlineForwardKey(parent.id) ? "forward" : null;
        const kept = key && mode ? readReplyMeta(key, scope) : undefined;
        if (key && mode && !(mode === "reply" ? reply : forward) && !kept?.row && laneIsFree(key)) {
          const body = readReplyDraft(key, scope);
          const here = writtenHere(body);
          const ours = !kept?.by || (kept.by.tab === here.tab && kept.by.words === here.words);
          if (!isRichEmpty(body) && ours) {
            showKeptReply({ lane: key, mode, body, meta: kept ?? {} }, parent, visit.opened);
            return;
          }
        }
        if (row === null) continue;
        if (visit.tryDraft(row)) {
          openDraft(row, undefined, () => visit.current() && !engine.messageIsGone(parent.id), {
            original: parent,
            opened: visit.opened,
          });
        }
        return;
      }
      showReplyOfClosedWindow(parents, visit);
    },
  );
  /** No message of the letter has a draft: words a window kept for one of them stand in it again. */
  const showReplyOfClosedWindow = (
    parents: readonly EngineMessage[],
    visit: { current: () => boolean; opened: () => void },
  ): void => {
    const lanes = keptReplyLanes(scope);
    const here = parents.flatMap((parent) => [parent.id, inlineForwardKey(parent.id)]);
    const frame = draftFrame.current;
    void takeableReplies(
      here.filter((lane) => lanes.includes(lane)),
      scope,
    ).then(async ([kept]) => {
      const parent = kept && parents.find((message) => message.id === kept.parentId);
      if (!kept || !parent) return;
      const fits = (): boolean =>
        frame === draftFrame.current &&
        visit.current() &&
        replyToRef.current === null &&
        !engine.messageIsGone(parent.id) &&
        accountReplyRow(kept.lane, parent) === null &&
        neverSent(kept.lane);
      if (fits() && (await claimKeptReply(kept, engine.store, scope, namedRowFate)) && fits())
        showKeptReply(kept, parent, visit.opened);
    });
  };
  /** Nothing of this lane is being sent, and no row is held for it. */
  const laneIsFree = (lane: string): boolean =>
    heldReplyRow(lane) === null &&
    replySendState(lane).phase === "idle" &&
    !sendPendingInOutbox(engine, lane) &&
    !sendPendingInDurableOutbox(engine, lane);
  /** Nor did a window press Send on these words and close before it heard: they may have gone out. */
  const neverSent = (lane: string): boolean => laneIsFree(lane) && !sendRecordOnLane(lane, scope);
  const showKeptReply = (
    kept: { lane: string; mode: "reply" | "forward"; body: RichValue; meta: ReplyEditorMeta },
    parent: EngineMessage,
    opened: () => void,
  ): void => {
    const { lane, mode, body, meta } = kept;
    draftOriginal.current = reader.get("message", parent.id) == null ? parent : null;
    replyAutosave.restore(lane);
    if (mode === "reply") restoreLocalReplyVersions(lane, body);
    if (meta.envelope) adoptLaneEnvelope(lane, meta.envelope, meta.envelopeText, parent, mode);
    showInlineDraft(parent, mode, body, { original: parent, opened });
  };

  /**
   * REPLIES NOBODY SAVED BECOME DRAFTS, once after a start: a window closed inside the pause left its words on this
   * device, where Drafts and every other device cannot show them. A letter that has a draft gets no second one.
   */
  const writeKeptReplies = useStableCallback(async (): Promise<void> => {
    const owner = scope;
    const frame = draftFrame.current;
    for (const kept of await takeableReplies(keptReplyLanes(owner), owner)) {
      const { lane, parentId, mode } = kept;
      if (frame !== draftFrame.current) return;
      if (engine.messageIsGone(parentId) || replyToRef.current === parentId || !neverSent(lane)) continue;
      const answers = (d: EngineDraft): boolean =>
        mode === "reply"
          ? d.inReplyToMessageId === parentId && !d.invitationReply
          : d.forwardOfMessageId === parentId && d.inReplyToMessageId == null;
      const has = engine
        .read()
        .list<EngineDraft>("draft")
        .some(
          (d) => answers(d) && holdOf(engine, { lane, draftId: d.id, session: null }, owner).kind === "free",
        );
      if (has || !(await claimKeptReply(kept, engine.store, owner, namedRowFate))) continue;
      const parent = engine.read().get<EngineMessage>("message", parentId) ?? null;
      await replyAutosave.keep(keptReplyForm(kept, parent, owner));
    }
  });
  useAfterFirstSync(engine, writeKeptReplies);

  /**
   * The address book for the reply's recipient rows — the same ranked selector the compose
   * To field builds, derived when a reply OPENS rather than per keystroke or per delta: the
   * set of people this account has corresponded with does not change while somebody types a
   * name, which is `ComposeView`'s own once-per-mount reasoning keyed to the editor instead
   * of the route. Own addresses are excluded for the reason compose excludes the sender:
   * suggesting somebody their own address as a recipient is noise.
   */
  const replyBook = useMemo(
    () => (replyTo !== null ? addressBook(engine.read(), { exclude: ownAddresses }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engine, replyTo, ownAddresses],
  );

  return {
    drafts: listedDrafts,
    cancelCompose,
    discardKeepsCompose,
    cancelSchedule: takeBack.cancelSchedule,
    closeCompose,
    detachCompose,
    detachingCompose,
    closeReply,
    undoReplySend,
    undoComposeSend,
    markComposeReturn,
    editOutgoing,
    sendOutgoingNow,
    sendAsking,
    editAsking,
    discardAsking,
    // Editing a failed reply removes its card without changing the send phase. Wake its reader too.
    outgoing,
    outgoingOf,
    compose,
    composeEpochNow: autosave.editorEpochNow,
    composeAttached,
    composeFiles,
    replyFiles,
    composeHeldBySend,
    composeReopenedSending: composeHandedOff.current && pressedHere,
    composeResumed,
    restoreDeletedDraft:
      autosave.recoverDeletedDraft && worthSaving(compose) ? restoreDeletedDraft : undefined,
    composeWaitNote: sendCarriesThis ? waitNote : null,
    composeCloseRefusal,
    confirmForward,
    forwardAsk,
    composeFrom,
    discardCompose,
    removeComposeSig,
    removeReplySig,
    discardDraft,
    decideDraftDiscard,
    ...draftLookups,
    withdrawDraftWaiting,
    discardDraftRow,
    discardReply,
    notSentRows,
    draftRepliesHere,
    draftReply,
    draftReplyChrome,
    editScheduled: takeBack.editScheduled,
    openReplyRow,
    plannedBefore: takeBack.plannedBefore,
    heldReplyRow,
    discardRefusal,
    sendAgain,
    mailSend,
    showSend,
    onComposeFields: onComposeEdit,
    onComposeFilesAccepted,
    takeOfferedDraft,
    onReplyBody,
    onReplySig,
    onReplySubject,
    openDraft,
    inlineOriginal,
    restoreMessageDraft,
    openForward,
    forwardSelection,
    openReply,
    plan,
    pressSendAndDone,
    releaseConfirmed,
    replyAll,
    replyAttachments,
    missingReplyFiles,
    removeMissingReplyFiles,
    replyBody,
    replyBook,
    replyDone,
    replyEnvelope,
    replyPlan,
    replyFocusOnOpen,
    replyFromId,
    replyMode,
    replySaveRefused: replyAutosave.saveRefused,
    replySendState,
    ownAddresses,
    replySig,
    replySubjectEdit,
    resolveHeldSend,
    sendCompose,
    openNotSent,
    composeElsewhere: autosave.elsewhere,
    composeSaveRefused: autosave.saveRefused,
    composeForwardFiles:
      composeForward === null
        ? null
        : { plan: composeForward, onRemove: removeComposePart, said: composeForwardSaid },
    composeForwardSelection:
      originalNotes === null
        ? null
        : {
            pending: pendingSources,
            note: originalNotes,
            remove: removePendingSource,
            retry: sourceError && !sourceError.size ? () => setSourceFailure(null) : undefined,
          },
    replyForwardFiles,
    sendReply,
    replyAttachmentsNow,
    setReplyAttachments: onReplyAttachments,
    setReplyEnvelope: onReplyEnvelope,
    setReplyFromId: onReplyFrom,
    toggleReply,
    writeTo,
    writeSupport,
  };
}

function unfinishedRecipients(envelope: ReplyEnvelopeEdit | null): Partial<ReplyEnvelopeEdit> | undefined {
  if (envelope === null) return undefined;
  const text: Partial<ReplyEnvelopeEdit> = {};
  for (const line of ["to", "cc", "bcc"] as const) {
    const { chips, tail } = splitRecipients(envelope[line]);
    const invalid = chips.filter((chip) => parseRecipients(chip).invalid.length > 0);
    const unfinished = joinRecipients(invalid, parseRecipients(tail).invalid.length > 0 ? tail : "");
    if (unfinished) text[line] = unfinished;
  }
  return text.to || text.cc || text.bcc ? text : undefined;
}

const sameLines = (a: ReplyEnvelopeEdit, b: ReplyEnvelopeEdit | null): boolean =>
  b !== null && a.to === b.to && a.cc === b.cc && a.bcc === b.bcc;

/** This tab and these words, as the lane's notes keep them beside the envelope. */
const writtenHere = (body: RichValue) => ({ tab: composerId(), words: replyContentMarker(body) });

/**
 * A forward without a word that this tab saves: people another tab left in the notes are older than the saved ones.
 * What this tab shows stands in for them, or nothing where it shows the forward no more.
 */
const notesAtSave = (
  meta: ReplyEditorMeta,
  lane: string,
  words: RichValue,
  shown: (Pick<ReplyEditorMeta, "envelope" | "envelopeText"> & { lane: string }) | null,
): ReplyEditorMeta => {
  if (!lane.startsWith("fwd:") || !isRichEmpty(words) || !meta.by || meta.by.tab === composerId())
    return meta;
  const own = shown?.lane === lane ? shown : null;
  return {
    ...meta,
    envelope: own?.envelope,
    envelopeText: own?.envelopeText,
    by: own ? writtenHere(words) : undefined,
  };
};

/** Words of the person's own, or their edit of the quoted letter. */
const holdsReplyWords = (body: RichValue): boolean => !isRichEmpty(body) || hasEditedQuotedHistory(body.html);

/** A complete To/Cc audience can reopen folded. Keep blind, empty and unfinished rows visible. */
function localReplyEdit(envelope: LaneEnvelope, text?: ReplyEnvelopeEdit): ReplyEnvelopeEdit | null {
  if (!envelope.to.length || envelope.bcc.length || unfinishedRecipients(text ?? null))
    return text ?? draftRecipientLines(envelope);
  return null;
}

function draftRecipientLines(
  row: Pick<EngineDraft, "to" | "cc" | "bcc">,
  unfinished?: Partial<ReplyEnvelopeEdit>,
): ReplyEnvelopeEdit {
  return {
    to: formatRecipientChips(row.to) + (unfinished?.to ?? ""),
    cc: formatRecipientChips(row.cc) + (unfinished?.cc ?? ""),
    bcc: formatRecipientChips(row.bcc) + (unfinished?.bcc ?? ""),
  };
}

/** Match one name for each available file, including when two picks have the same name. */
/** No file missing: one value, so the composer's record stays the same while none is. */
const NO_FILE_NAMES: readonly string[] = [];
const NO_FILES: readonly ComposeAttachment[] = [];
/** What a change of a letter's files sets. */
const FILE_FIELDS = [
  "attachments",
  "forwardSources",
  "missingAttachmentNames",
  "holdMissingAttachments",
] as const satisfies readonly (keyof ComposeFields)[];

function unmatchedFileNames(
  names: readonly string[],
  files: readonly ComposeAttachment[],
): readonly string[] {
  const missing = [...names];
  for (const { filename } of files) {
    const index = missing.lastIndexOf(filename);
    if (index !== -1) missing.splice(index, 1);
  }
  return missing.length === 0 ? NO_FILE_NAMES : missing;
}
