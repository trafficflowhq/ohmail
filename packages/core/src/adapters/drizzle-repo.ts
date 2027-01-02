import { exclusionReason, screeningProtection, screeningAddress, sentRecipients } from "./screening-protection.js";
export { screeningAddress } from "./screening-protection.js";
import { SHARE_PHRASES, SHARE_MARKS, NOTIFICATIONS, SHARE_RELAYS } from "../document-share.js";
import { DEFAULT_DORMANCY_DAYS, type ScreeningScope } from "../rules.js";
import { DEFAULT_STALE_AFTER_MS, clockSkewBoundMs } from "./organizer-lease.js";
import { isStatedInstant } from "./organizer-profile.js";
import { senderWaits } from "../screener-decision.js";
import { SCREENING_AUTH_VERDICTS } from "../sender-headers.js";
import { isPreferenceDocument, readUiPreferences } from "../ui-preferences.js";
import { MAX_SECTIONS } from "../mime-sections.js";
import type { EmailAddress } from "@ohmail/wire";
import { CAMPAIGN_TEXT_LIMIT } from "../campaign-mail.js";
import { classifierHeaderFacts } from "../classify-prompt.js";
import { customMailDomain, DOTLESS_HOSTS, type ScreeningEvidence } from "../sender-check.js";
import { and, asc, desc, eq, exists, getTableColumns, gt, gte, inArray, isNotNull, isNull, lte, ne, notExists, notInArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn, PgInsertValue } from "drizzle-orm/pg-core";
import { mailboxCountsAsOwnSql, listAddressesLetInSql, lockSettingsStamp, readAccountSettings, accountPass, passProgress, writePassProgress, accountOfMessage, accountOfMailbox, mailboxPass, markPassDone, passMark, readPassProgress, accounts, accountSettings, accountStorage, changeLog, fenceErasedMailbox, MailboxErasedError, messages, messageInstances, messageFailures, folderOps, junkRescues, folderState, flagState, mailboxes, mailboxCredentials, mailboxFolders, threads, rules as rulesTbl, knownOrDecidedCorrespondents, contacts as contactsTbl, auditLog, messageBodies, messageSearch, attachments as attachmentsTbl, routingDecisions, trackerEvents, recordRouteOverride, routeIsLearned, demoteRoute, routeOverrideActionId, senderPatternFromAddress, awayReplies, awaySenderState, recordChange as recordChangeTx, recordChanges as recordChangesTx, type MailboxMustBeLive, bodyBytesOf, reserveBodyBytes, reserveBodyBytesEvicting, releaseBodyBytes, recordWithheldForSpace, recomputeAccountStorage, type AccountRecount, type ChangeInput, type LedgerTx, type Tx, type EntityType, auditAction, contactNotes, fencedAccountWrite, deleteUntouchedThreadAdmissionRule, lockAccountRuleKeys, ruleMatchKeySql, SCREENER_FOLDER, threadAnchorResolver, lockThreadStructure, assertThreadStructure, dueNow as sharedDueNow, folderQueueOf, flagQueueOf, type FilingRefusalClass, type SearchSource, readOwnAddresses, readHistoricalOwnAddresses, messageInResolvedSentSql, releaseOwnMailAtGate, ruleNamesSenderSql, rulesTheActWrote, upsertPersonContacts, listAddresses as listAddressesTbl, LIST_ADDRESS_CHUNK, LIST_ADDRESSES_PER_ACCOUNT_MAX, listBrandsOf, readListAddresses, senderHasPersonConsentSql, reduceGoneHeaders, restoreLetterHeaders, sameHeaderBlock, setBlockMark, writeInvitation as writeInvitationDoor, invitationBackfillPage, settleInvitationBackfill, type InvitationBackfillPage, type InvitationWrite, keepNeedsActionSignature, onServerPool, inTransactionHandle, bindingOf, poolKeyOf,
  screeningInvitation, automaticFilingAdmits, notGoneSql, mailboxCountsAsOwn, mailboxProfileMirror, isOrganizerKind,
  isOrganizerRole, type OrganizedBy, type CutlineFacts, type AccountRelations,
  type CutlineSet, hasScreenerReview, resolveCutline, senderIsActiveSql,
  activeSenderKeysSql, activeSenderMessageSql, cutlineInstant, senderIsDecidedSql,
  senderIsOwnSql, heldSortKey, senderHasHeldClaimSql, heldClaimKeysSql,
  heldClaimInsideSql, heldForIdentitySql, heldArrivedInsideSql, ruleSetNamesSenderSql, notSpamStampSql,
  junkLettersOfNamedSenders, confirmLetterSender, letterAtJunk, lettersToPlace, type JunkCoordinate, type JunkLetterScope,
} from "@trafficflow/db";
import type {
  RepoPort, RoutingPort, ExternalOverrideInput, ExternalOverrideOutcome,
  StoredMessage, MessageIdCandidate, InsertedMessage, InsertMessageInput, FolderStateRow, FlagStateRow,
  FolderAttribution,
  HistoricLetter, Rule, NativeLocator,
  MessageBodyInput, BodyStorageContext, BodyStorageOutcome, RepoChangeInput, RoutingDecisionInput, AttachmentMeta,
  ThreadParent, ThreadUpsertInput, ThreadUpsertResult, ThreadMergeInput, KnownSenders, ContactSource,
  InvitationWritten,
  // `../mail.js`, not `../index.js`: the repository adapter needs the mail vocabulary, and the
  // default barrel re-exports the model half beside it — so naming it here would put the
  // classifier and the drafter into the import graph of every artifact that stores a message.
} from "../mail.js";
import { canonicalDestination, isSentFolderOf, LEGACY_NEWS_FOLDER, NEWS_FOLDER, SENT_SHAPED_PATHS } from "../types.js";
import {
  messageSearchUpsert, reindexMessageSearch, storedSearchInputWith, upsertMessageSearch, type MessageSearchInput,
} from "../message-search.js";
import { deferredAttachmentId } from "../identity.js";
import { needsActionSenderKey } from "../needs-action.js";
import type { NormalizedMessage } from "../types.js";
import type { PlannedInvitation } from "../invitation-mail.js";
import { valueFaultOf, type MessageFailureCode } from "../statement-fault.js";
import {
  refillStorageCapBody as refillStorageCapBodyTx, unhuskJunkFiledBody as unhuskJunkFiledBodyTx,
  type JunkHuskIdentity, type JunkUnhuskOutcome, type StorageCapRefill,
} from "../husk-restore.js";
import { arrivedDamaged, DAMAGED } from "../mime.js";
import type { BlankMessageRow } from "../blank-repair.js";
import type { NewPlan, RuleAdmission, StorageCap } from "../pipeline.js";
import { listBlankMessageRows } from "./blank-rows.js";
import { foldMessageIdDomain } from "../identity.js";
import { type ThreadChange, resolveThread, MAX_THREAD_CANDIDATES, boundedReferenceIds, orderedReferenceIds, parseMessageIds, MAX_THREAD_PARTICIPANTS, THREAD_ADMITTED_AUDIT } from "../threading.js";
import { MAX_STORED_ADDRESS_CHARS, storedAddress, storedMessageId, storedSubject } from "../stored-values.js";
import { ADDRESS_SHAPE } from "../list-address.js";
// THE ONE DOOR for a UIDVALIDITY comparison — `epoch.ts`. A bare `===` between two generations
// reads two unknowns as agreement, which is the fail-open this module must not re-invent; the
// census over three source roots refuses one.
import { epochOf, epochOfRef, sameEpoch } from "../epoch.js";

/**
 * How many ledger rows one delivery report may name. A report quotes at most
 * `MAX_DSN_MESSAGE_IDS` original ids and each names one reply, so the real ceiling is ten; this
 * is the bound on a stranger's bytes reaching an `IN (…)`, stated rather than left to that.
 */
const AWAY_BOUNCE_SENDERS_PER_REPORT = 25;
import { dialect, pgOnly, type Dialect } from "@trafficflow/db/dialect";
import { effectForDestination, type OhboxPolicy } from "../rules.js";
// The Sent shape's single source — the stale-residue cleanup must never take a Sent row (its
// export in imap-types.ts carries the watermark argument).
import { userFolderExclusion } from "./imap-types.js";
import { COMMON_TRASH_NAMES, namesTrashOrJunk } from "./special-use-names.js";
import { junkLifts } from "./junk-allowed.js";
export { junkLiftSince } from "./junk-allowed.js";
/** One run over a mailbox's Junk (`junk-allowed.ts`). */
export type JunkLiftScope = JunkLetterScope & { ohboxPolicy?: OhboxPolicy; now: Date };
import type { ImapHistoryState, ImapHistoryStore } from "./imap-history.js";
/* The stop's two shapes, imported rather than respelt: `BudgetStop` is what a pass REPORTS (it
   names the folder), `FolderBudgetStop` what one folder's row HOLDS (the row names it). */
import type { BudgetStop, FolderBudgetStop, ImapConfig, LetterAsk, MailboxAdapter } from "./imap-types.js";
import { outgoingHostOf } from "./imap-auth.js";
import { providerAuthservIds } from "../authserv-ids.js";
import { addressesOf, headerLines, conversationTakenPartIn, correspondentsAmong, inSentFolderSql, ownSentCopies, recipientsOfOwnWriting, type CorrespondentEvidence } from "../correspondent.js";
import {
  acceptedConversationOf, conversationStillAccepts, hasWrittenTo, THREAD_ADMISSION_LETTERS,
  type ThreadAdmissionEvidence, type ThreadReplyQuestion,
} from "../correspondent.js";
import { ruleMatchKey } from "../rule-order.js";
// The one correspondent predicate, on the leaf the worker passes and the services already import.
export {
  correspondentsAmong, messagesCitingOwnWriting, notAClaimSql, recipientsOfOwnWriting, sendersAnsweringOwnWriting,
  knownByAnswerAlone, sendersInConversationsTakenPart, ownWritingOnThreads, inSentFolderSql, addressesOf, headerLines,
  atHostsSql, writtenToAtHosts, CORRESPONDENT_SCAN_ROWS,
  type CorrespondentEvidence,
} from "../correspondent.js";
// The thread arm's one predicate, on the same leaf: the gate, the thread-admission pass, the Screener.
export {
  acceptedConversations, acceptedConversationOf, conversationStillAccepts, heldLettersReplyingIntoAccepted, heldRepliesWhere,
  lettersRulesClaim,
  hasHeldReplyIntoAccepted, THREAD_ADMISSION_LETTERS, type HeldReply, type ThreadAdmissionEvidence,
  type ThreadReplyQuestion,
} from "../correspondent.js";
// The identity fact's one write for unchecked rows, on the same leaf: the worker's passes and a press.
export { checkUncheckedById, writeSenderChecks, type UncheckedRow } from "../sender-check-write.js";
// The undecided-sender set, on the same leaf: the Screener's offer, the organize decision, the organizer.
export {
  AGREE_SCREENS_BACKLOG_ACTION, AGREE_SWEEP_SLICES_PER_DRAIN, OHBOX_UNSCREENED_AUDIT_ACTION, OHBOX_UNSCREENED_GROUPS_MAX,
  OHBOX_UNSCREENED_MESSAGES_MAX, agreeRecordAt, agreeRecordPayload, agreeRecordedAt, agreeSweepSlice, agreeSweepRun, agreeWindowCutoff, gateHoldsSender, placementUndecided,
  isUnscreenedPile, unscreenedGroups, unscreenedSourceFolder, unscreenedWalk, writeScreenerIntents, type AgreeSweepCursor, type AgreeSweepInput, type AgreeSweepOutcome,
  type AgreeSweepRun, type ScreeningAnswer, type UnscreenedKnowledge, type UnscreenedPile, type UnscreenedRow,
  type UnscreenedScope, type UnscreenedSenderGroup, type UnscreenedWalk,
  UNSCREENED_CURSOR_MAX_CHARS, UNSCREENED_FIRST_CURSOR, unscreenedCursorOf, unscreenedCursorText, type UnscreenedCursor,
} from "../unscreened-set.js";

export interface PersistedFolderCursor {
  uidValidity: string; uidNext: number; highestModseq: string;
  /** Mail 0083 — the folder's `EXISTS`. Absent ⇒ the stored value is LEFT ALONE, not nulled. */
  serverExists?: number;
  scanNextUid?: number;
  /** Last prior-epoch locator examined after the live ranges completed. */
  scanResetAfter?: string;
  /**
   * Mail 0115 — where a budgeted pass stopped IN THIS FOLDER, or absent for every folder but the
   * one. Written only by {@link WorkerRepo.setMailboxBudgetStop}; the cursor upsert leaves the
   * two columns alone, so a cursor round trip can never move a stop.
   */
  budgetStop?: FolderBudgetStop;
}

/**
 * One message this mailbox already stores, as the adapter's known-set needs it.
 *
 * `uidValidity` IS PART OF THE IDENTITY, and dropping it was a real defect a review caught. A UID
 * number is only meaningful inside one server epoch: a folder that resets its UIDVALIDITY commonly
 * re-allocates from low numbers, so `uid: 2` under the old epoch and `uid: 2` under the new one are
 * two different messages. Handing the adapter a bare number let a new-epoch message whose number
 * had been reused be treated as already known — its body was never fetched, and once the
 * enumeration drained, the new epoch's cursor was persisted past it. Permanently.
 */
export interface KnownLocator {
  folder: string; uid: number; uidValidity: string; messageId: string | null;
  /**
   * The `\Seen` state the database last observed at this locator — `flag_state.observed_seen`
   * when a flag row exists, otherwise the read state ingest derived from the server's own flags
   * (`!messages.unread`). This is the baseline the adapter's no-CONDSTORE flag fallback diffs
   * the server against; see `KnownEntry.seen`.
   */
  seen: boolean | null;
}
/** What one {@link WorkerRepo.repairLegacyNews} chunk did. */
export interface LegacyNewsRepair {
  /** Messages the chunk read. */
  examined: number;
  /** Messages whose primary moved onto a live copy (the News instance a re-read recorded). */
  repointed: number;
  /** Instance rows forgotten: legacy-named, or News under an epoch the folder has left. */
  forgotten: number;
  /** Live letters with no live copy on record: kept, and marked missing on the server. */
  missing: string[];
  /** `folder_state` rows whose News spelling was rewritten. */
  spellings: number;
  /** More candidates remain past the chunk. */
  more: boolean;
  /** Set when nothing ran: no News cursor with a known epoch to match copies against. */
  skipped?: "no_news_cursor";
}
export interface PendingFolderState {
  messageId: string; desiredFolder: string; observedFolder: string;
  lastSetBy: FolderAttribution; nativeLocator: NativeLocator | null;
  /**
   * Refusals already on record for this move (mail 0058), which the reconciler's bounded backoff
   * reads to decide how long to defer the next attempt.
   *
   * OPTIONAL on the port, unlike every field beside it, because the absent value is the SAFE one:
   * a repo that does not report it (a fake, an older implementation) reads as zero refusals, so
   * the next failure earns the FIRST and shortest deferral rather than the last and longest. The
   * failure mode of guessing wrong here is a mutation retried a minute later instead of six hours
   * later — never a mutation dropped.
   */
  attempts?: number;
  /**
   * `messages.deleted_at` as the cycle read it, so a landed move can skip the un-delete when
   * there is no tombstone to clear (`junk-filing.ts#completeFiling`).
   *
   * THREE STATES, and the third is why this is not a boolean: a `Date` is tombstoned, `null` is
   * positively not, and ABSENT is a producer that does not report it (a fake, the sweep's
   * synthesised rows). Absent must behave as today — attempt the clear — because skipping an
   * un-delete that was owed leaves a live message missing from every mirror, while attempting one
   * that is not owed costs a round trip. So only an explicit `null` skips.
   */
  deletedAt?: Date | null;
  /**
   * Whether the row is marked missing on the server (mail 0164). Absent from a producer that does
   * not report it, and then a voided delete takes today's path.
   */
  serverMissing?: boolean;
  /**
   * `folder_state.trashed_from`: where the delete found the letter. Absent from a producer that does
   * not report it, and then a voided delete takes today's path.
   */
  trashedFrom?: string | null;
}
/** A letter ohmail filed into Junk, with the location it was filed at. */
export interface JunkParkedRow { messageId: string; locator: NativeLocator }
/**
 * A letter a landed delete parked in Trash, with its stored location: its Trash UID, or a copy
 * outside Trash that the server dropped after the park (Gmail drops a deleted letter's labels).
 */
export interface TrashParkedRow { messageId: string; locator: NativeLocator; messageIdHeader: string | null }
/** A parked letter the server no longer holds, at the location read, and the desire its drop is conditional on. */
export interface TrashGoneRow { messageId: string; locator: NativeLocator; expectDesired: string }
/**
 * ONE message the re-route pass may reconsider: still desired into `ohmail/Screener`, and
 * carrying everything `evaluateRules` needs to decide again — no IMAP, only persisted headers.
 */
export interface ScreenerBacklogRow {
  messageId: string;
  fromAddress: string;
  subject: string;
  /** `message_bodies.headers`, lowercased names → raw values. `{}` when the body row is absent. */
  headers: Record<string, string[]>;
  observedFolder: string;
}
/**
 * ONE message the thread backfill has to resolve: still `thread_id IS NULL`, and carrying
 * everything `resolveThread` reads — all of it from disk, no IMAP and no MIME re-parse.
 */
export interface ThreadBacklogRow {
  messageId: string;
  messageIdHeader: string | null;
  subject: string;
  fromAddress: string;
  date: Date | null;
  /** `message_bodies.headers`, lowercased names → raw values. `{}` when the body row is absent. */
  headers: Record<string, string[]>;
}

/**
 * ONE `junk_filed` husk the worker's restore pass may refill: the husk row's identity (what the
 * verify witness checks against) plus the live PRIMARY instance's locator — the watched copy the
 * scan observed, which is where the bytes are re-read from. See {@link WorkerRepo.listJunkFiledHusks}.
 */
export interface JunkFiledHuskRow {
  messageId: string;
  dedupKey: string;
  messageIdHeader: string | null;
  /** The primary instance's site — the folder the message is demonstrably alive in. */
  folder: string;
  uidValidity: string;
  uid: number;
}

/** Where a newest-first walk over emptied letters resumes: the letters older than this one. */
export interface StorageCapHuskKey {
  at: Date;
  id: string;
}

/** One `storage_cap` husk the storage refill may fill: its identity, its live place and its date. */
export interface StorageCapHuskRow extends JunkFiledHuskRow {
  /** `coalesce(date, created_at)`, the order the trim emptied it in. */
  at: Date;
}

/** The counter row's facts the storage refill decides on. */
export interface StorageRefillCounter {
  bytes: number;
  huskedForSpace: number;
  lastHuskedAt: Date | null;
  recountedAt: Date | null;
}

/** Why the storage refill waits for an account: erased, a mailbox being erased, or a live one still importing. */
export type StorageRefillHold = "account_erased" | "erasing" | "importing";

/** The copy an observed expunge made primary, the message it belongs to, and whether that row is deleted. */
export interface PromotedCopy extends NativeLocator {
  messageId: string;
  tombstoned: boolean;
}

/** A `flag_state` row still owed an IMAP write, joined to the locator the write needs. */
export interface PendingFlagState {
  messageId: string; desiredSeen: boolean; observedSeen: boolean;
  lastSetBy: FolderAttribution; nativeLocator: NativeLocator | null;
  /** Refusals on record for this `\Seen` write — see {@link PendingFolderState.attempts}. */
  attempts?: number;
}
/** What `applyExternalFlag` did — `null` when no message sits at that locator. */
export interface ExternalFlagOutcome {
  messageId: string;
  /** False when OUR write is still pending: the user's intent wins and nothing was touched. */
  applied: boolean;
  /** `messages.unread` actually moved → the caller owes a `change_log` row. */
  changed: boolean;
}

/**
 * ONE UID the sync loop could not ingest — the durable half of the dead-letter decision.
 *
 * Content-free by construction: a coordinate, a closed-set reason and three counters. See
 * `message_failures` in `packages/db/src/schema-mail.ts` for why nothing else may ever be added,
 * and for why the table is never granted to the console's role.
 */
export interface MessageFailureRow {
  folder: string;
  uidValidity: string;
  uid: number;
  code: string;
  attempts: number;
}

/** What {@link WorkerRepo.recordMessageFailure} is told about one failure. */
export interface MessageFailureInput {
  accountId: string;
  folder: string;
  uidValidity: string;
  uid: number;
  code: string;
  /** The build recording it. `IS DISTINCT FROM` the running one is what makes a row due again. */
  version: string;
  /**
   * When a CLOCK-scheduled retry is due, or `null` for "no clock-retry — the version arm only".
   *
   * Deterministic failures are born `null`: `mime_too_large` and `mime_unparseable` are
   * deterministic in the raw bytes by the contract on `mime.ts`'s two typed errors, so a clock can
   * never change their answer and every timed attempt would re-download the body it is about to
   * refuse. See `packages/organizer/src/dead-letter.ts#nextAttemptAfter`.
   */
  nextAttemptAt: Date | null;
}

/**
 * The attach's discovery, as the mailbox row stores it: the provider's own Junk and Trash (mail
 * 0065) and the Sent path the adapter resolved (mail 0132, `watchedSentFolder ?? sentFolder`).
 * Every field is required so an attach site cannot write two and leave the third stale.
 */
export interface SpecialFolderColumns {
  junkFolder: string | null;
  trashFolder: string | null;
  sentFolder: string | null;
}

/**
 * ONE pending user command on a folder (`folder_ops`, mail 0074), subject path joined in — the
 * worker's pass never re-derives it, so a command always executes against the row's CURRENT spelling
 * (an earlier rename in the same queue has already re-spelt it by the time this one runs).
 */
export interface FolderOpRow {
  id: string;
  accountId: string;
  mailboxId: string;
  /** The subject `mailbox_folders` row — the `folder` entity's id on the wire. */
  folderId: string;
  /** The subject's canonical path, read in the same query. */
  folder: string;
  op: "create" | "rename" | "delete";
  /** The rename's target canonical path; null for the other two. */
  toFolder: string | null;
  /** Comma-separated ids of folders whose sweeps have started, including any since retired. */
  sweep?: string | null;
  attempts: number;
}

/**
 * ONE PENDING "NOT JUNK" (`junk_rescues`, mail 0117) — a COORDINATE, never a message row. Junk
 * lives outside the mirror (FOLDERS-SPEC.md §16.2), so there is nothing to join: the press
 * recorded the Junk folder as it stood and the UID under its epoch, and the pass moves exactly
 * that, to the place of the person's own rule or to INBOX ({@link WorkerRepo.notJunkPlace}).
 */
export interface PendingJunkRescue {
  id: string;
  accountId: string;
  mailboxId: string;
  /** The source folder the press named — `mailboxes.junk_folder` then, never re-derived now. */
  folder: string;
  /** The epoch the UID belongs to, as a decimal string: a UID means nothing outside it. */
  uidValidity: string;
  uid: number;
  attempts: number;
  /**
   * The mailbox was switched OFF under "Use folders" since the press (FOLDERS-SPEC.md §17), so
   * the command is VOID — an opted-out mailbox performs no move. Read on the join this select
   * already makes, never as a second query, and stated rather than filtered out: the pass deletes
   * the row so the window stops saying "queued" for ever.
   */
  foldersOff: boolean;
}

/**
 * What a landed IMAP move may write back — {@link WorkerRepo.completeFolderState}'s argument,
 * deliberately not a {@link FolderStateRow}. A FolderStateRow states an intent; a completion
 * records where the message physically IS after a move that was decided earlier, possibly by
 * another writer. The desired folder appears only as `expectDesiredFolder` — the witness the move
 * was computed against, read back live and compared, never itself written.
 */
export interface FolderCompletion {
  /**
   * The desired folder this completion was COMPUTED AGAINST. Never written — see
   * {@link WorkerRepo.completeFolderState} — but always READ live and compared: it decides
   * whether this call's caller gets credit for the row (a matched witness) or whether
   * {@link observedFolder} may STILL be recorded on a miss, per {@link physicalObservation}.
   */
  expectDesiredFolder: string;
  /**
   * Where the server now holds the message — OR, when {@link physicalObservation} is false, a
   * value that only matters if this call turns out to MATCH (a miss ignores it entirely). Never
   * write a stale echo here with `physicalObservation: true`; see that flag's own doc.
   */
  observedFolder: string;
  lastSetBy: FolderAttribution;
  /**
   * See {@link FolderStateRow.satisfiedBy} — derives the status, never stored (there is no
   * column), and only ever credited when {@link expectDesiredFolder} still matches the row's live
   * desire: a stale witness may not claim satisfaction of a desire it no longer describes.
   */
  satisfiedBy?: string | null;
  /**
   * Whether {@link observedFolder} carries a fresh physical fact — a location the server just
   * confirmed from a landed `adapter.move`/`moveMany`. `true` (junk-filing.ts's `settle`, the
   * only caller with a landed move) makes a miss still write
   * `observed_folder`/`reconcile_status`/`conflict`, so a superseded completion's physical fact
   * is not lost. `false` (the default) keeps a miss writing nothing: the status repair in
   * `reconcileFolders` and {@link voidGoneFiling} pass a stale echo of `PendingFolderState`, and
   * writing it on a miss would overwrite what a fresher writer had just committed.
   */
  physicalObservation?: boolean;
  /**
   * Clear `trashed_from` on a match: the status repair of an Undo's row (`MessageService.restore`'s
   * cancel keeps the origin as its mark) spends the mark once it settles or finds the copy.
   */
  clearTrashedFrom?: boolean;
}

/**
 * What a landed `\Seen` STORE may write back — {@link WorkerRepo.completeFlagState}'s argument and
 * {@link FolderCompletion} one flag over. A {@link FlagStateRow} states an intent; a completion
 * records what the server holds after a write decided earlier. The desired read-state appears only
 * as {@link expectDesiredSeen}: read back live and compared in the same statement, never written.
 */
export interface FlagCompletion {
  /**
   * The desired `\Seen` this completion was COMPUTED AGAINST. Never written — see
   * {@link WorkerRepo.completeFlagState} — but always READ live and compared: it decides whether
   * this caller still owns the row, and whether {@link observedSeen} may be recorded on a miss.
   */
  expectDesiredSeen: boolean;
  /**
   * What the server now holds — OR, when {@link physicalObservation} is false, a value that only
   * matters if this call turns out to MATCH (a miss ignores it entirely).
   */
  observedSeen: boolean;
  lastSetBy: "us" | "external";
  /**
   * Whether {@link observedSeen} carries a fresh physical fact — a `\Seen` the server just
   * accepted. `true` (the landed STORE) makes a MISS still write `observed_seen`, and that write is
   * what leaves the row PENDING against the newer desire, so the ordinary reconcile pass moves the
   * server to it. `false` (the retirements and the gone-void, which never asked the server) keeps a
   * miss writing nothing: those callers carry a stale echo of `PendingFlagState`, and writing it on
   * a miss would retire an intent the person had just replaced.
   */
  physicalObservation?: boolean;
}

/** One letter of a batched ingest: its plan, and the row its insert writes. */
export interface IngestRunMember { plan: NewPlan; insert: InsertMessageInput }

/** What a batched ingest commits under: the commit's own deps, as `commitChange` takes them. */
export interface IngestRunContext {
  accountId: string;
  mailboxId: string;
  storageCap: StorageCap;
  preserveStoredBodies?: boolean | undefined;
  observedSince?: Date | null;
  mailboxMustBeLive?: MailboxMustBeLive;
}

/** The first `persisted` letters were stored, as these rows, in letter order; the rest are the caller's to commit alone. */
export interface IngestRunResult { persisted: number; messageIds: string[] }

/** What one place of the invitation pass came to: the letters changed, and the word when the row's value was refused. */
export interface InvitationBackfillSettled {
  changed: string[];
  refused?: MessageFailureCode;
}

/** Worker-facing repo: everything the pipeline needs (RepoPort + RoutingPort) plus enumeration for sync/reconcile. */
export interface WorkerRepo extends RepoPort, RoutingPort {
  imapHistoryStore?(accountId: string, mailboxId: string): ImapHistoryStore;
  /** Run a post-commit placement recheck on the repository's database handle. */
  undoThreadAdmissions?(accountId: string, messageId: string, rule?: RuleAdmission): Promise<number>;

  /**
   * Store a run of NEW letters in the caller's transaction, as `commitChange` would one by one
   * (`apps/worker/src/ingest-run.ts`). Only the hosted worker's repositories carry it; absent,
   * every letter commits alone.
   */
  persistNewRun?(members: readonly IngestRunMember[], ctx: IngestRunContext): Promise<IngestRunResult>;
  /**
   * The switch-off an ingest's route override OWES (`ProcessResult.owedDemotions`), run after that
   * ingest committed and never inside it. Required: a worker that cannot run it would record a
   * demotion that switches nothing off.
   */
  demoteRoute(accountId: string, patternKey: string): Promise<void>;
  /**
   * The completion write, and why it is not {@link RepoPort.upsertFolderState}: a filing reads a
   * pending row, dials the network, and writes back minutes later, while `desired_folder` has six
   * other writers — completing through `upsertFolderState` would write the stale desire back, a
   * lost update. `desired_folder` is not in this SET list at all. A caller with a fresh physical
   * fact (`c.physicalObservation`) gets `observed_folder` written on every call; others write
   * nothing on a miss. `reconcile_status` is derived from the row's live desire; a divergent row
   * stays pending and re-enters {@link listPendingFolderStates}. Returns true when the desire
   * still matched, false when a newer intent owns the row.
   */
  completeFolderState(messageId: string, c: FolderCompletion): Promise<boolean>;
  /**
   * The ADOPTION write — the person's own placement becomes both the fact and the desire, and
   * only while `expectDesiredFolder` still describes the row. One statement, because a completion
   * followed by a blind upsert leaves a window for the decision it was meant to preserve. Not
   * {@link completeFolderState}: that method may never write `desired_folder`, and its verdict is
   * the desire it reads back — which an adoption would already have replaced. Returns whether the
   * witness still matched; `false` means a newer intent owns the row and nothing was written.
   */
  adoptFolderState(
    messageId: string, s: FolderStateRow, expectDesiredFolder: string,
    /** A lower bound of when the person made the move (`folder_state.decided_at`); NULL = none. */
    decidedAt: Date | null,
  ): Promise<boolean>;
  /**
   * The read-state completion, and why it is not {@link RepoPort.upsertFlagState}: `reconcileFlags`
   * reads a pending row, puts a `\Seen` STORE on the wire and writes back when it lands, while
   * `desired_seen` is written by every mark-read/mark-unread press in the product. Completing
   * through `upsertFlagState` wrote the stale desire back, so a read then an unread over one slow
   * STORE left the person's last press erased on both sides. `desired_seen` is not in this SET
   * list at all. Returns whether the witness still matched; false means a newer press owns the row.
   */
  completeFlagState(messageId: string, c: FlagCompletion): Promise<boolean>;
  /**
   * A `\Seen` STORE of ours left and its answer was lost: set `conflict` and reopen the row, on any
   * desire (a press that landed while the STORE was on the wire is owed too). Moves neither
   * `observed_seen`, `updated_at` nor the backoff; the next landed STORE or walk report clears it.
   */
  markFlagUnanswered(messageId: string): Promise<void>;
  /** `foldersOff`: switched off under "Use folders" at this read — a per-press pass asks it fresh. */
  getMailbox(mailboxId: string): Promise<
    {
      id: string; accountId: string; address: string; kickstartAt: Date | null; foldersOff: boolean;
      /** The last successful cycle's start (`last_sync_at`); absent from a double that states none. */
      lastSyncAt?: Date | null;
      /** When the mailbox was connected here; absent from a double that states none. */
      connectedAt?: Date;
    } | null
  >;
  /**
   * This mailbox's `status`, HELD at `share` strength for the rest of the caller's transaction —
   * the question an ingest asks before it commits mail. A plain read races: `MailboxService.delete`
   * takes the row `FOR UPDATE` and deletes the mirror, so a reader that merely LOOKED could see
   * `active` and commit its messages after the mail was taken. At `share` the two transactions
   * ORDER instead — this one holds the row and the removal waits, or the removal holds it and this
   * returns the tombstone. Shared, not exclusive, so ingests of one mailbox do not queue behind
   * each other; a removal excludes them all. `null` ⇔ no such row.
   */
  mailboxStatusForWrite(mailboxId: string, ingestAccount?: string, folderAccountId?: string): Promise<string | null>;
  /** Record that the kickstart COMPLETED. Returns false when it had already run. */
  markKickstarted(mailboxId: string, at: Date): Promise<boolean>;
  /**
   * THE CONSENT POINT FOR WRITING — `PlanDeps.correspondenceSince`: the later of this mailbox's
   * connect and the account's sent-mail seed answer. `null` for a mailbox this account does not
   * hold. Optional so a fake without it teaches nothing, which is the direction that grants no
   * consent.
   */
  correspondenceSince?(accountId: string, mailboxId: string): Promise<Date | null>;
  /**
   * One page of the Screener backlog the re-route pass may reconsider, locked FOR UPDATE. Both
   * halves of the never-override-a-user-decision rule live in the statement: the sender (or
   * domain) has no enabled, un-narrowed rule — a rule carrying `subject_contains`/`body_contains`
   * (mail 0050, 0052) is a conjunction about a subset of that sender's mail and rules on nothing
   * else — and `last_set_by = 'us'`, so placements the user or a peer install made are never
   * reconsidered. `FOR UPDATE OF folder_state` serializes two workers mid-leader-handover: the
   * loser re-evaluates against the committed row, so a message is re-routed once.
   */
  listScreenerBacklog(
    mailboxId: string, opts: { limit: number; afterId?: string },
  ): Promise<ScreenerBacklogRow[]>;
  /**
   * One page of the threading backlog for an ACCOUNT — messages with no `thread_id`, oldest
   * first, locked. Account-scoped and not mailbox-scoped because the threading key is: a reply
   * delivered to one mailbox may answer mail that arrived in another.
   */
  listThreadBacklog(accountId: string, limit: number): Promise<ThreadBacklogRow[]>;
  /**
   * `pg_advisory_xact_lock(ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS, hashtext(accountId))` — taken
   * before {@link listThreadBacklog} in every batch. Serializes the backfill against account
   * erasure, the one other writer that locks a whole account's `threads`/`messages` in bulk and
   * in the OPPOSITE order (see the constant's own doc). Nothing else needs it: every other
   * writer of a thread touches only the few rows one message or merge group involves.
   */
  lockAccountThreadStructure(accountId: string, incoming?: string | null): Promise<void>;
  getMailboxFolders(mailboxId: string): Promise<Array<{ folder: string } & PersistedFolderCursor>>;
  upsertMailboxFolder(mailboxId: string, folder: string, cursor: PersistedFolderCursor): Promise<void>;
  /** {@link upsertMailboxFolder} for several folders of one mailbox: one fence, one statement. */
  upsertMailboxFolders(
    mailboxId: string, entries: ReadonlyArray<{ folder: string; cursor: PersistedFolderCursor }>,
  ): Promise<void>;
  /**
   * WHERE A BUDGETED PASS STOPPED, for this whole mailbox — `null` clears it (mail 0115).
   *
   * At most one folder row of a mailbox carries the pair, and this call is what makes that true:
   * it clears the mailbox's rows and then sets the named one. Separate from {@link
   * upsertMailboxFolder} because the stopped folder's CURSOR must not be written — the pass took
   * nothing there and an advanced cursor would skip the mail it owes.
   */
  setMailboxBudgetStop(mailboxId: string, stop: BudgetStop | null): Promise<void>;
  /* ── USER-COMMANDED FOLDER OPERATIONS (`folder_ops`, mail 0074; FOLDERS-SPEC.md stage 2) ─────
   * The worker's repo half (packages/organizer/src/folder-ops.ts drives these, fenced). The API
   * records commands; these apply their database consequences beside the IMAP writes. */
  /** Pending commands of one mailbox, FIFO by request time — failed rows wait for dismissal. */
  listFolderOps(mailboxId: string): Promise<FolderOpRow[]>;
  saveFolderSweep(opId: string, folderIds: string | null): Promise<void>;
  /**
   * A create landed on the server: retire the command, emit the settled entity — re-spelt to
   * `landed` when a personal-namespace server filed it elsewhere, or retired in favour of the
   * row discovery already adopted there. One tx.
   */
  completeFolderCreate(op: Pick<FolderOpRow, "id" | "accountId" | "mailboxId" | "folder" | "folderId">, landed: string): Promise<void>;
  /**
   * The rename swap: everything that spells the old path, re-spelt under the new one, in one
   * transaction beside the IMAP RENAME — the inventory subtree with cursors intact,
   * `folder_state` desired and observed, `messages.native_locator`, `message_instances.folder`,
   * `message_failures.folder`, plus the change rows that carry the swap to every mirror through
   * `recordChanges`. All-or-nothing is the contract the pg test kills a transaction to prove: a
   * crash mid-swap leaves the old spelling everywhere and the command still pending, and the
   * pass's idempotent-completion arm re-enters.
   */
  applyFolderRename(op: Pick<FolderOpRow, "id" | "accountId" | "mailboxId" | "folder"> & { toFolder: string }): Promise<{ folders: number; messages: number }>;
  /** The subtree (subject included) of one canonical path, leaf-deepest FIRST — delete order. */
  listFolderSubtree(mailboxId: string, folder: string): Promise<Array<{ id: string; folder: string }>>;
  /**
   * One CHUNK of the folder delete's mirror consequences, after the server sweep moved the
   * folder's mail to native `\Trash`: tombstone up to `limit` undeleted messages whose rendered
   * folder is exactly `folder` — `deleted_at` + husk (the delete verb's own mirror semantics),
   * instances of the swept folder dropped, any pending `folder_state` row retired, one `message`
   * delete change each. Idempotent (the picked set excludes tombstoned rows), one tx per chunk,
   * so a crash between chunks re-enters. Returns how many it took; 0 ⇒ the folder's mirror side
   * is clean and the row itself may go.
   */
  tombstoneFolderMessages(accountId: string, mailboxId: string, folder: string, limit: number, sentFolder?: string | null): Promise<number>;
  /** The folder left the server: drop its inventory row (CASCADE takes a subject op) + tombstone. */
  removeFolderRow(accountId: string, folderId: string): Promise<void>;
  /**
   * A folder the SERVER stated does not exist (`ChangeBatch.foldersGone`): forget every instance
   * still spelled there, at any epoch, then drop its row and write the folder `delete` every
   * folder list drains. `held` when a user's command owns the row (dropping it would cascade the
   * command away); `absent` when no row exists. Optional: a fake repo without it retires nothing.
   * `repair_owed` for the legacy News name while instances are still spelled there: they are News
   * letters, not letters that left with a folder, and {@link repairLegacyNews} owns them.
   */
  retireGoneFolder?(accountId: string, mailboxId: string, folder: string): Promise<"retired" | "held" | "absent" | "repair_owed" | "more">;
  /**
   * THE LEGACY NEWS REPAIR (the 0.22 rename): one chunk of up to `limit` messages whose locator,
   * an instance or a `folder_state` folder is still spelled `ohmail/Reads`. Content-matched only:
   * the News instance a re-read recorded under the News cursor's epoch takes the primary, never a
   * bare uid; legacy-named and dead-epoch News instances are forgotten; both `folder_state`
   * spellings become News and the false `conflict` clears. A live letter left with no live copy is
   * KEPT and marked missing on the server (`server_missing_at`), never reaped. Idempotent; the
   * caller runs it under the organizer's fenced group. Optional: a fake repo repairs nothing.
   */
  repairLegacyNews?(accountId: string, mailboxId: string, opts: { limit: number }): Promise<LegacyNewsRepair>;
  /**
   * Is anything in this mailbox still spelled the pre-0.22 way? A read, so a clean store pays no
   * write and keeps the known-set memo; {@link repairLegacyNews} runs only on a yes.
   */
  hasLegacyNewsRows?(accountId: string, mailboxId: string): Promise<boolean>;
  /**
   * Was this mailbox found clean of the pre-0.22 spelling by a full read (mail 0182)? One
   * primary-key read; a yes means {@link hasLegacyNewsRows} is never asked again.
   */
  isLegacyNewsClean?(accountId: string, mailboxId: string): Promise<boolean>;
  /** Record that a full read found this mailbox clean (mail 0182). Only after {@link hasLegacyNewsRows} said no. */
  markLegacyNewsClean?(accountId: string, mailboxId: string): Promise<void>;
  /**
   * The instance this message has in one of `folders` (the spellings of ONE physical folder) under
   * the epoch `uidValidity`, else null — the reconciler's first answer to a locator whose epoch the
   * folder has left. A read. Optional: a repo without it finds none.
   */
  instanceAtEpoch?(messageId: string, folders: readonly string[], uidValidity: string): Promise<NativeLocator | null>;
  /** The honest refusal: `status='failed'` + the closed code, carried on the entity until dismissed. */
  failFolderOp(op: Pick<FolderOpRow, "id" | "accountId" | "folderId">, error: string): Promise<void>;
  /** A transient miss: count the attempt, keep the command pending for the next cycle. */
  deferFolderOp(opId: string, attempts: number): Promise<void>;
  /* ── THE JUNK RESCUE'S DESIRED STATE (`junk_rescues`, mail 0117) ─────────────────────────────
   * `folder_ops`' shape at this seam too, and REQUIRED on this port rather than optional: an
   * optional method lets a fake repo skip the pass in silence, which is how a queued command
   * comes to be drained on one composition and not another. `packages/organizer/src/junk-rescue.ts`
   * drives these; the API records the press and never opens IMAP. */
  /**
   * The mailbox's DUE pending rescues, oldest press first — the same due predicate every other
   * deferred mutation uses (NULL `next_attempt_at` is due now). `limit` is the per-cycle bound;
   * the caller asks for one more than it will spend so "there is more" is a fact rather than a
   * guess from a full page.
   */
  listPendingJunkRescues(mailboxId: string, limit?: number): Promise<PendingJunkRescue[]>;
  /**
   * The command is finished with: the move landed, the message was already gone, or the mailbox
   * opted out. The row is DELETED — `folder_ops`' rule, and for its reason: a queue of completed
   * commands is a queue every cycle walks past.
   */
  resolveJunkRescue(id: string): Promise<void>;
  /** A refusal with retries left: count it, schedule it, and record the CLASS the server gave. */
  deferJunkRescue(id: string, attempts: number, nextAttemptAt: Date, errorClass: FilingRefusalClass): Promise<void>;
  /**
   * The ladder ran out. `status='refused'` and the row STAYS — unlike every other terminal state
   * here — because the person pressed a button and is owed the answer; the window renders it and
   * a fresh press resets the row.
   */
  refuseJunkRescue(id: string, attempts: number, errorClass: FilingRefusalClass): Promise<void>;
  listKnownLocators(mailboxId: string): Promise<KnownLocator[]>;
  listPriorKnownLocators?(mailboxId: string, folder: string, epoch: string, after: string, limit: number):
    Promise<import("./imap-types.js").PriorKnownEntry[]>;
  listKnownLocatorsWithin?(mailboxId: string, limit: number): Promise<KnownLocator[] | null>;
  listKnownLocatorRange?(mailboxId: string, folder: string, epoch: string, from: number, through: number,
    limit: number): Promise<KnownLocator[]>;
  /** How many letters {@link listKnownLocators} names per folder and epoch, counted by the database. */
  countKnownLocators?(mailboxId: string): Promise<Array<{ folder: string; uidValidity: string; letters: number }>>;
  /**
   * Record that a locator disappeared — the worker's half of the move-evidence rule. On
   * `WorkerRepo` and not `RepoPort` because only the sync loop can observe it: a disappearance
   * arrives as the adapter's `deletes`. See {@link MoveEvidence} for why it alone authorises an
   * adoption. Answers the promoted survivor's locator when removing the primary instance promoted
   * a surviving watched copy, `null` otherwise — a promoted survivor means the message is still
   * in watched space, so a delete filing is not done (`junk-filing.ts#completeFiling`).
   */
  forgetInstanceAt(mailboxId: string, locator: NativeLocator): Promise<PromotedCopy | null>;
  /** Every place on record for the letter. */
  placesOf?(messageId: string): Promise<NativeLocator[]>;
  /** Is one of these places on record for a letter marked deleted? Asked before they are forgotten. */
  anyDeletedAt?(accountId: string, mailboxId: string, places: readonly NativeLocator[]): Promise<boolean>;
  /**
   * Is `locator` the ONLY instance recorded for this message? The reconciler asks it when a move
   * finds its source absent: with no other copy on record, the message has no server instance and
   * the filing is closed. Optional: a repo that cannot answer keeps the filing for ingest.
   */
  onlyInstanceAt?(messageId: string, locator: NativeLocator): Promise<boolean>;
  /**
   * The mailbox's discovered native `\Junk`/`\Trash` paths (mail 0065) — what the reconciler
   * reads to know where a spam verdict physically files. OPTIONAL on {@link scanSentRecipients}'
   * rule: a repo that does not answer reads as "neither exists", which is the documented
   * fallback (Quarantine / refusal) and never a destructive write.
   */
  getMailboxSpecialFolders?(mailboxId: string): Promise<{
    junkFolder: string | null; trashFolder: string | null; sentFolder?: string | null;
  }>;
  /**
   * Persist the connect-time discovery ({@link MailboxAdapter.findSpecialFolders} → Junk and
   * Trash, the adapter's resolved Sent → `sent_folder`, mail 0132), re-written on every attach so
   * a renamed folder heals. OPTIONAL, as above.
   */
  setMailboxSpecialFolders?(mailboxId: string, f: SpecialFolderColumns): Promise<void>;
  /**
   * Record the Sent folder found after the attach (one the app files into, made later in another
   * app) — only while `sent_folder` is empty, and never INBOX. The attach's three-column write
   * stays the one path that moves or clears a role. OPTIONAL, as above.
   */
  fillMailboxSentFolder?(accountId: string, mailboxId: string, path: string): Promise<void>;
  /**
   * Record a Trash folder found after the attach (made later in another app) — only while
   * `trash_folder` is empty, and never INBOX. The attach's three-column write stays the one path
   * that moves or clears a role. OPTIONAL, as above.
   */
  fillMailboxTrashFolder?(accountId: string, mailboxId: string, path: string): Promise<void>;
  /**
   * Empty one stored body the way the storage cap does — real headers kept, `text=''`,
   * `html=NULL`, the closed marker, bytes released — for the two 0065 reasons. A row already
   * withheld keeps its first reason (see the column's doc). `'expunged'`, on a tombstoned row, also
   * empties the preview, deletes the search document and cuts the header block to the seven lines
   * readers of deleted mail act on, on every call.
   * Returns whether content was freed. OPTIONAL so every fake keeps compiling; the caller treats
   * absence as "cannot husk here".
   */
  huskBody?(accountId: string, messageId: string, reason: "junk_filed" | "expunged"): Promise<boolean>;
  /**
   * The reaper: tombstone messages whose every watched instance is gone (mail 0065), bounded by
   * `limit`. Each victim gets `deleted_at`, the `'expunged'` husk and a `change_log` `delete` in
   * the caller's transaction, so every client tombstones the row. Skipped deliberately: rows
   * already tombstoned; rows that never had an instance (`native_locator IS NULL`); rows marked
   * missing on the server (mail 0164), whose mirror copy is the only one; and rows
   * whose `folder_state` is reconciled-while-divergent — the junk-parked signature only the
   * `satisfiedBy` completion writes, where no watched instance is the design; and rows with our
   * pending `folder_state` whose folders agree on its `trashed_from` (an Undo of a delete), until the
   * organizer has looked for the copy. Optional; returns how many rows were tombstoned.
   */
  tombstoneInstanceless?(accountId: string, mailboxId: string, limit: number, confirmed?: readonly string[]): Promise<number>;
  /** Would {@link tombstoneInstanceless} take a letter now? Writes nothing. */
  hasPlacelessLetters?(accountId: string, mailboxId: string): Promise<boolean>;
  /**
   * Places on record of letters the reaper marked deleted. It marks none that has a place, so each was
   * found afterwards: the letter lies there, or did when it was last read. Never a letter the person
   * deleted.
   */
  listWronglyGone?(accountId: string, mailboxId: string, limit: number): Promise<NativeLocator[]>;
  /** Bounded candidates for checking whether a missing letter moved into an unread folder. */
  listInstanceless?(accountId: string, mailboxId: string, limit: number, after?: string):
    Promise<Array<{ id: string; messageIdHeader: string | null }>>;
  /**
   * The letters ohmail filed into the provider's Junk (the reaper's exempt shape) whose stored
   * location is in `folder`: live, not missing on the server, no copy on record. Paged by id.
   * Optional; absence reads as none.
   */
  listJunkParked?(
    accountId: string, mailboxId: string, opts: { folder: string; afterId?: string; limit: number },
  ): Promise<JunkParkedRow[]>;
  /**
   * Tombstone the Junk-filed letters the server no longer holds, as the reaper does. Each row is
   * re-read with {@link listJunkParked}'s filter and spared unless its stored location still equals
   * the one given. Returns how many were tombstoned. Optional.
   */
  tombstoneJunkParkedGone?(accountId: string, mailboxId: string, gone: readonly JunkParkedRow[]): Promise<number>;
  /**
   * The letters a landed delete parked in the provider's Trash `folder`: tombstoned, not missing on
   * the server, a stored location, no copy on record, and a `folder_state` converged on `folder`.
   * Paged by id. Optional; absence reads as none.
   */
  listTrashParked?(
    accountId: string, mailboxId: string, opts: { folder: string; afterId?: string; limit: number },
  ): Promise<TrashParkedRow[]>;
  /**
   * Take parked letters the server no longer holds out of Trash: per row, one conditional delete of
   * its `folder_state` (the desire given, observed in `trash`, the row still that tombstoned,
   * copyless letter at the stored location read), then the `'expunged'` husk for the rows it took.
   * `deleted_at` and the locator stay, and no change row is written. Answers the ids dropped. Optional.
   */
  dropGoneFromTrash?(accountId: string, mailboxId: string, trash: string, rows: readonly TrashGoneRow[]): Promise<string[]>;
  /**
   * The stored identity of these letters of the account, by id: what {@link MailboxAdapter.findLetters}
   * asks a copy to prove. A read. Optional; absence reads as none.
   */
  letterIdentities?(accountId: string, ids: readonly string[]): Promise<Map<string, Omit<LetterAsk, "key">>>;
  /**
   * Which of these messages owe their `ohmail/Quarantine` placement to an AI AUTO-APPLY (mail
   * 0065) — a graduated pattern's per-message act, not a user's press and not a rule. The
   * amended product rule allows only USER-COMMANDED writes into the provider's \Junk, so the
   * reconciler's junk mapping excludes these: they file to `ohmail/Quarantine` exactly as
   * before, the conservative direction. The organizer's impersonation filings are excluded the same
   * way. OPTIONAL; a repo without it excludes nothing, which is
   * wrong ONLY toward the narrower action (fakes never junk-file at all unless they opt in).
   */
  listAiAutoAppliedQuarantine?(accountId: string, messageIds: readonly string[]): Promise<string[]>;
  /**
   * `junk_filed` husks whose message is alive in watched space — a live primary instance row,
   * `deleted_at` clear — the population the rescue verb never touched. Instances exist only for
   * enumerated folders and the filing completion forgets the parked junk locator, so having a
   * primary instance IS being alive outside Junk; no junk-path comparison to drift. Ordered by
   * message id, bounded, keyset-paged on `afterId`: a refused row keeps its husk and stays a
   * candidate, so a cursorless page would re-offer the same refusals for ever. Optional; absence
   * reads as no candidates, never a wrong restore.
   */
  listJunkFiledHusks?(
    accountId: string, mailboxId: string,
    opts: { limit: number; afterId?: string; messageIds?: readonly string[] },
  ): Promise<JunkFiledHuskRow[]>;
  /**
   * The mailbox's live BLANK rows (`blank-repair.ts`): one of the two dedup keys an empty source
   * normalizes to, and every column an empty parse leaves empty. Each with its places, primary
   * first, at most `placeLimit` in all, how many it holds in all, and its folder_state. A real
   * content-free letter matches too; the repair tells the two apart by the bytes. Optional: absent
   * reads as none.
   */
  listBlankMessages?(mailboxId: string, placeLimit?: number): Promise<BlankMessageRow[]>;
  /**
   * VERIFY + REWRITE one `junk_filed` husk from bytes the caller re-read off the mail server —
   * the shared seam (`husk-restore.ts`) both restore doors end at; see its header for the
   * identity witness, the lock-and-recheck idempotency and the at-cap posture. On the repo so
   * the worker's fence transaction is the one it runs inside. OPTIONAL, as above.
   */
  unhuskJunkFiledBody?(
    accountId: string, husk: JunkHuskIdentity, fresh: NormalizedMessage, capBytes: number | null,
  ): Promise<JunkUnhuskOutcome>;
  /**
   * This mailbox's `storage_cap` husks with a live primary instance, not deleted and not missing
   * on the server, newest first (`coalesce(date, created_at) desc, id desc`), keyset-paged on
   * `before`. Instances exist only for watched folders, so Junk is never offered. Optional, as above.
   */
  listStorageCapHusks?(
    accountId: string, mailboxId: string, opts: { limit: number; before?: StorageCapHuskKey },
  ): Promise<StorageCapHuskRow[]>;
  /** The storage refill's verify/rewrite (`husk-restore.ts#refillStorageCapBody`), on this repo's connection. */
  refillStorageCapBody?(
    accountId: string, mailboxId: string, husk: JunkHuskIdentity, fresh: NormalizedMessage, capBytes: number,
  ): Promise<StorageCapRefill>;
  /**
   * The invitation pass's place and next page (mail 0204, `@trafficflow/db#invitationBackfillPage`):
   * this mailbox's letters after the cursor, and the candidates among them. OPTIONAL, as above: a
   * repo without it runs no pass and marks nothing done.
   */
  invitationBackfillPage?(
    accountId: string, mailboxId: string, opts: { after?: string | null; limit: number },
  ): Promise<InvitationBackfillPage>;
  /**
   * The invitation pass's settle (the cursor, the row, the changes), on this repo's connection: the
   * letters changed, and the word when the store refused the row for its value (the place is then
   * settled without it). Any other fault of the store is thrown.
   */
  invitationBackfillSettle?(a: {
    accountId: string; mailboxId: string; cursor: string | null; finished?: boolean; at: Date; invitation?: InvitationWrite;
  }): Promise<InvitationBackfillSettled>;
  /** One primary-key read of the account's counter row; `null` when it has none. */
  storageRefillCounter?(accountId: string): Promise<StorageRefillCounter | null>;
  /** Why the storage refill must wait for this account, or `null` when it need not. */
  storageRefillHold?(accountId: string): Promise<StorageRefillHold | null>;
  /** `recomputeAccountStorage` in this repo's transaction (the caller's fence). */
  recountAccountStorage?(accountId: string, now: Date): Promise<AccountRecount>;
  /**
   * Every UID of this mailbox that is still owed — failed, and neither ingested nor written off as
   * void. Read at the top of every cycle and merged into the adapter's known-set, which is what
   * stops the poison body being re-fetched on every pass.
   */
  listMessageFailures(mailboxId: string): Promise<MessageFailureRow[]>;
  /**
   * THE LOCAL BACKSTOP'S RUN, from the store: how many unresolved write-offs under `version` were
   * first written after the newest message this mailbox stored (at most `cap`), and — where that
   * is `cap` — when the cap-th newest was written. Reads at most `cap` failure rows; the newest
   * stored message is read only when a counted row exists and the caller passed no `newestStored`,
   * and then returned so the caller can keep it. OPTIONAL: a repo without it counts in memory.
   */
  writeOffRun?(
    mailboxId: string, version: string, cap: number, exemptCodes: readonly string[],
    newestStored?: { at: Date | null },
  ): Promise<{ count: number; heldSince: Date | null; newestStored?: { at: Date | null } }>;
  /**
   * Record (or re-record) one failure, and return the row's attempt count after the write.
   *
   * NOT best-effort at the call site, unlike the `audit_log` row beside it, and that is the whole
   * reason this method exists: the folder cursor may only cross a UID once this row is committed.
   * A caller that swallows a throw here is the mail-loss defect, restored.
   */
  recordMessageFailure(mailboxId: string, input: MessageFailureInput): Promise<number>;
  /**
   * Claim the failures this cycle may retry, atomically, and say what was claimed. One
   * conditional UPDATE: two workers mid-leader-handover both run this, the claim is the decision,
   * the loser blocks on the row lock and matches nothing. Due is `resolved_at IS NULL AND
   * (next_attempt_at <= now() OR attempted_version IS DISTINCT FROM version)`; the version arm
   * self-disarms, so a deploy carrying a parser fix wakes every owed UID once.
   * `holdScheduleForCodes` names codes whose claim writes `next_attempt_at = NULL` —
   * deterministic failures, due again only on a new build, never a later hour (one production row
   * reached 297 hourly attempts).
   */
  claimMessageFailures(
    mailboxId: string,
    opts: {
      version: string; now: Date; limit: number; nextAttemptAt: Date | null;
      holdScheduleForCodes?: readonly string[];
    },
  ): Promise<MessageFailureRow[]>;
  /**
   * Close a failure: it was ingested, or it is gone from the server, or its epoch was renumbered.
   *
   * Idempotent and outside any ingest transaction, deliberately. A crash between the commit and
   * this write leaves the row owed, the next cycle re-reads the same UID, and `planChange`'s
   * dual-key lookup answers `duplicate` — so the replay converges instead of writing a second row.
   */
  resolveMessageFailure(
    mailboxId: string, site: { folder: string; uidValidity: string; uid: number },
  ): Promise<void>;
  /**
   * Desired-state rows still owed an IMAP move. `limit` is the reconciler's per-cycle budget and
   * comes with an ORDER BY: an unordered LIMIT reads physical row order, which moves under UPDATE
   * and VACUUM, so the same rows could be handed over pass after pass. Oldest first — the mail
   * filed first reaches the server first; absent means unbounded. Due rows only (mail 0058): a
   * deferred row is omitted, or the fixed oldest-first allowance would spend every cycle on the
   * same stuck row and starve fresh mail. The row is not retired — it stays `pending` and
   * `MailboxDTO.pendingMoves` still counts it. See {@link deferFolderReconcile}.
   */
  listPendingFolderStates(mailboxId: string, limit?: number, only?: readonly string[]): Promise<PendingFolderState[]>;
  /**
   * The one-time release of own-address mail WE filed at the gate — `@trafficflow/db#releaseOwnMailAtGate`.
   * Desired-state only, inside the caller's transaction; returns how many rows it released.
   */
  releaseOwnMailAtGate(accountId: string, mailboxId: string, limit: number): Promise<number>;
  /**
   * Letters of senders the person let in, lying in the provider's Junk since `since`, go where the
   * person's rule says (`junk-allowed.ts`). Desired-state only, inside the caller's transaction;
   * answers how many. Optional: a repo without it lifts none.
   */
  liftAllowedFromJunk?(scope: JunkLiftScope): Promise<number>;
  /** The letters such a rule would bring out were their sender confirmed: the provider said nothing of it. */
  junkLettersToConfirm?(scope: JunkLiftScope): Promise<Array<{ messageId: string; fromAddress: string; ref: string }>>;
  /** The letter's own signature confirmed its sender. */
  confirmJunkSender?(accountId: string, messageId: string): Promise<void>;
  /**
   * WHERE "NOT JUNK" BRINGS A LETTER: the place the person's own rule gives its sender; `null`, the inbox,
   * where none does, a rule keeps the mail back or ohmail does not hold the letter. The one answer for the
   * organizer's move and for the sentence the window says ({@link DrizzleRepo.notJunkPlaces}).
   */
  notJunkPlace?(at: JunkCoordinate): Promise<string | null>;
  /**
   * Defer one refused move: record the refusal and when it may be attempted again (mail 0058).
   * Writes `attempts`, `next_attempt_at` and `error_class`, nothing else: touching the intent
   * columns would let a server's refusal edit what the user asked for; touching
   * `reconcile_status` would invent a terminal state — the row is still owed; touching
   * `updated_at` would move its place in the oldest-first queue. `attempts` is absolute because
   * one organizer writes one mailbox, so the caller's read-then-write is not a race. `errorClass`
   * (mail 0097) is a `FILING_REFUSAL_CLASSES` member the caller mapped — never the server's own
   * words, which stay in the `reconcile.move.failed` audit row.
   */
  deferFolderReconcile(
    messageId: string,
    next: { attempts: number; nextAttemptAt: Date; errorClass: FilingRefusalClass },
  ): Promise<void>;
  /** {@link deferFolderReconcile}, one flag over: defer a refused `\Seen` write. */
  deferFlagReconcile(
    messageId: string, next: { attempts: number; nextAttemptAt: Date },
  ): Promise<void>;
  /**
   * Append MANY audit rows in one INSERT.
   *
   * Same rows, same columns, same order as `recordAudit` would have written them one at a time —
   * this exists only because the batched filing path produces up to a chunk's worth at once and a
   * round trip each is the cost it was written to remove. OPTIONAL on the port so alternative
   * repos and test fakes keep compiling; a caller that does not find it falls back to the loop.
   */
  recordAuditMany?(
    accountId: string, rows: ReadonlyArray<{ action: string; payload: unknown; inverse: unknown }>,
  ): Promise<void>;
  /**
   * Read-state rows still owed an IMAP `\Seen` write (mail 0024), DUE ONES ONLY.
   *
   * The due filter is {@link listPendingFolderStates}'s, and so is `limit` — the same per-cycle
   * budget, ordered oldest first, for the same reason: a `\Seen` write is one IMAP round trip per
   * message exactly as a move is, so an unbounded queue here is the same monopoly on the worker's
   * serial cycle that the folder budget was written to end. Absent means unbounded, which is what
   * a caller reading the whole queue for a report wants and no caller doing IMAP work does.
   */
  listPendingFlagStates(mailboxId: string, limit?: number, excludedFolders?: readonly string[]): Promise<PendingFlagState[]>;
  upsertFlagState(messageId: string, s: FlagStateRow): Promise<void>;
  /**
   * Adopt an EXTERNAL `\Seen` change observed on the server — the inbound half of read-state reconciliation.
   *
   * Account-scoped by the mailbox, and USER-WINS in the one direction that matters: if our own
   * write is still pending (`last_set_by = 'us'` and desired ≠ observed) the external value is
   * IGNORED and `applied` comes back false. Without that check a reconcile cycle would read the
   * pre-write flag back off the server and overwrite the intent the user expressed two seconds
   * ago — the optimistic flip would visibly snap back. A row whose STORE answer was lost
   * (`conflict`) records the report as the server's flag instead, and `applied` is false too.
   */
  applyExternalFlag(
    mailboxId: string, locator: NativeLocator, seen: boolean,
  ): Promise<ExternalFlagOutcome | null>;
  /**
   * Run `fn` inside ONE database transaction with a tx-scoped repo:
   * `recordChange`/`allocateSeq` and every entity write commit atomically. The
   * caller MUST keep all network (IMAP/Anthropic) OUT of this callback.
   */
  transaction<T>(fn: (repo: DrizzleRepo) => Promise<T>): Promise<T>;
}

// A query runner: either a top-level db handle (postgres-js in prod, PGlite in
// tests) or an ambient transaction handle. Both satisfy `Tx` (PgDatabase), so the
// repo is driver-agnostic and always operates on the handle it was
// constructed with (a fresh one per transaction).
type Db = Tx;

function rowToStored(r: typeof messages.$inferSelect): StoredMessage {
  return {
    id: r.id,
    dedupKey: r.dedupKey,
    nativeLocator: (r.nativeLocator as NativeLocator | null) ?? { folder: "", ref: "0:0" },
    threadId: r.threadId ?? null,
    // The four columns the dual-key lookup verifies a legacy hit against. Already
    // selected — this row is a `SELECT *` — and previously discarded.
    messageIdHeader: r.messageIdHeader ?? null,
    bodyHash: r.bodyHash,
    subject: r.subject,
    fromAddress: r.fromAddress,
    arrivedAt: r.arrivedAt ?? null,
    ...(r.deletedAt != null ? { deletedAt: r.deletedAt } : {}),
    // Mail 0164, off the same row: an arrival of a letter marked missing clears the mark.
    ...(r.serverMissingAt != null ? { serverMissing: true as const } : {}),
  };
}

function parseUid(ref: string): number {
  const uid = Number(ref.split(":")[1]);
  return Number.isFinite(uid) ? uid : 0;
}

/**
 * The server epoch half of a `makeRef` locator, or `"0"` when the ref does not carry one.
 *
 * `"0"` is the sentinel the folder cursor already uses for "no epoch known", and returning it for
 * a malformed ref is the safe direction: `buildCursor` keeps only the entries whose epoch MATCHES
 * the folder's, so an unnameable epoch drops the entry out of the known-set and the message is
 * re-enumerated rather than silently assumed present.
 */
function parseUidValidity(ref: string): string {
  const v = ref.split(":")[0];
  return v !== undefined && /^[0-9]+$/.test(v) ? v : "0";
}

/** desired === observed → we are converged; otherwise a move is still owed. */
function reconcileStatusFor(s: FolderStateRow): "pending" | "reconciled" {
  if (s.desiredFolder === s.observedFolder) return "reconciled";
  // The spam verdict's completion: the pile stays `ohmail/Quarantine` (what views project), the
  // server's truth is the native junk path, and `satisfiedBy` — set ONLY by that completion
  // write — says the difference is fulfilment, not divergence. See `FolderStateRow.satisfiedBy`.
  return s.satisfiedBy != null && s.satisfiedBy === s.observedFolder ? "reconciled" : "pending";
}

/** The same derivation for read-state: never set by hand, so a row cannot lie about converging. */
function flagStatusFor(s: FlagStateRow): "pending" | "reconciled" {
  return s.desiredSeen === s.observedSeen ? "reconciled" : "pending";
}

/**
 * The shared due predicate for deferred mutations (mail 0058), now defined in
 * `packages/db/src/folder-state-pending.ts` — this is one line over it. That module owns every
 * predicate over the table's pending set and states why this queue stays wider than the strip's
 * count: it must keep carrying the status-repair rows and the external rows the user-wins rule
 * skips, or every status repair would strand pending for ever, invisibly. The instant comes from
 * the application clock, matching `deferFolderReconcile`'s write side, so database/worker clock
 * skew cannot stretch or shrink a deferral.
 */
function dueNow(col: AnyPgColumn): SQL | undefined {
  return sharedDueNow(col, new Date());
}

/**
 * Canonical-path SUBTREE membership, as exact string functions — never LIKE: a folder name may
 * contain `_` (the validator refuses only the LIST wildcards `%`/`*`), and an unescaped LIKE
 * pattern would let `a_b` claim `axb/…`. Module-level rather than a repo method so the known-set
 * census (`known-set-cache.test.ts`) enumerates operations, not fragment builders.
 */
/** Rows per `recordChanges` INSERT inside the rename swap — see the chunk note at the call. */
const RENAME_CHANGE_CHUNK = 2000;

/**
 * Rows per INSERT where a message decides how many rows there are: no statement's parameter count
 * may grow with what a sender attached or addressed. Under every store's bound-parameter ceiling
 * (postgres.js refuses 65,534, SQLite 32,766) at every width these tables have.
 */
const MESSAGE_ROWS_CHUNK = 100;

/**
 * Rows per page of `listKnownLocators`. PGlite parses a result on one turn of the loop, so a
 * mailbox read whole held the engine for its whole length (74,003 rows: 0.6 s and more).
 */
export const KNOWN_LOCATOR_PAGE_ROWS = 5_000;

/**
 * An INBOX instance recorded beside a row that still stands on its Sent copy — what the ingest
 * wrote for a letter to yourself before `dedup.ts`'s `received_copy`. Kept out of the known-set,
 * so the next pass fetches that copy with its flags and the arm gives it the row. A row whose
 * desire has left Sent (our move in flight) keeps it known. `coalesce` so a row with no locator
 * reads as not-Sent rather than NULL, which `not` would turn into an exclusion. Sent is the
 * Sent-shaped names or the mailbox's recorded `sent_folder`, read with the range or bound once
 * for a paged scan; `coalesce` again, for an unrecorded one.
 */
function inboxCopyOfSentRow(recordedSent: string | null | SQL, pgRange: boolean): SQL {
  const sent = [...SENT_SHAPED_PATHS];
  const recorded = (folder: SQL) => sql`coalesce(${folder} = ${recordedSent}, false)`;
  const copy = [
    eq(messageInstances.folder, "INBOX"),
    eq(messageInstances.isPrimary, false),
    or(
      inArray(sql`coalesce(lower(${messages.nativeLocator}->>'folder'), '')`, sent),
      recorded(sql`${messages.nativeLocator}->>'folder'`),
    ),
  ];
  const staysSent = [
    inArray(sql`lower(${folderState.desiredFolder})`, sent),
    recorded(sql`${folderState.desiredFolder}`),
  ];
  if (!pgRange) return and(...copy, or(isNull(folderState.desiredFolder), ...staysSent))!;
  // Only a possible Sent copy needs its filing decision. No row means no move away.
  return sql`case when ${and(...copy)} then coalesce((
    select ${or(...staysSent)}
    from ${folderState} where ${folderState.messageId} = ${messageInstances.messageId}
  ), true) else false end`;
}

/**
 * The junk-parked signature — reconciled while divergent — which only the `satisfiedBy` completion
 * writes: there, "no watched instance" is the design, not a disappearance.
 */
const JUNK_PARKED = sql`exists (select 1 from ${folderState}
      where ${folderState.messageId} = ${messages.id}
        and ${folderState.reconcileStatus} = 'reconciled'
        and ${folderState.desiredFolder} <> ${folderState.observedFolder})`;

/**
 * An Undo of a delete: our pending row whose folders agree on the origin the delete recorded, the
 * mark `MessageService.restore`'s cancel leaves. Its copy may be in Trash by a move whose answer was
 * lost; the organizer looks there before it settles the row.
 */
const AWAITING_ITS_COPY = sql`exists (select 1 from ${folderState}
      where ${folderState.messageId} = ${messages.id}
        and ${folderState.reconcileStatus} = 'pending'
        and ${folderState.lastSetBy} = 'us'
        and ${folderState.desiredFolder} = ${folderState.observedFolder}
        and ${folderState.trashedFrom} = ${folderState.desiredFolder})`;

/** {@link WorkerRepo.listJunkParked}'s filter, shared with the re-read before a tombstone. */
function junkParkedRows(accountId: string, mailboxId: string, folder: string): SQL {
  return and(
    eq(messages.accountId, accountId),
    eq(messages.mailboxId, mailboxId),
    isNull(messages.deletedAt),
    isNull(messages.serverMissingAt),
    sql`${messages.nativeLocator}->>'folder' = ${folder}`,
    sql`not exists (select 1 from ${messageInstances} where ${messageInstances.messageId} = ${messages.id})`,
    JUNK_PARKED,
  )!;
}

/** {@link WorkerRepo.listTrashParked}'s filter: a landed delete's park, converged on `folder`. */
function trashParkedRows(accountId: string, mailboxId: string, folder: string): SQL {
  return and(
    eq(messages.accountId, accountId),
    eq(messages.mailboxId, mailboxId),
    isNotNull(messages.deletedAt),
    isNull(messages.serverMissingAt),
    sql`${messages.nativeLocator}->>'folder' is not null`,
    sql`not exists (select 1 from ${messageInstances} where ${messageInstances.messageId} = ${messages.id})`,
    sql`exists (select 1 from ${folderState}
      where ${folderState.messageId} = ${messages.id} and ${folderState.reconcileStatus} = 'reconciled'
        and ${folderState.desiredFolder} = ${folder} and ${folderState.observedFolder} = ${folder})`,
  )!;
}

/** Candidates the reaper checks per statement — see {@link instancelessCandidates}. */
const REAPER_CHECK_CHUNK = 64;

/**
 * The reaper's candidates, in id order: the mailbox's live located messages EXCEPT the ids its
 * instances name — one set operation, so each table is read once and nothing is probed per
 * message (a per-message probe re-scanned the instance table, and sized it, once a message).
 * A SUPERSET of the victims: a message with no instance at all is never among those ids. The
 * caller applies the whole predicate to these ids alone, so the answer is the full scan's.
 * Module-level so the known-set census enumerates operations, not fragment builders.
 */
async function instancelessCandidates(
  db: Db, accountId: string, mailboxId: string, page?: { limit: number; after?: string },
): Promise<string[]> {
  const query = db.select({ id: messages.id }).from(messages)
    .where(and(
      eq(messages.mailboxId, mailboxId),
      eq(messages.accountId, accountId),
      isNull(messages.deletedAt),
      sql`${messages.nativeLocator} is not null`,
      // Mail 0164: a letter marked missing on the server has no instance BY DESIGN; the mirror
      // holds its only copy, and the reaper's husk would destroy it.
      isNull(messages.serverMissingAt),
      page?.after === undefined ? undefined : sql`${messages.id} > ${page.after}`,
    ))
    .except(db.select({ id: messageInstances.messageId }).from(messageInstances)
      .where(eq(messageInstances.mailboxId, mailboxId)))
    .orderBy(asc(messages.id));
  const rows = await (page ? query.limit(page.limit) : query);
  return rows.map((r) => r.id);
}

/** The reaper's victims and their threads: live letters with no place left, less every exclusion. */
async function placelessLetters(
  db: Db, accountId: string, mailboxId: string, limit: number, confirmed?: readonly string[],
): Promise<{ victims: string[]; threadsOf: Set<string> }> {
  const candidates = confirmed ?? await instancelessCandidates(db, accountId, mailboxId);
  const victims: string[] = [];
  const threadsOf = new Set<string>();
  for (let at = 0; at < candidates.length && victims.length < limit; at += REAPER_CHECK_CHUNK) {
    const chunk = candidates.slice(at, at + REAPER_CHECK_CHUNK);
    // Padded with its own last id, so the statement's text (and its plan) is one for every chunk.
    while (chunk.length < REAPER_CHECK_CHUNK) chunk.push(chunk[chunk.length - 1]!);
    const rows = await db.select({ id: messages.id, threadId: messages.threadId }).from(messages)
      .where(and(
        inArray(messages.id, chunk),
        eq(messages.mailboxId, mailboxId),
        eq(messages.accountId, accountId),
        isNull(messages.deletedAt),
        sql`${messages.nativeLocator} is not null`,
        isNull(messages.serverMissingAt),
        sql`not exists (select 1 from ${messageInstances}
              where ${messageInstances.messageId} = ${messages.id})`,
        sql`not ${JUNK_PARKED}`,
        sql`not ${AWAITING_ITS_COPY}`,
      ))
      .orderBy(asc(messages.id))
      .limit(limit - victims.length);
    for (const r of rows) {
      victims.push(r.id);
      if (r.threadId !== null) threadsOf.add(r.threadId);
    }
  }
  return { victims, threadsOf };
}

/**
 * Marked deleted because no place was left, not by the person: a delete of theirs files the letter to
 * Trash, or is owed, or left its origin behind (`folder_state.trashed_from`), and a folder of theirs
 * swept into Trash left no locator.
 */
const GONE_WITHOUT_PRESS = sql`(${messages.deletedAt} is not null and ${messages.nativeLocator} is not null and not exists (
    select 1 from ${folderState} gwp_fs join ${mailboxes} gwp_mb on gwp_mb.id = ${messages.mailboxId}
     where gwp_fs.message_id = ${messages.id}
       and (gwp_fs.desired_folder = gwp_mb.trash_folder or gwp_fs.reconcile_status = 'pending' or gwp_fs.trashed_from is not null)
  ))`;

/**
 * Messages of one mailbox whose locator, an instance or a `folder_state` folder is spelled the
 * pre-0.22 way (`ohmail/Reads`), in id order. Module-level, as the reaper's candidates are, so the
 * known-set census enumerates operations, not fragment builders.
 */
async function legacyNewsCandidates(db: Db, accountId: string, mailboxId: string, limit: number): Promise<Array<{ id: string }>> {
  const legacy = LEGACY_NEWS_FOLDER;
  return db.select({ id: messages.id }).from(messages).where(and(
    eq(messages.mailboxId, mailboxId), eq(messages.accountId, accountId),
    or(
      sql`exists (select 1 from ${messageInstances} where ${messageInstances.messageId} = ${messages.id} and ${messageInstances.folder} = ${legacy})`,
      sql`${messages.nativeLocator}->>'folder' = ${legacy}`,
      sql`exists (select 1 from ${folderState} where ${folderState.messageId} = ${messages.id} and (${folderState.desiredFolder} = ${legacy} or ${folderState.observedFolder} = ${legacy}))`,
    ),
  )).orderBy(asc(messages.id)).limit(limit);
}

/* `SQLWrapper` and never `unknown`: what this takes is a column or a fragment, and both are
   SQL entities. Typed `unknown` the parameter also admitted a bare JavaScript value, which reaches
   a raw template with no column encoder — the class that made a phone's stop record nothing. The
   dialect census's binding arm reads this signature, so the loose type was a hole in the census
   as much as in the call. */
function inSubtree(col: SQLWrapper, path: string) {
  // `length(${path})` in SQL and never a JS `path.length`: both stores count CHARACTERS here while
  // `String.length` counts UTF-16 code units, so any astral character in a folder name (an emoji is
  // one character and two JS units) would shear the prefix arithmetic and leave descendants under
  // the old path.
  //
  // `substr(x, 1, n)` and `length(x)` rather than `left(x, n)` and `char_length(x)`: the pairs are
  // the same functions, and only the second spelling of each exists on the device store — where
  // this ran as written it would have answered `no such function: left`.
  return sql`(${col} = ${path} or substr(${col}, 1, length(${path}) + 1) = ${path + "/"})`;
}

/** The `attachments` rows {@link DrizzleRepo.insertAttachments} writes for one message. */
export function attachmentRowsOf(messageId: string, accountId: string, rows: readonly AttachmentMeta[]): Array<typeof attachmentsTbl.$inferInsert> {
  return rows.map((a) => ({
    accountId, messageId,
    ...(a.bytesOnDemand && a.partId !== null ? { id: deferredAttachmentId(messageId, a.partId) } : {}),
    filename: a.filename,
    contentType: a.contentType,
    sizeBytes: a.sizeBytes,
    partId: a.partId,
    contentId: a.contentId,
    inline: a.inline,
    // The content digest computed at parse. Persisted so an operator can answer
    // "are these two attachments the same file" without the bytes — which we do not have and
    // must not store (§13.2/§14). The FINGERPRINT reads the in-memory value, never this column,
    // for the reason the ruling prohibits a backfill: a stored column is not what ingest hashes.
    contentSha256: a.contentSha256,
  }));
}

/**
 * THE ONE DOOR `messages` ROWS ARE INGESTED THROUGH — {@link DrizzleRepo.insertMessage}'s single row,
 * and the worker's batched ingest's run of them. A row another ingest already owns is not returned.
 * `inStoreOrder`: each row a microsecond after the one before it, so one transaction's rows keep
 * the order they were written in, as one transaction per row does.
 */
export async function insertMessageRows(
  db: Db, d: Dialect, mailboxId: string, inputs: readonly InsertMessageInput[],
  opts: { mustBeLive?: MailboxMustBeLive | undefined; inStoreOrder?: boolean } = {},
): Promise<Array<typeof messages.$inferSelect & { atMicros?: string }>> {
  /* THE MAILBOX TOMBSTONE, IN THIS TRANSACTION AND BEFORE THIS WRITE. The row's key to
     `mailboxes` refuses the account sweep, which deletes that parent — and nothing at all for
     the mailbox's own erasure, which leaves the row standing. This branch holds no `messages`
     row yet, so it is not the erasing sweep's deadlock partner.
     ASKED BY THE CALLER'S OWN STATEMENT when one is handed over: `mustBeLive` is the
     change-log allocation this commit is already sending, which takes this row at this strength
     and refuses this stamp — a read here would be a second round trip per message. */
  await fenceErasedMailbox(db as unknown as Tx, d, mailboxId, "share", opts.mustBeLive);
  const out: Array<typeof messages.$inferSelect & { atMicros?: string }> = [];
  // Asked for by the worker's batched ingest only, which runs on the server's store.
  const inStoreOrder = opts.inStoreOrder === true && d.name === "pg";
  for (let at = 0; at < inputs.length; at += MESSAGE_ROWS_CHUNK) {
    const rows = inputs.slice(at, at + MESSAGE_ROWS_CHUNK).map((input, i) => {
      if (inStoreOrder) return { ...messageRowOf(input), createdAt: pgOnly(sql`now() + (${at + i} * interval '1 microsecond')`) };
      return messageRowOf(input);
    });
    const insert = db.insert(messages).values(rows).onConflictDoNothing({ target: [messages.mailboxId, messages.dedupKey] });
    // Only a single arrival has its full chain here. Runs and long chains
    // keep the indexer's byte budget and resumable cursor.
    const ids = threadAnchorResolver !== undefined && inputs.length === 1 ? inputs[0]!.threadCitations : undefined;
    if (ids && ids.length <= MAX_THREAD_CANDIDATES) {
      const lock = assertThreadStructure(db, inputs[0]!.accountId);
      const [row] = d.name === "pg" && ids.length
        ? await lock.insertCitedMessage(insert.returning().getSQL(), ids)
        : await insert.returning();
      if (row) {
        if (d.name !== "pg" && ids.length) {
          await lock.insertCitations(ids.map((citedId, priority) => ({ messageId: row.id, citedId, priority })));
        }
        lock.indexedMessage = row.id;
        out.push(row);
      }
    } else if (inStoreOrder) {
      // And each row's place in the storage window, to the microsecond.
      out.push(...await insert.returning({
        ...getTableColumns(messages),
        atMicros: pgOnly(sql<string>`(extract(epoch from coalesce(${messages.date}, ${messages.createdAt})) * 1000000)::bigint::text`),
      }));
    } else {
      out.push(...await insert.returning());
    }
  }
  return out;
}

/**
 * New conversations the worker's batched ingest started, as {@link DrizzleRepo.upsertThread} inserts
 * one; a root another writer took since the run read it inserts nothing. The count inserted.
 */
export async function insertNewThreads(
  db: Db, accountId: string,
  rows: ReadonlyArray<{ id: string; rootMessageIdHeader: string | null; subject: string; participants: EmailAddress[]; lastMessageAt: Date | null }>,
): Promise<number> {
  if (rows.length === 0) return 0;
  const made = await db.insert(threads).values(rows.map((t) => ({
    id: t.id, accountId, rootMessageIdHeader: t.rootMessageIdHeader, subject: t.subject,
    participants: t.participants.slice(0, MAX_THREAD_PARTICIPANTS), lastMessageAt: t.lastMessageAt,
  }))).onConflictDoNothing({ target: [threads.accountId, threads.rootMessageIdHeader] }).returning({ id: threads.id });
  return made.length;
}

/** A locator as the `message_instances` tuple {@link DrizzleRepo.insertMessage} records it under. */
export function instanceTupleOf(locator: NativeLocator): { folder: string; uidvalidity: bigint; uid: number } {
  return { folder: locator.folder, uidvalidity: BigInt(parseUidValidity(locator.ref)), uid: parseUid(locator.ref) };
}

/**
 * The `messages` row an insert writes — {@link DrizzleRepo.insertMessage}'s, and the worker's
 * batched ingest's, so the two cannot write different rows for one letter.
 */
export function messageRowOf(input: InsertMessageInput): typeof messages.$inferInsert {
  return {
    accountId: input.accountId, mailboxId: input.mailboxId,
    // Bounded HERE and only here (`stored-values.ts`): the dedup key above was made from the values
    // as sent. A Message-ID over the btree ceiling is stored as none: the row stands alone in its
    // thread and a reply to it carries no In-Reply-To.
    messageIdHeader: storedMessageId(input.canonical.messageIdHeader),
    bodyHash: input.canonical.bodyHash,
    dedupKey: input.dedupKey,
    subject: storedSubject(input.subject), fromAddress: storedAddress(input.fromAddress), date: input.date,
    // `?? null` reproduces the column's own default: no INTERNALDATE means "arrival not
    // recorded" on disk, and the sort clamp stays off for this row (mail 0119).
    arrivedAt: input.arrivedAt ?? null,
    // `?? null` reproduces the column's own default (nullable, no default expression) — the
    // recipients' rule one line down, applied to the sender's display name (mail 0057).
    fromName: input.fromName ?? null,
    // `?? []` reproduces the two columns' own `'[]'::jsonb` default, on the same argument as
    // `unread ?? true` below: this is the ONE place the ingest mapping for recipients is
    // visible, and a caller with nothing to report writes what the database would have written.
    // The value is an `EmailAddress[]`, stored as jsonb — the shape
    // `materialize.ts#messageRowToDTO` reads and the shape `cloud-mirror.ts` writes from the
    // DTO into the same columns of the local mail database.
    toAddresses: input.to ?? [],
    ccAddresses: input.cc ?? [],
    nativeLocator: input.nativeLocator,
    noAi: input.flags.no_ai, noForward: input.flags.no_forward,
    noKb: input.flags.no_kb, priority: input.flags.priority,
    snippet: input.snippet ?? "",
    sensitivityCategory: input.sensitivityCategory ?? null,
    hasAttachments: input.hasAttachments ?? false,
    attachmentCount: input.attachmentCount ?? 0,
    // `?? true` reproduces the column default for a caller that has no read-state to report,
    // so this is the ONE place the default is spelled out and the ingest mapping is visible.
    unread: input.unread ?? true,
    // `?? null` and NOT a `"unauthenticated"` literal. The column is nullable with no default
    // precisely so "nobody stated a verdict" is distinguishable on disk from "a caller looked
    // and stated `unauthenticated`", and `rules.ts#AuthVerdict` fixes the reading of NULL. A
    // literal here would fabricate the second from the first.
    //
    // `ON CONFLICT DO NOTHING` below means a racing LOSER never reaches this write: the
    // winner's verdict is the one on the row, and the loser returns `created: false` and
    // writes nothing. That is the correct outcome — both computed the same verdict from the
    // same bytes — and it is why this needs no conflict clause of its own.
    authVerdict: input.authVerdict ?? null,
    // The identity fact `planChange` computed: `'none'` for checked-and-clean. A caller the type
    // could not reach (untyped JS) leaves NULL — "never checked", the backfill's question.
    senderCheck: input.senderCheck === undefined ? null : input.senderCheck === null ? "none" : "impersonation",
    senderCheckBrand: input.senderCheck ? input.senderCheck.brand : null,
    // …and that the store wrote it as it took the message in (mail 0149): the Screener dates such a
    // claim by this row's own record time, which a backfilled row's fact never earns.
    senderCheckBy: input.senderCheck === undefined ? null : "ingest",
    unconfirmedHold: input.unconfirmedHold === true ? true : null,
  };
}

/** The `folder_state` row {@link DrizzleRepo.upsertFolderState} inserts for a message with none. */
export function folderStateRowOf(messageId: string, s: FolderStateRow): PgInsertValue<typeof folderState> {
  return {
    messageId, accountId: accountOfMessage(messageId), desiredFolder: s.desiredFolder, observedFolder: s.observedFolder,
    lastSetBy: s.lastSetBy, reconcileStatus: reconcileStatusFor(s), conflict: false,
    ...(s.admissionThreadId === undefined ? {} : {
      admissionThreadId: s.admissionThreadId, admissionRuleId: s.admissionRuleId ?? null,
    }),
    ...(s.decidedAt !== undefined ? { decidedAt: s.decidedAt } : {}),
  };
}

async function recordedSentForLocators(db: Db, mailboxId: string): Promise<string | null> {
  const [box] = await db.select({ sentFolder: mailboxes.sentFolder }).from(mailboxes)
    .where(eq(mailboxes.id, mailboxId)).limit(1);
  return box?.sentFolder ?? null;
}

async function knownLocatorPage(
  db: Db, mailboxId: string, recordedSent: string | null | SQL, filters: SQL[], limit: number, bounded: boolean, pgRange = false,
): Promise<KnownLocator[]> {
  // Long IDs can still be compared by the indexed dedup path. The scan need not
  // retain the full header just to exclude an already-known UID from body fetches.
  const messageIdHeader = bounded
    ? sql<string | null>`case when length(${messages.messageIdHeader}) <= 1024 then ${messages.messageIdHeader} end`
    : messages.messageIdHeader;
  const fields = {
    folder: messageInstances.folder,
    uid: messageInstances.uid,
    // Read the epoch as text before the SQLite driver can decode it as a number.
    uidvalidity: sql<string>`cast(${messageInstances.uidvalidity} as text)`,
    messageIdHeader,
  };
  // Keep the keyset walk's exact text for the desktop plan policy. Only a Postgres
  // range needs to force message lookups inside the small ordered instance scan.
  const page = pgRange
    ? db.select({
      ...fields,
      observedSeen: sql<boolean | null>`(select ${flagState.observedSeen} from ${flagState}
        where ${flagState.messageId} = ${messageInstances.messageId})`.mapWith(flagState.observedSeen),
      unread: sql<boolean>`${messages.unread}`.mapWith(messages.unread),
    }).from(messageInstances).innerJoin(pgOnly(sql`lateral (
      select message_id_header, native_locator, unread from ${messages}
      where ${messages.id} = ${messageInstances.messageId} limit 1
    ) as messages`), sql`true`)
    : db.select({ ...fields, observedSeen: flagState.observedSeen, unread: messages.unread }).from(messageInstances)
      .innerJoin(messages, eq(messages.id, messageInstances.messageId))
      .leftJoin(flagState, eq(flagState.messageId, messageInstances.messageId))
      .leftJoin(folderState, eq(folderState.messageId, messageInstances.messageId));
  const rows = await page
    .where(and(eq(messageInstances.mailboxId, mailboxId), sql`not (${inboxCopyOfSentRow(recordedSent, pgRange)})`, ...filters))
    .orderBy(asc(messageInstances.folder), asc(messageInstances.uidvalidity), asc(messageInstances.uid))
    .limit(limit);
  return rows.map((row) => ({
    folder: row.folder, uid: row.uid, uidValidity: row.uidvalidity,
    messageId: row.messageIdHeader ?? null, seen: row.observedSeen ?? !row.unread,
  }));
}

export class DrizzleRepo implements WorkerRepo, RoutingPort {
  /**
   * The dialect is resolved on first use, deliberately. Resolving in the constructor was tried
   * and found two real latent sites — but 149 test files build handles with a bare `drizzle(sql,
   * { schema })` and never brand them, so 156 cases failed at construction while every production
   * factory (`makeDb`, `makeOwnedDb`, `makePooledDb`) brands correctly. So the seam refuses an
   * unbranded handle at the first statement that actually needs a dialect instead. `carried` is
   * how a transaction inherits its parent's dialect: the transaction object has no brand of its
   * own, and the parent's value is known right.
   */
  private carriedDialect: Dialect | null;

  constructor(
    private readonly db: Db,
    carried?: Dialect,
    private readonly repairStep?: NonNullable<Parameters<typeof probeThreadAnchors>[3]>["step"],
  ) {
    this.carriedDialect = carried ?? null;
  }

  /**
   * The spelling of every construct the two stores disagree about, read from the handle because
   * this class is constructed once per request against whichever store the program has. Row locks
   * are the case that matters: on the device store they are the identity, since one serialized
   * connection leaves no second writer to exclude. Carried rather than looked up every time
   * because a transaction is a different object with no brand of its own — {@link transaction}
   * hands the child its parent's dialect, the only correct reading: a transaction cannot be on a
   * different store from the handle that opened it.
   */
  private get d(): Dialect {
    return (this.carriedDialect ??= dialect(this.db));
  }

  /** The handle and dialect a repository speaks, for a writer outside this class (`ingest-run.ts`). */
  static handleOf(repo: DrizzleRepo): { db: Db; d: Dialect } {
    return { db: repo.db, d: repo.d };
  }

  imapHistoryStore(accountId: string, mailboxId: string): ImapHistoryStore {
    const db = this.db as unknown as Tx;
    const key = mailboxPass("imap_history", accountId, mailboxId);
    const read = async (tx: Tx): Promise<ImapHistoryState | null> => {
      const { cursor } = await readPassProgress(tx, key);
      if (cursor === null) return null;
      const value = JSON.parse(cursor) as ImapHistoryState;
      const window = value.genericWindow;
      if (!Number.isSafeInteger(value.cooldownUntil) || value.cooldownUntil < 0
        || !Number.isFinite(value.rate) || value.rate < 0 || value.rate > 1
        || !Array.isArray(value.buckets) || value.buckets.length > 32
        || !value.buckets.every((pair) => Array.isArray(pair) && pair.length === 2
          && pair.every((number) => Number.isSafeInteger(number) && number >= 0))
        || (window !== undefined && (!window || !Number.isSafeInteger(window.startedAt) || window.startedAt < 0
          || !Number.isSafeInteger(window.used) || window.used < 0))) {
        throw new Error("Stored IMAP history admission is unreadable");
      }
      return value;
    };
    return {
      read: () => read(db),
      update: (change) => fencedAccountWrite(db, { accountId, mailboxId, mailboxLock: "update" }, async (tx) => {
        const previous = await read(tx);
        const cursor = JSON.stringify({ genericWindow: previous?.genericWindow, ...change(previous) });
        if (!await writePassProgress(tx, key, { cursor })) throw new MailboxErasedError(mailboxId);
      }),
    };
  }

  async findByDedupKey(mailboxId: string, dedupKey: string): Promise<StoredMessage | null> {
    const rows = await this.db.select().from(messages)
      .where(and(eq(messages.mailboxId, mailboxId), eq(messages.dedupKey, dedupKey))).limit(1);
    return rows[0] ? rowToStored(rows[0]) : null;
  }

  /** {@link RepoPort.findByDedupKeys}: one row per key at most, `(mailbox_id, dedup_key)` being unique. */
  async findByDedupKeys(mailboxId: string, dedupKeys: readonly string[]): Promise<Map<string, StoredMessage>> {
    const out = new Map<string, StoredMessage>();
    if (dedupKeys.length === 0) return out;
    const rows = await this.db.select().from(messages)
      .where(and(eq(messages.mailboxId, mailboxId), inArray(messages.dedupKey, [...new Set(dedupKeys)])));
    for (const r of rows) out.set(r.dedupKey, rowToStored(r));
    return out;
  }

  /**
   * The rows under one Message-ID — see `RepoPort.findByMessageIdHeader` for the contract, including
   * why only `resolveExisting`'s step 3 may call it. `accountId` is in the predicate so the
   * `(account_id, message_id_header)` index serves the read. `inSent` is an instance in this
   * mailbox's Sent set (`inSentFolderSql`, the own-writing scope's own spelling); those rows come
   * first, then `created_at, id`, so "oldest row wins" stays deterministic.
   */
  async findByMessageIdHeader(accountId: string, mailboxId: string, messageIdHeader: string): Promise<MessageIdCandidate[]> {
    // Spelled out: drizzle renders a column bare inside a single-table selection, and a bare `id`
    // in this subquery is ambiguous.
    const outerId = sql`${sql.identifier("messages")}.${sql.identifier("id")}`;
    const inSent = sql<unknown>`exists (
          select 1 from message_instances mi
            join mailboxes mb on mb.id = mi.mailbox_id
           where mi.message_id = ${outerId}
             and mi.mailbox_id = ${mailboxId}
             and ${inSentFolderSql(sql`mi.folder`, sql`mb.sent_folder`)}
        )`;
    const rows = await this.db.select({ m: messages, inSent }).from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        eq(messages.mailboxId, mailboxId),
        eq(messages.messageIdHeader, messageIdHeader),
      ))
      .orderBy(desc(inSent), asc(messages.createdAt), asc(messages.id))
      .limit(8);
    // The device store answers a SQL boolean as 1 or 0.
    return rows.map((r) => ({ row: rowToStored(r.m), date: r.m.date ?? null, inSent: Number(r.inSent) === 1 }));
  }

  async insertMessage(input: InsertMessageInput): Promise<InsertedMessage> {
    const inserted = await insertMessageRows(this.db, this.d, input.mailboxId, [input], { mustBeLive: input.mailboxMustBeLive });
    if (inserted[0]) {
      // Every message row gets its primary instance here, and only here:
      // `messages.native_locator` is a mirror of the primary `message_instances` row, so the two
      // are born together inside the caller's transaction. Doing it in `commitChange` instead
      // would let other callers create a message with no instance — invisible to
      // `listKnownLocators`, its body re-fetched every cycle for ever. Only on a genuine insert:
      // `onConflictDoNothing` returning nothing means the row already existed, and re-asserting
      // its primary instance would drag it back to an arrival locator that may no longer exist.
      await this.setPrimaryInstance(inserted[0].id, input.nativeLocator, "new");
      // Needs action's pending row, born with its letter: the signature for that pass's own key lookup.
      if (input.needsActionSignature !== undefined) {
        await keepNeedsActionSignature(this.db as unknown as Tx, {
          accountId: input.accountId, messageId: inserted[0].id,
          domain: needsActionSenderKey(input.fromAddress), signature: input.needsActionSignature,
        });
      }
      return { ...rowToStored(inserted[0]), created: true };
    }
    // AN EMPTY `RETURNING` IS THE ANSWER, and it is now reported instead of discarded — see
    // {@link InsertedMessage}. `ON CONFLICT DO NOTHING` returns no row exactly when somebody else
    // already owns this `(mailbox_id, dedup_key)`, so `created: false` tells `commitChange` that
    // the winner owns every child row too. Discarding it is what let a racing loser write a second
    // `attachments` row and a second `create` delta for one message.
    const existing = await this.findByDedupKey(input.mailboxId, input.dedupKey);
    if (!existing) throw new Error(`insertMessage: conflict but no existing row for ${input.dedupKey}`);
    return { ...existing, created: false };
  }

  // ── PHYSICAL IDENTITY: `message_instances` ────────────────────────────────────────────────
  //
  // One logical message, N physical locators. The table's three constraints carry the whole
  // model: `UNIQUE (mailbox_id, folder, uidvalidity, uid)` because one UID inside one epoch is one
  // place; `UNIQUE (message_id) WHERE is_primary` because exactly one of a message's instances is
  // the one `messages.native_locator` mirrors and the one we act on; `INDEX (message_id)` because
  // every read here is by message.

  /**
   * Point the message's primary instance at `locator`, creating it if none. A repoint takes up to three statements, and
   * the order is the correctness: the destination tuple is vacated first because a non-primary
   * instance of this same message can already sit there (exactly what an `external_copy`
   * recorded); without the vacate the UPDATE raises 23505 on `message_instances_locator_uq` and
   * takes the ingest transaction with it. The vacate is scoped to this message: a tuple claimed
   * by a different message is an anomaly, and deleting it would be a write an attacker could aim
   * — it is left alone, the UPDATE fails loudly, the cycle retries.
   */
  private async setPrimaryInstance(
    messageId: string, locator: NativeLocator, mode: "new" | "repoint",
  ): Promise<void> {
    const uid = parseUid(locator.ref);
    const uidValidity = BigInt(parseUidValidity(locator.ref));
    // A row just inserted in this transaction has no instances to vacate or move.
    if (mode === "repoint") {
      await this.db.delete(messageInstances).where(and(
        eq(messageInstances.messageId, messageId),
        eq(messageInstances.folder, locator.folder),
        eq(messageInstances.uidvalidity, uidValidity),
        eq(messageInstances.uid, uid),
        eq(messageInstances.isPrimary, false),
      ));
      const moved = await this.db.update(messageInstances).set({
        folder: locator.folder, uidvalidity: uidValidity, uid, lastSeenAt: new Date(),
      }).where(and(
        eq(messageInstances.messageId, messageId), eq(messageInstances.isPrimary, true),
      )).returning({ id: messageInstances.id });
      if (moved.length > 0) return;
    }
    const created = await this.db.insert(messageInstances).values({
      // The account and mailbox come from the MESSAGE, not from the caller: an instance is a
      // physical fact about a row that already exists, and a caller-supplied account id would be a
      // second place the account-isolation boundary could be got wrong.
      accountId: sql`(select account_id from ${messages} where id = ${messageId})`,
      mailboxId: sql`(select mailbox_id from ${messages} where id = ${messageId})`,
      messageId, folder: locator.folder, uidvalidity: uidValidity, uid, isPrimary: true,
    }).onConflictDoNothing().returning({ id: messageInstances.id });
    if (created.length > 0) return;
    // A SWALLOWED CONFLICT ANSWERS TWO QUESTIONS, and only a read tells them apart — the
    // `completeFolderState` rule, one table over. Either a racing twin of this very call created
    // the primary row (fine, and it must name this locator), or the tuple belongs to a DIFFERENT
    // message, which is the anomaly the vacate above deliberately leaves alone. Returning quietly
    // there left `messages.native_locator` — written by `updateLocator` in this same transaction —
    // advertising a place with no instance row: invisible to `listKnownLocators`, so the body was
    // re-fetched every cycle for ever. The UPDATE arm already fails loudly and lets the cycle
    // retry; this arm now does the same rather than reporting a repoint that did not happen.
    const [live] = await this.db.select({
      folder: messageInstances.folder, uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
    }).from(messageInstances).where(and(
      eq(messageInstances.messageId, messageId), eq(messageInstances.isPrimary, true),
    )).limit(1);
    const namesThisSpot = live !== undefined
      && live.folder === locator.folder
      && live.uid === uid
      && sameEpoch(epochOf(live.uidvalidity), epochOf(uidValidity));
    if (namesThisSpot) return;
    throw new Error(
      `setPrimaryInstance: this message's primary instance does not name ${locator.folder} at that `
      + "uid — the place belongs to another message, or its generation cannot be proved",
    );
  }

  /** See {@link RepoPort.recordInstance}. Never re-attributes a locator another message claims. */
  async recordInstance(messageId: string, locator: NativeLocator): Promise<void> {
    const uid = parseUid(locator.ref);
    const uidValidity = BigInt(parseUidValidity(locator.ref));
    await this.db.insert(messageInstances).values({
      accountId: sql`(select account_id from ${messages} where id = ${messageId})`,
      mailboxId: sql`(select mailbox_id from ${messages} where id = ${messageId})`,
      messageId, folder: locator.folder, uidvalidity: uidValidity, uid, isPrimary: false,
    }).onConflictDoUpdate({
      target: [
        messageInstances.mailboxId, messageInstances.folder,
        messageInstances.uidvalidity, messageInstances.uid,
      ],
      set: { lastSeenAt: new Date() },
      // `setWhere` is the anti-re-attribution guard. A conflict whose existing row belongs to a
      // DIFFERENT message is left completely alone: the alternative is repointing a physical
      // locator on the strength of a delivery, which is a write chosen by whoever sent the mail.
      setWhere: eq(messageInstances.messageId, messageId),
    });
  }

  // ── THE DURABLE PER-MESSAGE FAILURE LEDGER (mail 0041) ──────────────────────────────────────
  //
  // Four statements, and every one of them is mailbox-scoped in the WHERE clause rather than by the
  // caller having remembered to be: a `(folder, uid)` pair repeats across every mailbox on the
  // planet, so an unscoped read here would let one account's IMAP server decide what another
  // account's sync loop treats as already-known.

  /* THE INSERT IS THE WRITE-OFF: keyed on `first_failed_at`, which no re-failure and no retry claim
     moves (`last_failed_at` moved on both, so five old rows re-failing re-engaged a lifted hold).
     Bounded at `cap` rows, newest first. Only rows AFTER the newest stored message count, below
     the cap too: a raw count of older rows let one new write-off engage the hold. `exemptCodes`
     (the worker's HOLD_EXEMPT_CODES) never count, and the exclusion is in the WHERE so the `cap`
     newest rows are all of the counted class. Required and never empty: an empty list is today's
     defect restored in silence, so it throws. */
  async writeOffRun(
    mailboxId: string, version: string, cap: number, exemptCodes: readonly string[],
    newestStored?: { at: Date | null },
  ): Promise<{ count: number; heldSince: Date | null; newestStored?: { at: Date | null } }> {
    if (!Array.isArray(exemptCodes) || exemptCodes.length === 0) {
      throw new Error("writeOffRun needs the codes the hold never counts (HOLD_EXEMPT_CODES); an empty list would count every set-aside message toward the hold");
    }
    const failed = await this.db.select({ at: messageFailures.firstFailedAt }).from(messageFailures)
      .where(and(eq(messageFailures.mailboxId, mailboxId), isNull(messageFailures.resolvedAt),
        eq(messageFailures.attemptedVersion, version), notInArray(messageFailures.code, [...exemptCodes])))
      .orderBy(desc(messageFailures.firstFailedAt)).limit(Math.max(1, cap));
    if (failed.length === 0) return { count: 0, heldSince: null };
    let read: { at: Date | null } | undefined;
    if (newestStored === undefined) {
      const [stored] = await this.db.select({ at: messages.createdAt }).from(messages)
        .where(eq(messages.mailboxId, mailboxId)).orderBy(desc(messages.createdAt)).limit(1);
      read = { at: stored?.at ?? null };
    }
    const at = (read ?? newestStored)!.at;
    const after = at ? failed.filter((f) => f.at.getTime() > at.getTime()) : failed;
    return {
      count: after.length, heldSince: after.length >= cap ? after[cap - 1]!.at : null,
      ...(read !== undefined ? { newestStored: read } : {}),
    };
  }

  async listMessageFailures(mailboxId: string): Promise<MessageFailureRow[]> {
    const rows = await this.db.select({
      folder: messageFailures.folder,
      uid: messageFailures.uid,
      uidvalidity: messageFailures.uidvalidity,
      code: messageFailures.code,
      attempts: messageFailures.attempts,
    }).from(messageFailures)
      .where(and(eq(messageFailures.mailboxId, mailboxId), isNull(messageFailures.resolvedAt)));
    return rows.map((r) => ({
      folder: r.folder,
      uid: r.uid,
      uidValidity: r.uidvalidity != null ? String(r.uidvalidity) : "0",
      code: r.code,
      attempts: r.attempts,
    }));
  }

  /**
   * See {@link WorkerRepo.recordMessageFailure}. `attempts` starts at 1 and the conflict path
   * does not touch it: a repeated failure of the same UID inside one build is the same attempt
   * observed twice — `claimMessageFailures` is what counts a genuine retry, and letting this
   * statement increment would make an ordinary cycle look like exhausted patience. `resolved_at`
   * is cleared on conflict: a UID that failed again after being closed is owed again, and the
   * alternative is a resolved row silently shadowing a live failure.
   */
  async recordMessageFailure(mailboxId: string, input: MessageFailureInput): Promise<number> {
    // The mailbox tombstone — `insertMessage`'s note, same key and same order. The cycle's own
    // `fencedLiveGroup` has already taken this row in this transaction, so this adds no lock.
    await fenceErasedMailbox(this.db as unknown as Tx, this.d, mailboxId);
    const now = new Date();
    const [row] = await this.db.insert(messageFailures).values({
      accountId: input.accountId,
      mailboxId,
      folder: input.folder,
      uidvalidity: BigInt(/^[0-9]+$/.test(input.uidValidity) ? input.uidValidity : "0"),
      uid: input.uid,
      code: input.code,
      attempts: 1,
      attemptedVersion: input.version,
      firstFailedAt: now,
      lastFailedAt: now,
      nextAttemptAt: input.nextAttemptAt,
    }).onConflictDoUpdate({
      target: [
        messageFailures.mailboxId, messageFailures.folder,
        messageFailures.uidvalidity, messageFailures.uid,
      ],
      set: {
        code: input.code,
        lastFailedAt: now,
        attemptedVersion: input.version,
        nextAttemptAt: input.nextAttemptAt,
        resolvedAt: null,
      },
    }).returning({ attempts: messageFailures.attempts });
    return row?.attempts ?? 1;
  }

  async claimMessageFailures(
    mailboxId: string,
    opts: {
      version: string; now: Date; limit: number; nextAttemptAt: Date | null;
      holdScheduleForCodes?: readonly string[];
    },
  ): Promise<MessageFailureRow[]> {
    if (opts.limit <= 0) return [];
    /**
     * Due = not closed, and either the clock has come round or the code changed under it.
     * `lte(column, date)` and never a raw `sql` fragment holding a `Date`: postgres.js describes
     * a bare parameter as TEXT and `Bind` throws; the column on the left makes drizzle bind
     * `timestamptz`. `IS DISTINCT FROM` rather than `<>` because `attempted_version` is nullable
     * and `NULL <> 'x'` is NULL — a row nobody stamped would never be due.
     */
    const isDue = or(
      lte(messageFailures.nextAttemptAt, opts.now),
      sql`${messageFailures.attemptedVersion} is distinct from ${opts.version}`,
    );
    const due = this.db.select({ id: messageFailures.id }).from(messageFailures)
      .where(and(eq(messageFailures.mailboxId, mailboxId), isNull(messageFailures.resolvedAt), isDue))
      // NULLS FIRST: a deterministic failure carries no instant, and it is the one waiting for the
      // build that just arrived. Sorting it last would let a backlog of clock-scheduled rows starve
      // exactly the rows a deploy was supposed to rescue.
      .orderBy(sql`${messageFailures.nextAttemptAt} nulls first`)
      .limit(opts.limit);

    // One statement, with the due predicate repeated in the UPDATE's own WHERE — that repetition
    // makes the handover safe. Two workers can select the same id; the loser blocks on the
    // winner's row lock, and under READ COMMITTED the UPDATE's qual is re-evaluated against the
    // committed row, so the loser matches nothing. `attempts + 1` is written by the claim, not
    // the retry's outcome: a process that dies mid-fetch must still have spent an attempt, or a
    // poison message retries for ever and never escalates. The schedule is per code inside the
    // claim statement: deterministic rows keep NULL, everything else gets the caller's clock
    // instant as ISO text plus a cast.
    const holds = opts.holdScheduleForCodes ?? [];
    const nextAttemptAt = holds.length === 0
      ? opts.nextAttemptAt
      : sql`case when ${inArray(messageFailures.code, [...holds])} then null
             else ${opts.nextAttemptAt === null ? sql`null` : this.d.ts(opts.nextAttemptAt)} end`;
    const rows = await this.db.update(messageFailures)
      .set({
        attempts: sql`${messageFailures.attempts} + 1`,
        attemptedVersion: opts.version,
        nextAttemptAt,
      })
      .where(and(
        inArray(messageFailures.id, due),
        isNull(messageFailures.resolvedAt),
        isDue,
      ))
      .returning({
        folder: messageFailures.folder,
        uid: messageFailures.uid,
        uidvalidity: messageFailures.uidvalidity,
        code: messageFailures.code,
        attempts: messageFailures.attempts,
      });
    return rows.map((r) => ({
      folder: r.folder,
      uid: r.uid,
      uidValidity: r.uidvalidity != null ? String(r.uidvalidity) : "0",
      code: r.code,
      attempts: r.attempts,
    }));
  }

  async resolveMessageFailure(
    mailboxId: string, site: { folder: string; uidValidity: string; uid: number },
  ): Promise<void> {
    await this.db.update(messageFailures)
      .set({ resolvedAt: new Date(), nextAttemptAt: null })
      .where(and(
        eq(messageFailures.mailboxId, mailboxId),
        eq(messageFailures.folder, site.folder),
        eq(messageFailures.uidvalidity, BigInt(/^[0-9]+$/.test(site.uidValidity) ? site.uidValidity : "0")),
        eq(messageFailures.uid, site.uid),
      ));
  }

  /**
   * See {@link RepoPort.primaryInstanceVanished}. One statement, so it cannot answer half. The
   * subquery is parameterised, not correlated: written against an aliased `message_instances mi`,
   * the outer reference resolved to `mi`'s own `id` column, the predicate became `mi.message_id =
   * mi.id` — never true — so every message read as vanished and the adoption attack was back
   * through a column name. Binding `messageId` as a parameter leaves no unqualified name to
   * resolve wrongly. PGlite never saw this; a message-identity test against real Postgres did.
   */
  async primaryInstanceVanished(messageId: string): Promise<boolean> {
    const [row] = await this.db.select({
      // BOTH halves in SQL. `native_locator IS NOT NULL` is what stops a row that never had an
      // instance (a seeded backlog row, a fixture) from reading as a DISAPPEARANCE and thereby
      // manufacturing adoption evidence out of an incomplete record.
      vanished: sql<boolean>`(${messages.nativeLocator} is not null) and not exists (
        select 1 from ${messageInstances}
         where ${messageInstances.messageId} = ${messageId} and ${messageInstances.isPrimary}
      )`,
    }).from(messages).where(eq(messages.id, messageId)).limit(1);
    // The device store answers a SQL boolean as 1 or 0, never `true`: read either spelling.
    return Number(row?.vanished ?? 0) === 1;
  }

  /**
   * Forget the instance at `locator` — the only place a disappearance is written. Called from the
   * sync loop for each adapter delete, only when the folder's epoch matches the server's: a new
   * epoch renumbers, so an absence at the old epoch is silence, not a fact. A DELETE, because the
   * row's existence IS the claim the locator exists; removing it also leaves `listKnownLocators`.
   * If the vanished instance was primary, the oldest survivor (`first_seen_at`) is promoted — a
   * stable choice — restoring the invariant that `messages.native_locator` names an instance that
   * exists. No-op when the deleted row was not primary or nothing survives; returns the promoted
   * survivor's locator, else `null`.
   */
  async forgetInstanceAt(mailboxId: string, locator: NativeLocator): Promise<PromotedCopy | null> {
    const removed = await this.db.delete(messageInstances).where(and(
      eq(messageInstances.mailboxId, mailboxId),
      eq(messageInstances.folder, locator.folder),
      eq(messageInstances.uidvalidity, BigInt(parseUidValidity(locator.ref))),
      eq(messageInstances.uid, parseUid(locator.ref)),
    )).returning({ messageId: messageInstances.messageId, isPrimary: messageInstances.isPrimary });
    const orphaned = removed.find((r) => r.isPrimary);
    if (!orphaned) return null;
    const [survivor] = await this.db.select({
      id: messageInstances.id,
      folder: messageInstances.folder,
      uidvalidity: messageInstances.uidvalidity,
      uid: messageInstances.uid,
    }).from(messageInstances)
      .where(eq(messageInstances.messageId, orphaned.messageId))
      .orderBy(asc(messageInstances.firstSeenAt), asc(messageInstances.uid))
      .limit(1);
    if (!survivor) return null;
    const promoted: NativeLocator = {
      folder: survivor.folder,
      ref: `${String(survivor.uidvalidity)}:${survivor.uid}`,
    };
    await this.db.update(messageInstances)
      .set({ isPrimary: true }).where(eq(messageInstances.id, survivor.id));
    const [row] = await this.db.update(messages).set({ nativeLocator: promoted })
      .where(eq(messages.id, orphaned.messageId)).returning({ deletedAt: messages.deletedAt });
    return { ...promoted, messageId: orphaned.messageId, tombstoned: row?.deletedAt != null };
  }

  async placesOf(messageId: string): Promise<NativeLocator[]> {
    const rows = await this.db.select({
      folder: messageInstances.folder, uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
    }).from(messageInstances).where(eq(messageInstances.messageId, messageId));
    return rows.map((row) => ({ folder: row.folder, ref: `${String(row.uidvalidity)}:${row.uid}` }));
  }

  /** See the interface doc. One read for each folder, or for each five hundred of its places. */
  async anyDeletedAt(accountId: string, mailboxId: string, places: readonly NativeLocator[]): Promise<boolean> {
    const uids = new Map<string, { folder: string; epoch: string; uids: number[] }>();
    for (const { folder, ref } of places) {
      const epoch = parseUidValidity(ref);
      const key = `${epoch}:${folder}`;
      const group = uids.get(key) ?? { folder, epoch, uids: [] };
      group.uids.push(parseUid(ref));
      uids.set(key, group);
    }
    for (const group of uids.values()) {
      for (let at = 0; at < group.uids.length; at += 500) {
        const [row] = await this.db.select({ id: messages.id }).from(messageInstances)
          .innerJoin(messages, eq(messages.id, messageInstances.messageId))
          .where(and(
            eq(messageInstances.mailboxId, mailboxId),
            eq(messageInstances.folder, group.folder),
            eq(messageInstances.uidvalidity, BigInt(group.epoch)),
            inArray(messageInstances.uid, group.uids.slice(at, at + 500)),
            eq(messages.accountId, accountId),
            isNotNull(messages.deletedAt),
          )).limit(1);
        if (row !== undefined) return true;
      }
    }
    return false;
  }

  /** See {@link WorkerRepo.onlyInstanceAt}. One read of at most two rows. */
  async onlyInstanceAt(messageId: string, locator: NativeLocator): Promise<boolean> {
    const rows = await this.db.select({
      folder: messageInstances.folder, uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
    }).from(messageInstances).where(eq(messageInstances.messageId, messageId)).limit(2);
    const only = rows.length === 1 ? rows[0]! : null;
    return only !== null && only.folder === locator.folder && only.uid === parseUid(locator.ref)
      && sameEpoch(epochOf(only.uidvalidity), epochOfRef(locator.ref));
  }

  /** Mail 0065/0132 — the discovery columns. See the interface doc. */
  async getMailboxSpecialFolders(mailboxId: string): Promise<{
    junkFolder: string | null; trashFolder: string | null; sentFolder: string | null;
  }> {
    const [row] = await this.db.select({
      junkFolder: mailboxes.junkFolder, trashFolder: mailboxes.trashFolder, sentFolder: mailboxes.sentFolder,
    }).from(mailboxes).where(eq(mailboxes.id, mailboxId)).limit(1);
    return {
      junkFolder: row?.junkFolder ?? null, trashFolder: row?.trashFolder ?? null, sentFolder: row?.sentFolder ?? null,
    };
  }

  /** {@link RepoPort.mailboxOutgoing}: the credential rows' non-secret halves only, never `secret_enc`. */
  async mailboxOutgoing(mailboxId: string): Promise<{ smtpHost: string | null; address: string | null }> {
    const [mb] = await this.db.select({ address: mailboxes.address }).from(mailboxes).where(eq(mailboxes.id, mailboxId)).limit(1);
    const rows = await this.db.select({ transport: mailboxCredentials.transport, meta: mailboxCredentials.meta })
      .from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, mailboxId));
    const metaOf = (transport: string) => rows.find((r) => r.transport === transport)?.meta;
    return { smtpHost: outgoingHostOf(metaOf("imap"), metaOf("smtp")), address: mb?.address ?? null };
  }

  /** Mail 0065/0132 — persist the connect-time discovery, all three columns every time (re-written on attach). */
  async setMailboxSpecialFolders(mailboxId: string, f: SpecialFolderColumns): Promise<void> {
    await this.db.update(mailboxes)
      .set({ junkFolder: f.junkFolder, trashFolder: f.trashFolder, sentFolder: f.sentFolder })
      .where(eq(mailboxes.id, mailboxId));
  }

  /** See the interface doc: fills an EMPTY `sent_folder` only, scoped to the account. */
  async fillMailboxSentFolder(accountId: string, mailboxId: string, path: string): Promise<void> {
    if (path === "" || path.toUpperCase() === "INBOX") return;
    await this.db.update(mailboxes)
      .set({ sentFolder: path })
      .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, accountId), isNull(mailboxes.sentFolder)));
  }

  /** See the interface doc: fills an EMPTY `trash_folder` only, scoped to the account. */
  async fillMailboxTrashFolder(accountId: string, mailboxId: string, path: string): Promise<void> {
    if (path === "" || path.toUpperCase() === "INBOX") return;
    await this.db.update(mailboxes)
      .set({ trashFolder: path })
      .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, accountId), isNull(mailboxes.trashFolder)));
  }

  /**
   * Mail 0065 — empty one stored body under a closed marker, the storage cap's exact husk shape
   * (`storage.ts#evictOldestBodies`): SELECT the octets first — `RETURNING` reports the NEW row,
   * which is the zero we are about to write — then update, then release the counter under the
   * same rules every other movement uses. `withheld_reason IS NULL` in both statements keeps a
   * row's FIRST reason and makes the pair idempotent: a husk is never re-husked, its bytes are
   * never released twice. `'expunged'` also takes the preview, the search document and most header
   * lines of the tombstoned letter, whatever withheld its text first ({@link scrubGone}).
   */
  async huskBody(accountId: string, messageId: string, reason: "junk_filed" | "expunged"): Promise<boolean> {
    // THE ACCOUNT COUNTER ROW IS LOCKED FIRST — `evictOldestBodies`' exact idiom, and for the
    // same two reasons: it serializes every concurrent husk/evict of this account (two callers
    // that both selected the same unwithheld row would otherwise both release its bytes — the
    // loser's UPDATE hits zero rows but its release still ran), and it keeps the lock ORDER
    // consistent with ingest and the repair passes (counter row, then anything else) so no
    // ordering inversion can deadlock against the eviction path.
    await this.db.insert(accountStorage).values({ accountId, bytes: 0 }).onConflictDoNothing();
    await this.d.forUpdate(
      this.db.select({ bytes: accountStorage.bytes }).from(accountStorage)
        .where(eq(accountStorage.accountId, accountId)),
    );
    const [victim] = await this.db.select({
      id: messageBodies.id,
      freed: sql<string>`octet_length(${messageBodies.text}) + coalesce(octet_length(${messageBodies.html}), 0)`,
    }).from(messageBodies).where(and(
      eq(messageBodies.messageId, messageId),
      isNull(messageBodies.withheldReason),
    )).limit(1);
    if (victim) {
      await this.db.update(messageBodies)
        .set({ text: "", html: null, withheldReason: reason })
        .where(and(eq(messageBodies.id, victim.id), isNull(messageBodies.withheldReason)));
      const freed = Number(victim.freed);
      if (freed > 0) await releaseBodyBytes(this.db, this.d, accountId, freed);
    }
    if (reason === "expunged") await this.scrubGone(accountId, messageId);
    return victim !== undefined;
  }

  /**
   * What a letter gone from the server leaves besides its text: the preview, the search document,
   * what was drawn from its words, the classifier's summary and a tracker's address (how it was
   * filed and the tracker's host stay), and its header lines but the seven readers of deleted mail
   * act on (`reduceGoneHeaders`). Only on a tombstoned row of the account: every read already skips
   * one, so nothing a person sees changes, and no change row is owed. The identity columns serve
   * re-adoption and the return. Public for the gone-letter tidy, which runs it on letters emptied
   * before it existed.
   */
  async scrubGone(accountId: string, messageId: string): Promise<void> {
    const gone = and(eq(messages.id, messageId), eq(messages.accountId, accountId), isNotNull(messages.deletedAt));
    const isGone = exists(this.db.select({ id: messages.id }).from(messages).where(gone));
    await this.db.update(messages).set({ snippet: "" }).where(gone);
    await this.db.delete(messageSearch).where(and(
      eq(messageSearch.messageId, messageId), eq(messageSearch.accountId, accountId), isGone,
    ));
    await this.db.update(routingDecisions).set({ rationale: null }).where(and(
      eq(routingDecisions.messageId, messageId), eq(routingDecisions.accountId, accountId),
      isNotNull(routingDecisions.rationale), isGone,
    ));
    await this.db.update(trackerEvents).set({ url: null }).where(and(
      eq(trackerEvents.messageId, messageId), eq(trackerEvents.accountId, accountId), isNotNull(trackerEvents.url), isGone,
    ));
    await reduceGoneHeaders(this.db as unknown as Tx, accountId, messageId);
  }

  /** See {@link RepoPort.refillGone}: only what {@link scrubGone} emptied is written. */
  async refillGone(
    messageId: string,
    arrival: { snippet: string; searchBody: { bodyText: string; source: SearchSource }; headers: Record<string, string[]> },
    accountId: string,
  ): Promise<void> {
    const [stored] = await this.db.select({ headers: messageBodies.headers }).from(messageBodies)
      .where(eq(messageBodies.messageId, messageId)).limit(1);
    if (stored !== undefined && !sameHeaderBlock(stored.headers, arrival.headers)) {
      await restoreLetterHeaders(this.db as unknown as Tx, accountId, messageId, arrival.headers);
    }
    await this.db.update(messages).set({ snippet: arrival.snippet })
      .where(and(eq(messages.id, messageId), eq(messages.accountId, accountId), eq(messages.snippet, "")));
    const [doc] = await this.db.select({ id: messageSearch.messageId }).from(messageSearch)
      .where(and(eq(messageSearch.messageId, messageId), eq(messageSearch.accountId, accountId))).limit(1);
    if (doc) return;
    const input = await storedSearchInputWith(this.db as unknown as Tx, accountId, messageId, arrival.searchBody);
    if (input !== null) await upsertMessageSearch(this.db as unknown as Tx, messageId, input);
  }

  /** The pile placements no hand commanded: an AI auto-apply's, and the impersonation pass's. */
  async listAiAutoAppliedQuarantine(accountId: string, messageIds: readonly string[]): Promise<string[]> {
    if (messageIds.length === 0) return [];
    const filed = await this.impersonationFiledToPile(accountId, messageIds);
    const ai = await this.aiAutoAppliedToPile(accountId, messageIds);
    return [...new Set([...filed, ...ai])];
  }

  /**
   * THE ORGANIZER'S IMPERSONATION FILINGS STAY ON THE PILE: a held claim the pass filed with no hand
   * on it is no user-commanded verdict, so it never reaches the provider's Junk, where the body would
   * be husked and the provider may delete the letter. Its newest automatic filing must say so
   * (`why: "impersonation"`, to the pile), it must not have been put back, and no move to the pile
   * may postdate it (a person's own Spam files to Junk as commanded). Only claim letters are asked
   * of the audit trail, so an ordinary Spam move costs one keyed read here.
   */
  private async impersonationFiledToPile(accountId: string, messageIds: readonly string[]): Promise<string[]> {
    const claims = await this.db.select({ id: messages.id }).from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .where(and(
        eq(messages.accountId, accountId), inArray(messages.id, [...messageIds]),
        eq(messages.senderCheck, "impersonation"), isNull(folderState.autoFilingUndoneAt),
      ));
    if (claims.length === 0) return [];
    const ids = claims.map((c) => c.id);
    const named = sql<string>`${auditLog.payload}->>'messageId'`;
    const filings = await this.db.select({
      messageId: named, why: sql<string | null>`${auditLog.payload}->>'why'`,
      to: sql<string | null>`${auditLog.payload}->>'to'`, at: auditLog.createdAt, id: auditLog.id,
    }).from(auditLog).where(and(
      eq(auditLog.accountId, accountId), eq(auditLog.action, auditAction("screener_auto_apply_move")),
      inArray(named, ids),
    ));
    const newest = new Map<string, (typeof filings)[number]>();
    for (const f of filings) {
      const prior = newest.get(f.messageId);
      const at = new Date(f.at as unknown as Date).getTime();
      const priorAt = prior === undefined ? -Infinity : new Date(prior.at as unknown as Date).getTime();
      if (prior === undefined || at > priorAt || (at === priorAt && f.id > prior.id)) newest.set(f.messageId, f);
    }
    const kept = [...newest.values()].filter((f) => f.why === "impersonation" && f.to === "ohmail/Quarantine");
    if (kept.length === 0) return [];
    const later = await this.db.select({ id: changeLog.entityId, at: changeLog.createdAt }).from(changeLog).where(and(
      eq(changeLog.accountId, accountId), eq(changeLog.entityType, "message"), eq(changeLog.op, "move"),
      inArray(changeLog.entityId, kept.map((f) => f.messageId)),
      sql`${changeLog.meta} ->> 'to' = 'ohmail/Quarantine'`,
    ));
    const movedSince = new Set(later.filter((l) => {
      const f = newest.get(l.id);
      return f !== undefined && new Date(l.at as unknown as Date).getTime() > new Date(f.at as unknown as Date).getTime();
    }).map((l) => l.id));
    return kept.map((f) => f.messageId).filter((id) => !movedSince.has(id));
  }

  /**
   * Mail 0065: the AI-auto-applied Quarantine placements to exclude. Account-scoped because the
   * only index is `(account_id, message_id)` — a bare `message_id IN (…)` cannot seek its leading
   * key and would scan every account's routing history. Superseded by any later user move: a
   * `change_log` `move` row whose `meta.to` is the pile and whose timestamp postdates the
   * decision means the user authored the placement — every user path to the pile records one, the
   * auto-apply arm records only the message `create` — and the verdict then files to native Junk
   * as the user commanded.
   */
  private async aiAutoAppliedToPile(accountId: string, messageIds: readonly string[]): Promise<string[]> {
    const rows = await this.db.select({ messageId: routingDecisions.messageId })
      .from(routingDecisions)
      .where(and(
        eq(routingDecisions.accountId, accountId),
        inArray(routingDecisions.messageId, [...messageIds]),
        eq(routingDecisions.inputProvenance, "ai"),
        eq(routingDecisions.status, "auto_applied"),
        eq(routingDecisions.destination, "ohmail/Quarantine"),
        sql`not exists (
          select 1 from ${changeLog} cl
           where cl."account_id" = ${accountId}
             and cl."entity_type" = 'message'
             and cl."entity_id" = ${routingDecisions.messageId}
             and cl."op" = 'move'
             and cl."meta" ->> 'to' = 'ohmail/Quarantine'
             and cl."created_at" > ${routingDecisions.createdAt}
        )`,
      ));
    return [...new Set(rows.map((r) => r.messageId))];
  }

  /** Mail 0065 — refill a junk_filed/expunged husk from an arrival's bytes. See RepoPort's doc. */
  async restoreWithheldBody(
    messageId: string, body: MessageBodyInput, storage: BodyStorageContext,
  ): Promise<boolean> {
    const [row] = await this.db.select({ id: messageBodies.id, reason: messageBodies.withheldReason })
      .from(messageBodies).where(eq(messageBodies.messageId, messageId)).limit(1);
    if (!row || (row.reason !== "junk_filed" && row.reason !== "expunged")) return false;
    const bytes = bodyBytesOf(body);
    // The reserve takes the storage counter before the caller allocates change sequence numbers.
    const reserved = storage.preserveStoredBodies
      ? await reserveBodyBytes(this.db, this.d, storage.accountId, bytes, storage.capBytes, true)
      : await reserveBodyBytesEvicting(this.db, this.d, storage.accountId, bytes, storage.capBytes);
    if (!reserved) return false;
    const updated = await this.db.update(messageBodies)
      .set({ text: body.text, html: body.html, withheldReason: null })
      .where(and(
        eq(messageBodies.id, row.id),
        inArray(messageBodies.withheldReason, ["junk_filed", "expunged"]),
      ))
      .returning({ id: messageBodies.id });
    if (updated.length === 0) {
      // A concurrent writer beat this restore: give the reserve back on the lock it holds.
      await releaseBodyBytes(this.db, this.d, storage.accountId, bytes);
      return false;
    }
    await setBlockMark(this.db as unknown as Tx, storage.accountId, messageId, DAMAGED, arrivedDamaged(body.headers));
    // The refilled body's words, in the same transaction (mail 0125).
    await reindexMessageSearch(this.db as unknown as Tx, storage.accountId, messageId);
    return true;
  }

  /** See the interface doc — the instance witness is the predicate, mail 0071's index the read. */
  async listJunkFiledHusks(
    accountId: string, mailboxId: string,
    opts: { limit: number; afterId?: string; messageIds?: readonly string[] },
  ): Promise<JunkFiledHuskRow[]> {
    if (opts.messageIds !== undefined && opts.messageIds.length === 0) return [];
    const rows = await this.db.select({
      messageId: messages.id,
      dedupKey: messages.dedupKey,
      messageIdHeader: messages.messageIdHeader,
      folder: messageInstances.folder,
      uidValidity: messageInstances.uidvalidity,
      uid: messageInstances.uid,
    }).from(messageBodies)
      .innerJoin(messages, eq(messages.id, messageBodies.messageId))
      .innerJoin(messageInstances, and(
        eq(messageInstances.messageId, messages.id),
        eq(messageInstances.isPrimary, true),
      ))
      .where(and(
        eq(messageBodies.withheldReason, "junk_filed"),
        eq(messages.accountId, accountId),
        eq(messages.mailboxId, mailboxId),
        isNull(messages.deletedAt),
        ...(opts.afterId !== undefined ? [sql`${messages.id} > ${this.d.castUuid(opts.afterId)}`] : []),
        ...(opts.messageIds !== undefined ? [inArray(messages.id, [...opts.messageIds])] : []),
      ))
      .orderBy(asc(messages.id))
      .limit(opts.limit);
    return rows.map((r) => ({
      messageId: r.messageId,
      dedupKey: r.dedupKey,
      messageIdHeader: r.messageIdHeader,
      folder: r.folder,
      uidValidity: String(r.uidValidity),
      uid: r.uid,
    }));
  }

  /**
   * See {@link WorkerRepo.listBlankMessages}. The reads live in `blank-rows.ts`, which the phone's
   * build substitutes with a twin that refuses: the phone runs no blank repair and carries none.
   */
  async listBlankMessages(mailboxId: string, placeLimit = 100): Promise<BlankMessageRow[]> {
    return listBlankMessageRows(this.db, mailboxId, placeLimit);
  }

  /** The shared verify/rewrite, on this repo's connection — the worker's fence tx when fenced. */
  async unhuskJunkFiledBody(
    accountId: string, husk: JunkHuskIdentity, fresh: NormalizedMessage, capBytes: number | null,
  ): Promise<JunkUnhuskOutcome> {
    return unhuskJunkFiledBodyTx(this.db, { accountId, husk, fresh, capBytes });
  }

  /** See the interface doc: `@trafficflow/db#invitationBackfillPage` on this repo's connection. */
  async invitationBackfillPage(
    accountId: string, mailboxId: string, opts: { after?: string | null; limit: number },
  ): Promise<InvitationBackfillPage> {
    return invitationBackfillPage(this.db as unknown as Tx, accountId, mailboxId, opts);
  }

  /**
   * See the interface doc: `@trafficflow/db#settleInvitationBackfill` on this repo's connection, a
   * row in a SAVEPOINT under {@link writeInvitation}'s rule: a refusal of the row's value settles the
   * place without it (the cursor alone, its word returned), any other fault is thrown on.
   */
  async invitationBackfillSettle(a: {
    accountId: string; mailboxId: string; cursor: string | null; finished?: boolean; at: Date; invitation?: InvitationWrite;
  }): Promise<InvitationBackfillSettled> {
    if (a.invitation === undefined) return { changed: await settleInvitationBackfill(this.db as unknown as Tx, a) };
    try {
      return { changed: await this.db.transaction((sp) => settleInvitationBackfill(sp as unknown as Tx, a)) };
    } catch (err) {
      const refused = valueFaultOf(err);
      if (refused === null) throw err;
      const { invitation: _refusedRow, ...place } = a;
      return { changed: await settleInvitationBackfill(this.db as unknown as Tx, place), refused };
    }
  }

  /** See the interface doc. Each page seeks the walk's key from where the last one stopped. */
  async listStorageCapHusks(
    accountId: string, mailboxId: string, opts: { limit: number; before?: StorageCapHuskKey },
  ): Promise<StorageCapHuskRow[]> {
    const at = sql`coalesce(${messages.date}, ${messages.createdAt})`;
    const rows = await this.db.select({
      messageId: messages.id,
      dedupKey: messages.dedupKey,
      messageIdHeader: messages.messageIdHeader,
      folder: messageInstances.folder,
      uidValidity: messageInstances.uidvalidity,
      uid: messageInstances.uid,
      at: sql<Date>`${at}`.mapWith(messages.createdAt),
    }).from(messageBodies)
      .innerJoin(messages, eq(messages.id, messageBodies.messageId))
      .innerJoin(messageInstances, and(
        eq(messageInstances.messageId, messages.id),
        eq(messageInstances.isPrimary, true),
      ))
      .where(and(
        eq(messageBodies.withheldReason, "storage_cap"),
        eq(messages.accountId, accountId),
        eq(messages.mailboxId, mailboxId),
        isNull(messages.deletedAt),
        isNull(messages.serverMissingAt),
        ...(opts.before !== undefined
          ? [sql`(${at}, ${messages.id}) < (${this.d.ts(opts.before.at)}, ${this.d.castUuid(opts.before.id)})`]
          : []),
      ))
      .orderBy(desc(at), desc(messages.id))
      .limit(opts.limit);
    return rows.map((r) => ({
      messageId: r.messageId,
      dedupKey: r.dedupKey,
      messageIdHeader: r.messageIdHeader,
      folder: r.folder,
      uidValidity: String(r.uidValidity),
      uid: r.uid,
      at: r.at,
    }));
  }

  /** The storage refill's verify/rewrite, on this repo's connection — the worker's fence tx when fenced. */
  async refillStorageCapBody(
    accountId: string, mailboxId: string, husk: JunkHuskIdentity, fresh: NormalizedMessage, capBytes: number,
  ): Promise<StorageCapRefill> {
    return refillStorageCapBodyTx(this.db, { accountId, mailboxId, husk, fresh, capBytes });
  }

  /** See the interface doc. */
  async storageRefillCounter(accountId: string): Promise<StorageRefillCounter | null> {
    const [row] = await this.db.select({
      bytes: accountStorage.bytes, husked: accountStorage.huskedForSpace,
      lastHuskedAt: accountStorage.lastHuskedAt, recountedAt: accountStorage.recountedAt,
    }).from(accountStorage).where(eq(accountStorage.accountId, accountId)).limit(1);
    if (!row) return null;
    return {
      bytes: Number(row.bytes), huskedForSpace: Number(row.husked),
      lastHuskedAt: row.lastHuskedAt ?? null, recountedAt: row.recountedAt ?? null,
    };
  }

  /**
   * See the interface doc: the account erased (or its row gone), a mailbox stamped for erasure and
   * not finished, or a mailbox neither removed nor erased whose first import has not finished,
   * one in error included.
   */
  async storageRefillHold(accountId: string): Promise<StorageRefillHold | null> {
    const [account] = await this.db.select({ erasedAt: accounts.erasedAt }).from(accounts)
      .where(eq(accounts.id, accountId)).limit(1);
    if (!account || account.erasedAt !== null) return "account_erased";
    const rows = await this.db.select({ erasedAt: mailboxes.erasedAt, doneAt: mailboxes.erasureDoneAt })
      .from(mailboxes)
      .where(and(eq(mailboxes.accountId, accountId), or(
        and(isNotNull(mailboxes.erasedAt), isNull(mailboxes.erasureDoneAt)),
        and(isNull(mailboxes.erasedAt), sql`${mailboxes.status} <> 'disabled'`, isNull(mailboxes.initialImportCompletedAt)),
      )));
    if (rows.some((r) => r.erasedAt !== null)) return "erasing";
    return rows.length > 0 ? "importing" : null;
  }

  /** See the interface doc. */
  async recountAccountStorage(accountId: string, now: Date): Promise<AccountRecount> {
    return recomputeAccountStorage(this.db, this.d, accountId, now);
  }

  /**
   * Mail 0065 — the reaper `forgetInstanceAt`'s doc promised. See the interface doc for the
   * predicate and each exclusion; the husk runs BEFORE the `change_log` row on the lock-order
   * rule (`insertMessageBody` step 1 — counter row, then seq row, in that order everywhere).
   * It runs once a cycle, so its cost follows the instance-less rows, not the mailbox: see
   * {@link instancelessCandidates} and {@link REAPER_CHECK_CHUNK}.
   */
  async tombstoneInstanceless(
    accountId: string, mailboxId: string, limit: number, confirmed?: readonly string[],
  ): Promise<number> {
    const { victims, threadsOf } = await placelessLetters(this.db, accountId, mailboxId, limit, confirmed);
    await this.tombstoneGone(accountId, victims, threadsOf);
    return victims.length;
  }

  async hasPlacelessLetters(accountId: string, mailboxId: string): Promise<boolean> {
    return (await placelessLetters(this.db, accountId, mailboxId, 1)).victims.length > 0;
  }

  async goneWithoutPress(messageId: string): Promise<boolean> {
    const [row] = await this.db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.id, messageId), GONE_WITHOUT_PRESS)).limit(1);
    return row !== undefined;
  }

  async listWronglyGone(accountId: string, mailboxId: string, limit: number): Promise<NativeLocator[]> {
    const rows = await this.db.select({
      folder: messageInstances.folder, uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
    }).from(messageInstances)
      .innerJoin(messages, eq(messages.id, messageInstances.messageId))
      .where(and(
        eq(messageInstances.mailboxId, mailboxId),
        eq(messageInstances.isPrimary, false),
        eq(messages.accountId, accountId),
        isNull(messages.serverMissingAt),
        GONE_WITHOUT_PRESS,
        sql`not exists (select 1 from ${messageInstances} own_place
              where own_place.message_id = ${messages.id} and own_place.is_primary)`,
      ))
      .orderBy(asc(messageInstances.id))
      .limit(limit);
    return rows.map((r) => ({ folder: r.folder, ref: `${String(r.uidvalidity)}:${r.uid}` }));
  }

  async listInstanceless(accountId: string, mailboxId: string, limit: number, after?: string) {
    const ids = await instancelessCandidates(this.db, accountId, mailboxId, {
      limit, ...(after === undefined ? {} : { after }),
    });
    const identities = await this.letterIdentities(accountId, ids);
    return ids.map((id) => ({ id, messageIdHeader: identities.get(id)?.messageIdHeader ?? null }));
  }

  /** The reaper's write: `deleted_at`, the `'expunged'` husk, the change-log delete, the threads. */
  private async tombstoneGone(accountId: string, victims: readonly string[], threadsOf: ReadonlySet<string>): Promise<void> {
    for (const id of victims) {
      await this.db.update(messages).set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(eq(messages.id, id));
      await this.huskBody(accountId, id, "expunged");
      await this.recordChange({ accountId, entityType: "message", entityId: id, op: "delete", meta: null });
    }
    // A conversation that keeps a live letter is served again, so a client already holding it
    // counts the letters left rather than the list it had. One emptied of letters is not: every
    // letter it names already reached the client as deleted.
    for (const threadId of threadsOf) {
      const [live] = await this.db.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.threadId, threadId), eq(messages.accountId, accountId), isNull(messages.deletedAt)))
        .limit(1);
      if (live) await this.recordChange({ accountId, entityType: "thread", entityId: threadId, op: "update", meta: null });
    }
  }

  /** See {@link WorkerRepo.listJunkParked}. */
  async listJunkParked(
    accountId: string, mailboxId: string, opts: { folder: string; afterId?: string; limit: number },
  ): Promise<JunkParkedRow[]> {
    const rows = await this.db.select({ id: messages.id, locator: messages.nativeLocator }).from(messages)
      .where(and(
        junkParkedRows(accountId, mailboxId, opts.folder),
        ...(opts.afterId !== undefined ? [sql`${messages.id} > ${this.d.castUuid(opts.afterId)}`] : []),
      ))
      .orderBy(asc(messages.id))
      .limit(opts.limit);
    return rows.map((r) => ({ messageId: r.id, locator: r.locator as NativeLocator }));
  }

  /** See {@link WorkerRepo.tombstoneJunkParkedGone}. */
  async tombstoneJunkParkedGone(accountId: string, mailboxId: string, gone: readonly JunkParkedRow[]): Promise<number> {
    const victims: string[] = [];
    const threadsOf = new Set<string>();
    const byFolder = new Map<string, JunkParkedRow[]>();
    for (const g of gone) byFolder.set(g.locator.folder, [...(byFolder.get(g.locator.folder) ?? []), g]);
    for (const [folder, asked] of byFolder) {
      const want = new Map(asked.map((g) => [g.messageId, g.locator.ref]));
      const rows = await this.db.select({ id: messages.id, locator: messages.nativeLocator, threadId: messages.threadId })
        .from(messages)
        .where(and(junkParkedRows(accountId, mailboxId, folder), inArray(messages.id, [...want.keys()])));
      for (const r of rows) {
        const loc = r.locator as NativeLocator | null;
        if (loc === null || loc.folder !== folder || loc.ref !== want.get(r.id)) continue;
        victims.push(r.id);
        if (r.threadId !== null) threadsOf.add(r.threadId);
      }
    }
    await this.tombstoneGone(accountId, victims, threadsOf);
    return victims.length;
  }

  /** See {@link WorkerRepo.listTrashParked}. */
  async listTrashParked(
    accountId: string, mailboxId: string, opts: { folder: string; afterId?: string; limit: number },
  ): Promise<TrashParkedRow[]> {
    const rows = await this.db.select({ id: messages.id, locator: messages.nativeLocator, header: messages.messageIdHeader })
      .from(messages)
      .where(and(
        trashParkedRows(accountId, mailboxId, opts.folder),
        ...(opts.afterId !== undefined ? [sql`${messages.id} > ${this.d.castUuid(opts.afterId)}`] : []),
      ))
      .orderBy(asc(messages.id))
      .limit(opts.limit);
    return rows.map((r) => ({ messageId: r.id, locator: r.locator as NativeLocator, messageIdHeader: r.header }));
  }

  /** See {@link WorkerRepo.dropGoneFromTrash}. The delete decides; only a row it took is emptied. */
  async dropGoneFromTrash(accountId: string, mailboxId: string, trash: string, rows: readonly TrashGoneRow[]): Promise<string[]> {
    const dropped: string[] = [];
    for (const r of rows) {
      const [hit] = await this.db.delete(folderState).where(and(
        eq(folderState.messageId, r.messageId),
        eq(folderState.desiredFolder, r.expectDesired),
        eq(folderState.observedFolder, trash),
        exists(this.db.select({ id: messages.id }).from(messages).where(and(
          eq(messages.id, r.messageId),
          eq(messages.accountId, accountId),
          eq(messages.mailboxId, mailboxId),
          isNotNull(messages.deletedAt),
          sql`${messages.nativeLocator}->>'folder' = ${r.locator.folder}`,
          sql`${messages.nativeLocator}->>'ref' = ${r.locator.ref}`,
          sql`not exists (select 1 from ${messageInstances} where ${messageInstances.messageId} = ${messages.id})`,
        ))),
      )).returning({ messageId: folderState.messageId });
      if (hit) dropped.push(hit.messageId);
    }
    for (const id of dropped) await this.huskBody(accountId, id, "expunged");
    return dropped;
  }

  /** See {@link WorkerRepo.letterIdentities}. */
  async letterIdentities(accountId: string, ids: readonly string[]): Promise<Map<string, Omit<LetterAsk, "key">>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.select({
      id: messages.id, dedupKey: messages.dedupKey, messageIdHeader: messages.messageIdHeader,
      bodyHash: messages.bodyHash, subject: messages.subject, fromAddress: messages.fromAddress,
    }).from(messages).where(and(eq(messages.accountId, accountId), inArray(messages.id, [...ids])));
    return new Map(rows.map((r) => [r.id, {
      messageIdHeader: r.messageIdHeader ?? null, dedupKey: r.dedupKey,
      legacy: { messageIdHeader: r.messageIdHeader ?? null, bodyHash: r.bodyHash, subject: r.subject, fromAddress: r.fromAddress },
    }]));
  }

  /** Mail 0065 — a re-appearance un-deletes: the adopt path's half of "a LATER create resurrects". */
  async clearDeletedOnAdopt(messageId: string): Promise<boolean> {
    const rows = await this.db.update(messages).set({ deletedAt: null, updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), sql`${messages.deletedAt} is not null`))
      .returning({ id: messages.id });
    return rows.length > 0;
  }

  /**
   * Rewrite a verified legacy `dedup_key` to `fp1:` — see {@link RepoPort.upgradeDedupKey}.
   *
   * The `NOT EXISTS` is not decoration. `UNIQUE (mailbox_id, dedup_key)` is still the constraint
   * (the ruling forbids moving it), so if a concurrent ingest has already written the `fp1:` row
   * for this mailbox a bare UPDATE raises 23505 — and 23505 inside the ingest transaction aborts
   * the whole commit, losing the message for that cycle rather than merely skipping an upgrade.
   */
  async upgradeDedupKey(messageId: string, from: string, to: string): Promise<boolean> {
    const rows = await this.db.update(messages).set({ dedupKey: to, updatedAt: new Date() })
      .where(and(
        eq(messages.id, messageId),
        eq(messages.dedupKey, from),
        sql`not exists (
          select 1 from ${messages} other
           where other.mailbox_id = ${messages.mailboxId} and other.dedup_key = ${to}
        )`,
      ))
      .returning({ id: messages.id });
    return rows.length > 0;
  }

  /**
   * Persist the body — or, at the storage cap, its honest husk — and keep the account's byte
   * counter true, in the ambient transaction. Order: (1) `reserveBodyBytes` first, before any
   * `recordChange`, so ingest and the repair passes take the counter row and the seq row in the
   * same order (`capBytes: null` still counts — accounting is not billing); (2) one
   * values-builder for both outcomes — a declined body keeps its real headers with
   * `text=''`/`html=null` and the marker; (3) the compensation: a reserve whose insert hit the
   * 1:1 conflict gives the bytes back, clamped, on the lock the reserve holds — counter moves
   * only with content stored, whoever calls.
   */
  async insertMessageBody(
    messageId: string, body: MessageBodyInput, storage: BodyStorageContext, search?: MessageSearchInput,
  ): Promise<BodyStorageOutcome> {
    const bytes = bodyBytesOf(body);
    // A husk the pipeline decided (`too_large`) reserves nothing and evicts nothing: no content.
    const husk = body.withheld;
    // A DUPLICATE must not evict. The 1:1 conflict below is how this method learns the body
    // already exists — but by then the evicting reserve would have husked up to 64 old bodies
    // to make room for content that is never stored (review finding). One primary-key read
    // settles it first: an existing row takes the ORIGINAL shape — plain reserve, conflict,
    // compensation — and the rolling window runs only for a body that will actually land.
    // The probe-to-insert race window readmits the old behaviour at worst (a conflict after a
    // plain reserve), never a wrongful eviction.
    // An unmetered reserve never evicts. A duplicate still releases its reservation below.
    const dupe = husk !== undefined || storage.preserveStoredBodies || storage.capBytes === null
      ? []
      : await this.db.select({ id: messageBodies.id }).from(messageBodies).where(eq(messageBodies.messageId, messageId)).limit(1);
    // `reserveBodyBytesEvicting` (the 2026-08-21 rolling window): at cap it husks the oldest
    // stored bodies to fit THIS one — bounded, same transaction — and only past that bound does
    // it answer `false`, which is the old decline-new shape kept as the pathological ceiling.
    const reserved = husk !== undefined ? false : storage.preserveStoredBodies || dupe.length > 0
      ? await reserveBodyBytes(this.db, this.d, storage.accountId, bytes, storage.capBytes, storage.preserveStoredBodies)
      : await reserveBodyBytesEvicting(this.db, this.d, storage.accountId, bytes, storage.capBytes);
    const bodyInsert = this.db.insert(messageBodies).values({
      messageId,
      accountId: storage.accountId,
      text: reserved ? body.text : "",
      html: reserved ? body.html : null,
      withheldReason: husk ?? (reserved ? null : ("storage_cap" as const)),
      /**
       * `{ ...body.headers }` — the spread is load-bearing; this is the database boundary
       * `mime.ts` names when it says the null-prototype guarantee does not survive a round trip.
       * The parser builds the map with `Object.create(null)` so a `__proto__:` header cannot
       * throw, but drizzle 0.36.4's `is()` reflects on every insert value's prototype — TypeError
       * on null, so the map that stopped one hostile message broke all ingest. Spread copies an
       * own `__proto__` key as a plain property instead of invoking the setter. Do not simplify
       * to `body.headers`: the failure is elsewhere and only an e2e catches it.
       */
      headers: { ...body.headers },
    }).onConflictDoNothing({ target: messageBodies.messageId })
      .returning({ id: messageBodies.id });
    // THE SEARCH DOCUMENT RIDES THE BODY'S OWN STATEMENT (mail 0125): written from the PARSED
    // message whatever the reserve decided, and at no extra round trip where the store can say
    // both in one statement — the ingest's per-message cost is a ratchet that only falls.
    let bodyRows: number;
    const document = search === undefined ? null : messageSearchUpsert(this.db as unknown as Tx, [{ messageId, input: search }]);
    // `getSQL()`, not the builders themselves: a builder inside a template renders as a
    // parenthesised subquery, and `(insert …)` is no statement.
    const combined = document === null ? null : this.d.search.withDocument(bodyInsert.getSQL(), document.getSQL());
    if (combined !== null) {
      const [row] = await this.d.exec(this.db, combined);
      bodyRows = Number(row?.[0] ?? 0);
    } else {
      bodyRows = (await bodyInsert).length;
      if (document !== null) await document;
    }
    if (reserved && bodyRows === 0) {
      await releaseBodyBytes(this.db, this.d, storage.accountId, bytes);
    }
    // Withheld for space and actually inserted (a duplicate inserted nothing): one more letter
    // whose text is not held, counted apart as withheld on arrival; the month text is kept from stays.
    if (!reserved && husk === undefined && bodyRows > 0) {
      await recordWithheldForSpace(
        this.db, this.d, storage.accountId, messageId, storage.preserveStoredBodies ? storage.capBytes : undefined,
      );
    }
    return reserved ? "stored" : "withheld";
  }

  async listStoredPartIdentity(accountId: string, messageId: string) {
    return this.db.select({
      partId: attachmentsTbl.partId,
      contentSha256: attachmentsTbl.contentSha256,
      sizeBytes: attachmentsTbl.sizeBytes,
    }).from(attachmentsTbl)
      .where(and(eq(attachmentsTbl.accountId, accountId), eq(attachmentsTbl.messageId, messageId)))
      .limit(MAX_SECTIONS);
  }

  /** Persist attachment metadata (never bytes) in the ambient tx, {@link MESSAGE_ROWS_CHUNK} rows to a statement. */
  async insertAttachments(messageId: string, accountId: string, rows: AttachmentMeta[]): Promise<void> {
    for (let at = 0; at < rows.length; at += MESSAGE_ROWS_CHUNK) {
      await this.db.insert(attachmentsTbl).values(attachmentRowsOf(messageId, accountId, rows.slice(at, at + MESSAGE_ROWS_CHUNK)));
    }
  }

  /**
   * {@link RepoPort.writeInvitation}, through the table's one door, in a SAVEPOINT of the letter's
   * transaction. The door holds every value to its column before any statement; the savepoint is
   * the layer under that, for a value nobody foresaw the store refusing: it rolls back to its own
   * start and the letter is kept without the row, its word returned to be said. A fault that is the
   * store's own (a lock wait cut short, a deadlock, a timeout, a busy device store, our own code) is
   * thrown on after the rollback, as from every other statement of the commit: the letter's
   * transaction fails and the next cycle reads the letter again, never kept without its row.
   */
  async writeInvitation(messageId: string, accountId: string, _mailboxId: string, planned: PlannedInvitation): Promise<InvitationWritten> {
    try {
      return { touched: await this.db.transaction(async (sp) => (await writeInvitationDoor(sp as unknown as Db, { ...planned, accountId, messageId })).touched) };
    } catch (err) {
      const refused = valueFaultOf(err);
      if (refused === null) throw err;
      return { touched: [], refused };
    }
  }

  async getFolderState(messageId: string): Promise<FolderStateRow | null> {
    const rows = await this.db.select().from(folderState).where(eq(folderState.messageId, messageId)).limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      desiredFolder: r.desiredFolder,
      observedFolder: r.observedFolder,
      lastSetBy: r.lastSetBy as FolderAttribution,
      reconcileStatus: r.reconcileStatus as "pending" | "reconciled",
      ...(r.decidedAt != null ? { decidedAt: r.decidedAt } : {}),
    };
  }

  /**
   * The backoff reset is part of this write (mail 0058): `attempts: 0, nextAttemptAt: null` on
   * every call, like `conflict: false` — this method expresses intent, and a deferral schedule
   * belongs to the intent it was earned against. The case that requires it: a move refused four
   * times is deferred an hour; the user then moves the message elsewhere — a new mutation the
   * server may happily accept, which must not inherit an hour of silence. Equally right on the
   * completion write, where the row leaves the pending set anyway. The one write that must not
   * reset is the refusal itself — {@link deferFolderReconcile} is a separate statement for that
   * reason.
   */
  async upsertFolderState(messageId: string, s: FolderStateRow): Promise<void> {
    const reconcileStatus = reconcileStatusFor(s);
    const decided = s.decidedAt !== undefined ? { decidedAt: s.decidedAt } : {};
    await this.db.insert(folderState).values(folderStateRowOf(messageId, s)).onConflictDoUpdate({
      target: folderState.messageId,
      set: {
        desiredFolder: s.desiredFolder, observedFolder: s.observedFolder, lastSetBy: s.lastSetBy,
        reconcileStatus, conflict: false, updatedAt: new Date(),
        attempts: 0, nextAttemptAt: null, ...decided,
        ...(s.admissionThreadId === undefined ? {} : {
          admissionThreadId: s.admissionThreadId, admissionRuleId: s.admissionRuleId ?? null,
        }),
      },
    });
  }

  /**
   * {@link WorkerRepo.completeFolderState}. `desired_folder` is never in the SET, so a completion
   * cannot write back a desire read before the network round trip. A caller with a fresh physical
   * fact (`c.physicalObservation`, junk-filing's `settle`) gets `observed_folder` written on
   * every call: a declined completion after `updateLocator` once left a converged `reconciled`
   * row lying about the location. Stale-echo callers (the status repair, `voidGoneFiling`) write
   * nothing on a miss. `reconcile_status` derives from the live desire; a divergent row stays
   * pending and self-heals. Returns whether the witness matched — the caller's own intent
   * proceeds only then.
   */
  async completeFolderState(messageId: string, c: FolderCompletion): Promise<boolean> {
    // `physical` gates whether a MISS may still touch `observed_folder`/`reconcile_status`/
    // `conflict`/`updated_at` — see {@link FolderCompletion.physicalObservation}'s own doc for
    // the round-3 finding this guards: a caller with no fresh physical fact (the status repair in
    // `reconcileFolders`, `voidGoneFiling`) must not overwrite a fresher writer's observation with
    // a stale echo just because ITS OWN witness happened to miss. `attempts`/`next_attempt_at`/
    // `last_set_by` are gated on the match ALONE, on both arms, for the reason `upsertFolderState`
    // states: that schedule and that authorship belong to whichever intent WON the row, never to
    // an observation write, physical or not.
    const physical = c.physicalObservation === true;
    /**
     * The physical gate is decided here, not by the database. It used to be `desired_folder = $x
     * OR $physical::boolean`; `physical` is a constant by the time the statement is composed, so
     * both branches are expressible without binding a boolean — which matters because the device
     * store's driver takes no JavaScript boolean parameter and the cast was not portable. Four
     * occurrences, one fragment.
     */
    const matched = sql`desired_folder = ${c.expectDesiredFolder}`;
    const gate = physical ? sql`TRUE` : matched;
    const satisfiedBy = this.d.castText(c.satisfiedBy ?? null);
    // News and its pre-0.22 spelling are one server folder: a desire spelled either way is met by
    // an observation spelled either way, or the row stays pending and files onto itself.
    const agrees = canonicalDestination(c.observedFolder) === NEWS_FOLDER
      ? sql`desired_folder IN (${NEWS_FOLDER}, ${LEGACY_NEWS_FOLDER})`
      : sql`desired_folder = ${c.observedFolder}`;
    const result = await this.d.exec(this.db, sql`
      UPDATE ${folderState} SET
        observed_folder = CASE
          WHEN ${gate}
            THEN ${c.observedFolder}
          ELSE observed_folder
        END,
        last_set_by = CASE WHEN ${matched}
          THEN ${c.lastSetBy} ELSE last_set_by END,
        reconcile_status = CASE
          WHEN ${gate} THEN
            CASE
              WHEN ${agrees} THEN 'reconciled'
              WHEN ${satisfiedBy} IS NOT NULL
                   AND ${matched}
                   AND ${satisfiedBy} = ${c.observedFolder}
                THEN 'reconciled'
              ELSE 'pending'
            END
          ELSE reconcile_status
        END,
        conflict = CASE WHEN ${gate}
          THEN FALSE ELSE conflict END,
        updated_at = CASE WHEN ${gate}
          THEN ${this.d.now()} ELSE updated_at END,
        attempts = CASE WHEN ${matched}
          THEN 0 ELSE attempts END,
        next_attempt_at = CASE WHEN ${matched}
          THEN NULL ELSE next_attempt_at END,
        last_error_class = CASE WHEN ${matched}
          THEN NULL ELSE last_error_class END${c.clearTrashedFrom === true ? sql`,
        trashed_from = CASE WHEN ${matched}
          THEN NULL ELSE trashed_from END` : sql``}
      WHERE message_id = ${this.d.castUuid(messageId)}
      RETURNING desired_folder AS "desiredFolder"
    `);
    // The two drivers behind `Db` disagreed about what `execute` returns (array subclass vs
    // `{rows}`), and `junk-sweep.test.ts` — the one worker suite driving this method through the
    // real repo on PGlite — read `rows[0]` as `undefined`. The split is gone: `d.exec` hands back
    // rows positionally on both stores, one column is selected, so position 0 is it. Comparing
    // `desired_folder` itself (a string this module owns) rather than a computed boolean removes
    // the other variable.
    return String(result[0]?.[0] ?? "") === c.expectDesiredFolder;
  }

  /**
   * {@link WorkerRepo.adoptFolderState} — {@link upsertFolderState}'s conditional twin, the same
   * SET list under `desired_folder = <the witness>`. `.returning()` is what makes the skip
   * observable: no row back means a newer decision owns this message and the adoption is dropped
   * rather than written over it. The same statement `hey-migration.ts` and `screener-apply.ts`
   * already re-route with.
   */
  async adoptFolderState(
    messageId: string, s: FolderStateRow, expectDesiredFolder: string, decidedAt: Date | null,
  ): Promise<boolean> {
    const reconcileStatus = reconcileStatusFor(s);
    // An adopted external move is the person's decision in their own mail client, stamped with a
    // LOWER bound of when they made it (never the observation's now): an aged ohmail press made
    // before it is refused, one made between the bound and the move is admitted. NULL stamps none.
    const [row] = await this.db.insert(folderState).values({
      messageId, accountId: accountOfMessage(messageId), desiredFolder: s.desiredFolder, observedFolder: s.observedFolder,
      lastSetBy: s.lastSetBy, reconcileStatus, conflict: false, decidedAt,
    }).onConflictDoUpdate({
      target: folderState.messageId,
      set: {
        desiredFolder: s.desiredFolder, observedFolder: s.observedFolder, lastSetBy: s.lastSetBy,
        reconcileStatus, conflict: false, updatedAt: new Date(), decidedAt,
        attempts: 0, nextAttemptAt: null,
        // Out of Spam into a trash folder, known to ohmail or only named like one, is no "Not spam".
        ...(namesTrashOrJunk(s.desiredFolder) ? {} : { autoFilingUndoneAt: notSpamStampSql(this.db, s.desiredFolder, new Date()) }),
      },
      setWhere: eq(folderState.desiredFolder, expectDesiredFolder),
    }).returning({ messageId: folderState.messageId });
    return row !== undefined;
  }

  /**
   * {@link WorkerRepo.completeFlagState} — {@link completeFolderState} one column over, against the
   * same lost update. `desired_seen` is never in the SET, so a completion cannot write back a
   * desire read before the round trip. A caller with a fresh physical fact
   * (`c.physicalObservation`, the landed STORE) gets `observed_seen` written on every call: on a
   * miss that is the whole point, because the row must go back to PENDING against the newer desire
   * or the server keeps the flag this STORE just set and nothing ever asks it again. Stale-echo
   * callers (the retirements, the gone-void) write nothing on a miss. `reconcile_status` derives
   * from the live desire. Returns whether the witness matched.
   */
  async completeFlagState(messageId: string, c: FlagCompletion): Promise<boolean> {
    const physical = c.physicalObservation === true;
    /* Literals rather than bound parameters, for the reason `completeFolderState` states: the
       device store's driver takes no JavaScript boolean, and both values are constants by the time
       the statement is composed. The witness comes back as TEXT for the same portability — the two
       stores spell a boolean column's value differently, and a row that is GONE answers nothing. */
    const expect = c.expectDesiredSeen ? sql`TRUE` : sql`FALSE`;
    const observed = c.observedSeen ? sql`TRUE` : sql`FALSE`;
    const matched = sql`desired_seen = ${expect}`;
    const gate = physical ? sql`TRUE` : matched;
    const result = await this.d.exec(this.db, sql`
      UPDATE ${flagState} SET
        observed_seen = CASE WHEN ${gate}
          THEN ${observed} ELSE observed_seen END,
        last_set_by = CASE WHEN ${matched}
          THEN ${c.lastSetBy} ELSE last_set_by END,
        reconcile_status = CASE
          WHEN ${gate} THEN
            CASE WHEN desired_seen = ${observed} THEN 'reconciled' ELSE 'pending' END
          ELSE reconcile_status
        END,
        conflict = CASE WHEN ${gate}
          THEN FALSE ELSE conflict END,
        updated_at = CASE WHEN ${gate}
          THEN ${this.d.now()} ELSE updated_at END,
        attempts = CASE WHEN ${matched}
          THEN 0 ELSE attempts END,
        next_attempt_at = CASE WHEN ${matched}
          THEN NULL ELSE next_attempt_at END
      WHERE message_id = ${this.d.castUuid(messageId)}
      RETURNING CASE WHEN desired_seen = ${expect} THEN 'yes' ELSE 'no' END AS "matched"
    `);
    return String(result[0]?.[0] ?? "") === "yes";
  }

  /** {@link WorkerRepo.markFlagUnanswered}. The boolean is a literal, as in {@link completeFlagState}. */
  async markFlagUnanswered(messageId: string): Promise<void> {
    await this.db.update(flagState)
      .set({ conflict: sql`TRUE`, reconcileStatus: "pending" })
      .where(and(eq(flagState.messageId, messageId), eq(flagState.lastSetBy, "us")));
  }

  /** {@link upsertFolderState}'s read-state twin, backoff reset included and for its reasons. */
  async upsertFlagState(messageId: string, s: FlagStateRow): Promise<void> {
    const reconcileStatus = flagStatusFor(s);
    await this.db.insert(flagState).values({
      messageId, accountId: accountOfMessage(messageId), desiredSeen: s.desiredSeen, observedSeen: s.observedSeen,
      lastSetBy: s.lastSetBy, reconcileStatus, conflict: false,
    }).onConflictDoUpdate({
      target: flagState.messageId,
      set: {
        desiredSeen: s.desiredSeen, observedSeen: s.observedSeen, lastSetBy: s.lastSetBy,
        reconcileStatus, conflict: false, updatedAt: new Date(),
        attempts: 0, nextAttemptAt: null,
      },
    });
  }

  /**
   * Set `folder_state.conflict` and nothing else — the whole observable effect of an
   * `external_copy`. A separate method rather than a field on `FolderStateRow` because {@link
   * upsertFolderState} writes `conflict: false` unconditionally, so expressing the conflict
   * through it would let the next reconcile pass silently clear the record. The `set` names
   * `conflict` and `updated_at` only, so a second delivery cannot change where the user's message
   * belongs. The insert branch seeds a message with no `folder_state` row yet from what the plan
   * read, so the flag always has somewhere to live.
   */
  async setFolderConflict(messageId: string, s: FolderStateRow): Promise<void> {
    await this.db.insert(folderState).values({
      messageId, accountId: accountOfMessage(messageId), desiredFolder: s.desiredFolder, observedFolder: s.observedFolder,
      lastSetBy: s.lastSetBy, reconcileStatus: reconcileStatusFor(s), conflict: true,
    }).onConflictDoUpdate({
      target: folderState.messageId,
      set: { conflict: true, updatedAt: new Date() },
    });
  }

  /**
   * Repoint the message: `messages.native_locator` and its primary instance, together.
   * `native_locator` is the primary instance's mirror — every read path keeps working off the
   * jsonb column while `listKnownLocators`, the one read that decides what gets re-fetched, works
   * off the table. Two writes in one method because a call site that forgot the instance would
   * fail silently: a stale primary makes the adapter treat a dead UID as known and never fetch
   * the live one.
   */
  /* `from` is not read here and that is the point: it is the memo's, and it travels on the call
     rather than in a second port so there is ONE way to move a locator. See the port's doc. */
  async updateLocator(messageId: string, locator: NativeLocator, _from?: NativeLocator): Promise<void> {
    // THE FACT FIRST, ITS MIRROR SECOND. `native_locator` mirrors the primary instance, so writing
    // the mirror before the fact leaves the two disagreeing for as long as the second write does
    // not happen — and it can refuse (the tuple belongs to another message). In this order a
    // refusal leaves the message advertising the place it still occupies, with or without a
    // transaction around the pair.
    await this.setPrimaryInstance(messageId, locator, "repoint");
    await this.db.update(messages).set({ nativeLocator: locator }).where(eq(messages.id, messageId));
  }

  /**
   * The ORDER BY is the audit trail, not the correctness: `evaluateRules` resolves conflicts by a
   * total order in TypeScript (`rule-order.ts#compareRules`), but without an ORDER BY this query
   * returned physical row order, so nobody could run one SELECT in psql and see which rule the
   * router would pick — and PGlite's stable insertion order hid the class from every test not on
   * real Postgres. The clauses mirror `compareRules` step for step, the effect clause included; a
   * pg test sorts this output with the exported comparator and requires that nothing moves.
   */
  async listRules(accountId: string): Promise<Rule[]> {
    const rows = await this.db.select().from(rulesTbl).where(eq(rulesTbl.accountId, accountId))
      .orderBy(
        desc(rulesTbl.priority),
        sql`case ${rulesTbl.kind} when 'sender' then 0 when 'domain' then 1 else 2 end`,
        // Deny before allow within one kind — `compareRules`' effect clause, in the same position:
        // below the kind, so an address allow outranks a domain deny; above the terms.
        sql`case when ${rulesTbl.destination} in ('ohmail/Screener', 'ohmail/Screened', 'ohmail/Quarantine') then 0 else 1 end`,
        // A subject term outranks its absence within one kind — `compareRules`' subject clause, in
        // the same position. A regex and not `IS NOT NULL` or `btrim`: the TypeScript side reads
        // `''` and blank as absent, and one-argument `btrim` trims spaces only, so a tab-only
        // term would rank as narrow in SQL and as bare in the evaluator — a rule matching
        // everything. The class is `rule-order.ts`'s term trim in SQL, backslashes doubled so the
        // text Postgres receives is byte-identical to the migration's CHECK; the pg test checks
        // agreement over all six characters.
        sql`case when ${this.d.hasNonBlank(rulesTbl.subjectContains)} then 0 else 1 end`,
        // THE BODY TERM'S CLAUSE (mail 0052), directly below the subject one — the body clause of
        // `compareRules`, in the same position. Everything the comment above establishes applies
        // verbatim: the predicate is this REGEX and not `IS NOT NULL` or `btrim`, the backslashes
        // are DOUBLED so the text Postgres receives is byte-identical to the migration's CHECK,
        // and the character class is the evaluator's trim class spelled in SQL. The subject
        // clause ranking first is the order's documented decision: a rule with both terms
        // outranks subject-only outranks body-only outranks bare, here and in `compareRules`,
        // or the two statements of one order disagree and the router picks a winner `psql` does
        // not show.
        sql`case when ${this.d.hasNonBlank(rulesTbl.bodyContains)} then 0 else 1 end`,
        // Every value spelled out, none left to the `else`. `PROVENANCE_RANK` in `rule-order.ts` is
        // the same order and ranks an UNKNOWN value last; an `else 2` here would rank a value
        // this list forgot as though it were `promoted`, and the server and the client would
        // order the same two rules differently. The `else 4` is for a value neither knows.
        sql`case ${rulesTbl.provenance} when 'manual' then 0 when 'migrated' then 1 when 'promoted' then 2 when 'seeded-from-sent' then 3 else 4 end`,
        asc(rulesTbl.id),
      );
    const byOhmail = await rulesTheActWrote(this.db as unknown as Tx, accountId, rows);
    return rows.map((r) => {
      // The cast is where a stored pre-0.22 `ohmail/Reads` row would smuggle a non-member into
      // `Destination`: canonicalized here, every reader downstream sees one spelling.
      const destination = canonicalDestination(r.destination) as Rule["destination"];
      return {
        id: r.id, kind: r.kind as Rule["kind"], match: r.match,
        destination,
        // The ONE place a folder name is read as the user's yes/no. See `rules.ts#RuleEffect`:
        // `rules` has no `effect` column, so the destination is the only expression of intent the
        // writers have, and this is the line an `effect` column would replace.
        effect: effectForDestination(destination),
        priority: r.priority,
        provenance: r.provenance as Rule["provenance"], enabled: r.enabled,
        ...(r.personDecidedAt != null ? { personDecided: true } : {}),
        ...(r.kind === "sender" && r.admittedThreadId && r.enabled && destination === "INBOX"
          && r.provenance === "promoted" && r.personDecidedAt === null && sameRuleTimestamp(r.createdAt, r.updatedAt)
          ? { admittedThreadId: r.admittedThreadId } : {}),
        ...(byOhmail.has(r.id) ? { byOhmail: true } : {}),
        // The second term (mail 0050). Carried VERBATIM — the folding and the empty/whitespace
        // reading are `rules.ts#subjectTermOf`'s job and belong in one place, next to the matcher
        // that depends on them. `?? null` because drizzle types a nullable text as `string | null`
        // already; the coalesce is for the day somebody widens the select.
        subjectContains: r.subjectContains ?? null,
        // The third term (mail 0052), carried VERBATIM for the same reasons: the folding and the
        // blank reading are `rules.ts#bodyTermOf`'s job, in one place next to the matcher.
        bodyContains: r.bodyContains ?? null,
      };
    });
  }

  /**
   * ONE STATEMENT for both tables: the gate asks this for every message it plans, and a second read
   * of `list_addresses` was a second round trip on every ingest (the round-trip ratchet). `kind`
   * tells the halves apart; the brands come back as JSON text on the device store.
   */
  async knownSenders(accountId: string): Promise<KnownSenders> {
    const all = await this.db.select({
      kind: sql<string>`'contact'`.as("ks_kind"), address: contactsTbl.address, source: contactsTbl.source,
      brands: sql<unknown>`null`.as("ks_brands"),
    }).from(contactsTbl).where(eq(contactsTbl.accountId, accountId))
      .unionAll(this.db.select({
        kind: sql<string>`'list'`.as("ks_kind"), address: listAddressesTbl.address,
        source: sql<string | null>`null`.as("ks_source"), brands: sql<unknown>`${listAddressesTbl.consentedBrands}`.as("ks_brands"),
      }).from(listAddressesTbl).where(eq(listAddressesTbl.accountId, accountId)));
    const rows = all.filter((r) => r.kind === "contact");
    const addresses = new Set<string>();
    const inferred = new Set<string>();
    for (const r of rows) {
      const address = r.address.toLowerCase();
      addresses.add(address);
      // Only the written word counts: NULL (a row older than the column) reads as a person's.
      if (r.source === "inferred" || r.source === "thread_admission") inferred.add(address);
    }
    // Two rows folding to one address: a person's row wins, so `inferred` never outvotes it.
    for (const r of rows) if (r.source === "person" || r.source === null) inferred.delete(r.address.toLowerCase());
    const lists = new Map<string, Set<string>>();
    for (const r of all) if (r.kind === "list") lists.set(r.address, new Set(listBrandsOf(r.brands)));
    return { addresses, inferred, lists };
  }

  /** {@link RepoPort.ownAddresses} — the set `senderIsOwnSql` tests, read whole. */
  async ownAddresses(accountId: string): Promise<Set<string>> {
    return readOwnAddresses(this.db as unknown as Tx, accountId);
  }

  /** {@link WorkerRepo.releaseOwnMailAtGate} — the caller's transaction, this repo's dialect. */
  async releaseOwnMailAtGate(accountId: string, mailboxId: string, limit: number): Promise<number> {
    return releaseOwnMailAtGate(this.db as LedgerTx, this.d, { accountId, mailboxId, limit });
  }

  /** {@link WorkerRepo.liftAllowedFromJunk} — the move's `from` is where the letter was shown. */
  async liftAllowedFromJunk(scope: JunkLiftScope): Promise<number> {
    const tx = this.db as unknown as Tx;
    const letters = await junkLettersOfNamedSenders(tx, this.d, scope, "pass");
    const lifts = await junkLifts(letters, this, scope.accountId, scope.ohboxPolicy);
    for (const { letter, to } of lifts) {
      await writePlacementIntent(tx, letter, to, scope.now);
      await this.recordChange({
        accountId: scope.accountId, entityType: "message", entityId: letter.messageId, op: "move",
        meta: { from: "ohmail/Quarantine", to },
      });
    }
    return lifts.length;
  }

  async junkLettersToConfirm(scope: JunkLiftScope) {
    const letters = await junkLettersOfNamedSenders(this.db as unknown as Tx, this.d, scope, "unavailable");
    const lifts = await junkLifts(letters, this, scope.accountId, scope.ohboxPolicy);
    return lifts.flatMap(({ letter }) => {
      const at = letter.nativeLocator as { folder?: string; ref?: string } | null;
      return at?.folder === scope.junkFolder && at.ref !== undefined
        ? [{ messageId: letter.messageId, fromAddress: letter.fromAddress, ref: at.ref }] : [];
    });
  }

  async notJunkPlace(at: JunkCoordinate): Promise<string | null> {
    const id = await letterAtJunk(this.db as unknown as Tx, at);
    return id === null ? null : (await this.notJunkPlaces(at.accountId, [id])).get(id) ?? null;
  }

  /** {@link WorkerRepo.notJunkPlace} for letters ohmail holds; one that goes to the inbox is not in it. */
  async notJunkPlaces(accountId: string, messageIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const letters = await lettersToPlace(this.db as unknown as Tx, accountId, messageIds);
    const placed = await junkLifts(letters, this, accountId);
    return new Map(placed.filter(({ to }) => to !== "INBOX").map(({ letter, to }) => [letter.messageId, to]));
  }

  confirmJunkSender(accountId: string, messageId: string): Promise<void> {
    return confirmLetterSender(this.db as unknown as Tx, accountId, messageId);
  }

  hasWrittenTo(accountId: string, recipient: string): Promise<boolean> {
    return hasWrittenTo(this.db as unknown as Tx, accountId, recipient);
  }

  async hasCampaignSenderHistory(accountId: string, sender: string): Promise<boolean> {
    const db = this.db as unknown as Tx;
    const [prior] = await db.select({ read: priorReadLetter(accountId, sql`${sender}`) })
      .from(accounts).where(eq(accounts.id, accountId)).limit(1);
    return Boolean(prior?.read) || await hasWrittenTo(db, accountId, sender);
  }

  /**
   * {@link RepoPort.isCorrespondent} — the reply arm of the one predicate, on this connection, then the
   * conversation route where the caller allows it and the reply arm named nobody.
   */
  async isCorrespondent(
    accountId: string, sender: string, references: readonly string[], opts: { conversation?: boolean } = {},
  ): Promise<CorrespondentEvidence | null> {
    const key = sender.trim().toLowerCase();
    const found = await correspondentsAmong(this.db as unknown as Tx, {
      accountId, senders: [key], references: new Map([[key, references]]), arms: "reply",
    });
    const direct = found.get(key) ?? null;
    if (direct?.named === true || opts.conversation !== true) return direct;
    return (await conversationTakenPartIn(this.db as unknown as Tx, accountId, key, references)) ?? direct;
  }

  async acceptedConversation(accountId: string, question: ThreadReplyQuestion): Promise<ThreadAdmissionEvidence | null> {
    return acceptedConversationOf(this.db as unknown as Tx, accountId, question);
  }

  async undoThreadAdmissions(accountId: string, messageId: string, rule?: RuleAdmission): Promise<number> {
    if (rule) return recheckRuleAdmissions(this.db, accountId, rule, new Date(), messageId);
    return undoWithdrawnThreadAdmissions(this.db, accountId, { messageId });
  }

  /**
   * {@link RepoPort.citesOwnWriting} — the bounce arm's evidence, over the reply arm's own read. A
   * copy written to a list address is public, so it is no evidence: its recipients are read against
   * the account's list addresses, once.
   */
  async citesOwnWriting(accountId: string, ids: readonly string[]): Promise<string | null> {
    const copies = await ownSentCopies(this.db as unknown as Tx, accountId, ids, { automatic: true });
    if (copies.size === 0) return null;
    const recipients = [...new Set([...copies.values()].flatMap((c) => [...c.recipients]))];
    const lists = await readListAddresses(this.db as unknown as Tx, accountId, recipients);
    return ids.find((id) => {
      const copy = copies.get(id);
      return copy !== undefined && ![...copy.recipients].some((a) => lists.has(a));
    }) ?? null;
  }

  /**
   * {@link RepoPort.recordListAddresses}. Sorted, so two ingests naming the same addresses take
   * their row locks in one order, and an address no transport delivers to is not stored, nor one of
   * the account's own (read only when there is something to write). Before the change-log append in
   * every caller: the press and the reset take this table after the rule-key lock and before their
   * first delta, the same order. `List-Post` is the sender's to write, so a new address past
   * {@link LIST_ADDRESSES_PER_ACCOUNT_MAX} rows is recorded only when a person consented to it (the
   * only addresses whose list fact changes an outcome); a known one is seen again whatever the count.
   */
  async recordListAddresses(accountId: string, addresses: readonly string[]): Promise<number> {
    let unique = [...new Set(addresses.map((a) => a.trim().toLowerCase())
      .filter((a) => ADDRESS_SHAPE.test(a) && a.length <= MAX_STORED_ADDRESS_CHARS))].sort();
    if (unique.length > 0) {
      const own = await readOwnAddresses(this.db as unknown as Tx, accountId);
      unique = unique.filter((a) => !own.has(a));
    }
    const account = this.d.castUuid(accountId);
    const now = this.d.now();
    for (let at = 0; at < unique.length; at += LIST_ADDRESS_CHUNK) {
      const chunk = unique.slice(at, at + LIST_ADDRESS_CHUNK);
      /* One statement per chunk on both stores, every column in the table's order (an insert from a
         select names them all); `column1` is how both stores name an unaliased VALUES column. */
      await this.db.insert(listAddressesTbl).select(sql`
        SELECT ${account}, lv.address, ${now}, ${now}, '[]' FROM (
          SELECT lc.column1 AS address, row_number() OVER (ORDER BY lc.column1) AS nth
            FROM (VALUES ${sql.join(chunk.map((a) => sql`(${a})`), sql`, `)}) lc
        ) lv
        WHERE EXISTS (SELECT 1 FROM list_addresses lk WHERE lk.account_id = ${account} AND lk.address = lv.address)
           OR (SELECT count(*) FROM list_addresses ln WHERE ln.account_id = ${account}) + lv.nth <= ${LIST_ADDRESSES_PER_ACCOUNT_MAX}
           OR ${senderHasPersonConsentSql(this.d, accountId, sql`lv.address`, sql`''`)}`)
        .onConflictDoUpdate({
          target: [listAddressesTbl.accountId, listAddressesTbl.address],
          set: { lastSeenAt: sql`excluded.last_seen_at` },
        });
    }
    return unique.length;
  }

  /**
   * `action` is a bare `string` on the port and always will be — the callers are passes, not a
   * union. `auditAction` is what makes it closed: a word outside `AUDIT_LOG_ACTIONS`
   * throws here rather than landing in a column the admin console renders.
   */
  async recordAudit(accountId: string, action: string, payload: unknown, inverse: unknown): Promise<void> {
    await this.db.insert(auditLog).values({
      accountId, action: auditAction(action),
      payload: payload ?? null, inverse: inverse ?? null,
    });
  }

  /** {@link WorkerRepo.recordAuditMany} — the same rows, one INSERT. */
  async recordAuditMany(
    accountId: string, rows: ReadonlyArray<{ action: string; payload: unknown; inverse: unknown }>,
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.db.insert(auditLog).values(rows.map((r) => ({
      accountId, action: auditAction(r.action),
      payload: r.payload ?? null, inverse: r.inverse ?? null,
    })));
  }

  /**
   * Append a delta-log row in the ambient transaction: allocateSeq + insert. The cast is
   * deliberate: `recordChange` takes `LedgerTx` so no caller can hand it an autocommit handle —
   * on one, the seq allocation commits and releases the counter lock before the log row lands,
   * and a poller in that window advances past a seq that is not there yet. This class holds one
   * `db` field that is legitimately either scope, so the guarantee moves to runtime for this seam
   * only: `assertLedgerTx` inside `allocateSeqRange` throws `NotInTransactionError` when the repo
   * was not built from a transaction — loud, never a silent reordering.
   */
  async recordChange(input: RepoChangeInput): Promise<bigint> {
    return recordChangeTx(this.db as LedgerTx, {
      accountId: input.accountId,
      entityType: input.entityType as EntityType,
      entityId: input.entityId,
      op: input.op,
      meta: input.meta ?? null,
    });
  }

  /**
   * {@link RepoPort.recordChanges} — the same append for a whole list, through the same
   * chokepoint. `recordChangeTx` is itself a one-element `recordChangesTx`, so the singular and
   * the batch cannot drift: one counter allocation, one INSERT, one wake, seqs positional.
   */
  async recordChanges(
    inputs: readonly RepoChangeInput[], mustBeLive?: MailboxMustBeLive,
  ): Promise<bigint[]> {
    if (inputs.length === 0) return [];
    return recordChangesTx(this.db as LedgerTx, inputs.map((input) => ({
      accountId: input.accountId,
      entityType: input.entityType as EntityType,
      entityId: input.entityId,
      op: input.op,
      meta: input.meta ?? null,
    })), mustBeLive);
  }

  // ── Threading (mail 0026) ──

  /**
   * The closest already-ingested ancestor named by `candidates`, in candidate order. One
   * statement for the whole chain — a 4-deep `References` walk would otherwise be four round
   * trips per message — with priority applied in TypeScript, because SQL's `IN` has no order:
   * `In-Reply-To` first, then `References` right-to-left. `eq(messages.accountId, …)` is the
   * account-isolation boundary: a Message-ID is chosen by the sender, so without it a stranger
   * could adopt another account's conversation; it is also the leading column of
   * `messages_account_message_id_header_idx`. Ties break towards a row that already has a thread,
   * so an un-backfilled duplicate cannot hide the copy that has one.
   */
  async findThreadParent(accountId: string, candidates: readonly string[], copyOf?: string): Promise<ThreadParent | null> {
    if (candidates.length === 0) return null;
    if (threadAnchorResolver !== undefined && copyOf && candidates.length === 1) {
      const lock = assertThreadStructure(this.db, accountId);
      if (lock.unseenHeader === candidates[0] && lock.indexedMessage === copyOf) return null;
    }
    // The repair also uses this lookup for unplaced letters. Keep the account
    // and header together in the index condition before statistics catch up.
    const account = this.d.name === "pg" ? pgOnly(sql`(select ${accountId}::uuid)`) : accountId;
    this.repairStep?.("parentLookup");
    const rows = await this.db.select({
      id: messages.id, header: messages.messageIdHeader, threadId: messages.threadId,
      from: messages.fromAddress, subject: messages.subject,
    }).from(messages)
      .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId)))
      .where(and(eq(messages.accountId, account), isNull(messages.deletedAt), isNull(mailboxes.erasedAt),
        inArray(messages.messageIdHeader, [...candidates])));
    const self = copyOf ? rows.find((r) => r.id === copyOf) : undefined;
    for (const candidate of candidates) {
      const matches = rows.filter((r) => r.header === candidate && r.id !== copyOf);
      let hit = matches.find((r) => r.threadId) ?? matches[0];
      if (!hit) continue;
      // A separately placed copy must not steal replies from the anchored letter.
      // Without a unique anchor this candidate cannot decide between histories.
      if (matches.some((r) => r.threadId && r.threadId !== hit!.threadId)) {
        this.repairStep?.("parentAnchor");
        const [anchor] = await this.db.select({ id: threads.id }).from(threads)
          .where(and(eq(threads.accountId, accountId), eq(threads.rootMessageIdHeader, candidate)));
        const placed = anchor && matches.find((r) => r.threadId === anchor.id);
        if (!placed) {
          if (copyOf) return { messageId: hit.id, threadId: null, disputed: true };
          continue;
        }
        hit = placed;
      }
      // A footer can change the body digest between deliveries. Keep both rows
      // and use sender and subject as corroboration for placing the same id.
      if (copyOf && (!self || self.from !== hit.from || self.subject !== hit.subject)) {
        return { messageId: hit.id, threadId: null, disputed: true };
      }
      return { messageId: hit.id, threadId: hit.threadId };
    }
    return null;
  }

  /**
   * One indexed-by-account probe over the away ledger, `LIMIT 1`, run only for a DSN-shaped
   * message, so ordinary mail pays nothing. `mintedMessageId` is NULL for a row that never
   * dialled, so no outcome filter is needed. BOTH SIDES ARE FOLDED, the candidate side through
   * the helper `mintMessageId` calls: this said the candidates arrive lower-cased from
   * `parseMessageIds`, which keeps an id's case, so `lower()` on the column alone missed every
   * away reply from a mailbox with a capital in its domain. `lower()` stays for rows minted
   * before the fold and agrees with the helper on every row it can match — a minted `id-left` is
   * a `randomUUID()`, already lower-case.
   */
  async isOwnAwayReply(accountId: string, candidates: readonly string[]): Promise<boolean> {
    if (candidates.length === 0) return false;
    const rows = await this.db.select({ id: awayReplies.id })
      .from(awayReplies)
      .where(and(
        eq(awayReplies.accountId, accountId),
        inArray(
          sql`lower(${awayReplies.mintedMessageId})`,
          candidates.map((c) => foldMessageIdDomain(`<${c}>`).toLowerCase()),
        ),
      ))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * THE STAMP, AT THE MOMENT THE REPORT IS CLASSIFIED — see {@link RepoPort.markAwayReplyUndeliverable}.
   *
   * TWO STATEMENTS AND NOT ONE JOINED UPDATE: the ledger read names the correspondents, the
   * guarded update writes them. A correlated `UPDATE … WHERE sender IN (SELECT …)` would say the
   * same thing in one round trip and would not survive the device store, where the same method
   * runs against sqlite. `IS NULL` in the WHERE is the whole idempotence — two ingest workers can
   * reach this with the same report in hand, and the count returned is what THIS call changed, so
   * a caller can never report a stamp it did not make.
   */
  async markAwayReplyUndeliverable(
    accountId: string, candidates: readonly string[], at: Date,
  ): Promise<number> {
    if (candidates.length === 0) return 0;
    const rows = await this.db.select({ sender: awayReplies.sender })
      .from(awayReplies)
      .where(and(
        eq(awayReplies.accountId, accountId),
        inArray(
          sql`lower(${awayReplies.mintedMessageId})`,
          candidates.map((c) => foldMessageIdDomain(`<${c}>`).toLowerCase()),
        ),
      ))
      .limit(AWAY_BOUNCE_SENDERS_PER_REPORT);
    const dead = [...new Set(rows.map((r) => r.sender))];
    if (dead.length === 0) return 0;
    const marked = await this.db.update(awaySenderState)
      .set({ undeliverableAt: at })
      .where(and(
        eq(awaySenderState.accountId, accountId),
        inArray(awaySenderState.sender, dead),
        isNull(awaySenderState.undeliverableAt),
      ))
      .returning({ sender: awaySenderState.sender });
    return marked.length;
  }

  /**
   * Find-or-create the conversation anchored at `(account_id, root_message_id_header)`. On the
   * server: one `ON CONFLICT DO UPDATE` whose SET is a deliberate no-op — its job is the row lock
   * and `RETURNING`, since `DO NOTHING` returns no row on conflict; `subject` is never written
   * here, because a rename is a user write ingest may not undo. `created` comes from `xmax = 0`,
   * cast to int because a boolean's wire shape differs between drivers. `xmax` does not exist on
   * the device store, so that arm is a branch: a SELECT then one of two writes, safe there
   * because one serialized connection leaves no second writer. A NULL header anchors nothing and
   * always creates, on both stores.
   */
  async upsertThread(input: ThreadUpsertInput): Promise<ThreadUpsertResult> {
    // THROUGH `this.d`, never `dialectOf(this.db)`. A transaction is a different object built by
    // the query builder and inherits no brand, so asking the handle directly throws inside exactly
    // the block this method is normally called from — the ingest's persist transaction. The getter
    // above says this in its own words; it was written here the other way first and three pipeline
    // cases said so.
    this.repairStep?.("upsert");
    if (this.d.name === "sqlite") return this.upsertThreadOnDeviceStore(input);

    const rows = await this.db.insert(threads).values({
      accountId: input.accountId,
      rootMessageIdHeader: input.rootMessageIdHeader,
      subject: input.subject,
      participants: input.participants.slice(0, MAX_THREAD_PARTICIPANTS),
      lastMessageAt: input.lastMessageAt,
    }).onConflictDoUpdate({
      target: [threads.accountId, threads.rootMessageIdHeader],
      set: { updatedAt: sql`${threads.updatedAt}` },
    }).returning({ id: threads.id, inserted: pgOnly(sql<number>`(xmax = 0)::int`) });

    const row = rows[0];
    if (!row) throw new Error("upsertThread: ON CONFLICT DO UPDATE returned no row");
    return { id: row.id, created: Number(row.inserted) === 1 };
  }

  /** {@link upsertThread}'s device arm. See that method's own note for why it is a branch. */
  private async upsertThreadOnDeviceStore(input: ThreadUpsertInput): Promise<ThreadUpsertResult> {
    const insert = async (): Promise<ThreadUpsertResult> => {
      const [created] = await this.db.insert(threads).values({
        accountId: input.accountId,
        rootMessageIdHeader: input.rootMessageIdHeader,
        subject: input.subject,
        participants: input.participants.slice(0, MAX_THREAD_PARTICIPANTS),
        lastMessageAt: input.lastMessageAt,
      }).returning({ id: threads.id });
      if (!created) throw new Error("upsertThread: the insert returned no row");
      return { id: created.id, created: true };
    };

    if (input.rootMessageIdHeader === null) return insert();

    const [existing] = await this.db.select({ id: threads.id }).from(threads)
      .where(and(
        eq(threads.accountId, input.accountId),
        eq(threads.rootMessageIdHeader, input.rootMessageIdHeader),
      )).limit(1);
    if (!existing) return insert();

    // The no-op the server's conflict arm performs, kept so both arms leave the row in the same
    // state: the merge is `mergeThreadMessage`, and `subject` is never written here because a
    // rename is a person's decision that ingest may not undo.
    await this.db.update(threads).set({ updatedAt: sql`${threads.updatedAt}` })
      .where(eq(threads.id, existing.id));
    return { id: existing.id, created: false };
  }

  /**
   * Fold a joining message into an existing thread: union its sender into `participants`, advance
   * `last_message_at` if newer. Returns whether anything moved, so the caller does not record a
   * `change_log` row for a write that did not happen. `FOR UPDATE` plus read-modify-write rather
   * than a jsonb aggregate because the union is by address — `jsonb_agg(DISTINCT …)` compares
   * whole objects and would keep two display names for one address. The lock holds to commit, so
   * two mailboxes of one account folding into the same thread serialize.
   */
  async mergeThreadMessage(threadId: string, input: ThreadMergeInput): Promise<boolean> {
    this.repairStep?.("members");
    const rows = await this.d.forUpdate(
      this.db.select({
        participants: threads.participants, lastMessageAt: threads.lastMessageAt,
      }).from(threads).where(eq(threads.id, threadId)).limit(1),
    );
    const row = rows[0];
    if (!row) return false;

    const current = (row.participants as EmailAddress[] | null) ?? [];
    const byAddress = new Map(current.map((p) => [p.address.toLowerCase(), p]));
    let grew = false;
    for (const p of input.participants) {
      const key = p.address.toLowerCase();
      if (!key || byAddress.has(key) || byAddress.size >= MAX_THREAD_PARTICIPANTS) continue;
      byAddress.set(key, p);
      grew = true;
    }
    const advance = input.lastMessageAt !== null
      && (row.lastMessageAt === null || input.lastMessageAt.getTime() > row.lastMessageAt.getTime());
    if (!grew && !advance) return false;

    this.repairStep?.("updateThread");
    await this.db.update(threads).set({
      ...(grew ? { participants: [...byAddress.values()] } : {}),
      ...(advance ? { lastMessageAt: input.lastMessageAt } : {}),
      updatedAt: new Date(),
    }).where(eq(threads.id, threadId));
    return true;
  }

  /**
   * Attach a message to a thread, ONLY if it has none.
   *
   * The `thread_id IS NULL` predicate is what makes the backfill re-runnable and a concurrent
   * second resolver a no-op — and it is also the rule that a resolved thread is never silently
   * reassigned, which matters because `POST /threads/merge` is a user decision that a later
   * ingest of an out-of-order sibling must not undo.
   */
  async setMessageThread(messageId: string, threadId: string): Promise<boolean> {
    this.repairStep?.("attach");
    const rows = await this.db.update(messages)
      .set({ threadId, updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), sql`${messages.threadId} is null`))
      .returning({ id: messages.id });
    return rows.length > 0;
  }

  /**
   * One page of the threading backlog — messages with no thread yet, oldest first, locked FOR
   * UPDATE. `ORDER BY date ASC NULLS FIRST, id` makes the pass mostly single-pass: a parent
   * resolves before its replies. No cursor, unlike `listScreenerBacklog`: every examined row
   * leaves the candidate set by gaining a `thread_id`, so an empty page is a genuine end. `of:
   * messages` and not the whole join, because `message_bodies` sits on the nullable side of a
   * LEFT JOIN and Postgres refuses to lock that; the LEFT JOIN itself is deliberate — a message
   * with no body row still deserves a thread.
   */
  async lockAccountThreadStructure(accountId: string, incoming?: string | null): Promise<void> {
    await lockThreadStructure(this.db, accountId, incoming);
  }

  assertThreadStructure(accountId: string): void {
    assertThreadStructure(this.db, accountId);
  }

  async probeThreadAnchors(accountId: string, messageId: string, restored = false): Promise<ThreadChange[]> {
    return probeThreadAnchors?.(this.db, accountId, [messageId], { restored, index: true, step: this.repairStep }) ?? [];
  }

  async admissionThreadForRule(accountId: string, ruleId: string): Promise<string | null> {
    const [row] = await this.db.select({ thread: rulesTbl.admittedThreadId }).from(rulesTbl)
      .where(and(eq(rulesTbl.accountId, accountId), eq(rulesTbl.id, ruleId)));
    return row?.thread ?? null;
  }

  async listThreadBacklog(accountId: string, limit: number): Promise<ThreadBacklogRow[]> {
    const backlog = this.db.select({
      messageId: messages.id,
      messageIdHeader: messages.messageIdHeader,
      subject: messages.subject,
      fromAddress: messages.fromAddress,
      date: messages.date,
      headers: messageBodies.headers,
    }).from(messages)
      .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(eq(messages.accountId, accountId), sql`${messages.threadId} is null`))
      .orderBy(sql`${messages.date} asc nulls first`, messages.id)
      .limit(limit);
    const rows = await this.d.forUpdate(backlog, { of: messages });

    return rows.map((r) => ({
      messageId: r.messageId,
      messageIdHeader: r.messageIdHeader ?? null,
      subject: r.subject,
      fromAddress: r.fromAddress,
      date: r.date ?? null,
      headers: (r.headers as Record<string, string[]> | null) ?? {},
    }));
  }

  // ── RoutingPort ──

  async recordRoutingDecision(d: RoutingDecisionInput): Promise<{ id: string }> {
    const [row] = await this.db.insert(routingDecisions).values({
      accountId: d.accountId,
      messageId: d.messageId,
      inputProvenance: d.inputProvenance,
      matchedRuleId: d.matchedRuleId ?? null,
      destination: d.destination,
      confidence: d.confidence ?? null,
      rationale: d.rationale ?? null,
      spam: d.spam ?? false,
      status: d.status,
    }).returning({ id: routingDecisions.id });
    return { id: row!.id };
  }

  /** The pipeline's read of a route: LEARNED, through the one read (`routeIsLearned`). */
  async isGraduated(accountId: string, patternKey: string, _action: "route"): Promise<boolean> {
    return routeIsLearned(this.db as unknown as Tx, accountId, patternKey);
  }

  /**
   * The override demotion's switch-off, after the ingest committed: the one door (the bare name is
   * `@trafficflow/db#demoteRoute`, the import, not this method), its own transaction.
   */
  async demoteRoute(accountId: string, patternKey: string): Promise<void> {
    await demoteRoute(this.db as unknown as Tx, accountId, patternKey);
  }

  /**
   * The override, resolved against the message's OWN sender rather than a sender the caller
   * carries down: the pipeline's adopt arm holds the folder state and the id, and reading the
   * column here is what keeps the seam from having to thread an address through it.
   *
   * The predicate is `@trafficflow/db#recordRouteOverride` and the address is taken apart by
   * `senderPatternFromAddress` — one definition of each, so the in-app door in
   * `MessageService.move` contradicts the same route this one does for one act of the person's.
   */
  async recordExternalOverride(
    input: ExternalOverrideInput,
  ): Promise<ExternalOverrideOutcome | null> {
    const [msg] = await this.db
      .select({ from: messages.fromAddress })
      .from(messages)
      .where(and(eq(messages.accountId, input.accountId), eq(messages.id, input.messageId)))
      .limit(1);
    return recordRouteOverride(this.db as unknown as Tx, input.accountId, {
      ...senderPatternFromAddress(msg?.from),
      filedTo: input.filedTo, previous: input.previous,
      triggeringActionId: routeOverrideActionId(input.messageId, input.seq),
    });
  }

  async transaction<T>(fn: (repo: DrizzleRepo) => Promise<T>): Promise<T> {
    return this.db.transaction(async (txdb) => {
      // The transaction speaks this handle's dialect by construction: the driver's transaction
      // object carries no brand, and passing the resolved value is what spares every caller of this
      // method the carry that direct construction has to do for itself.
      const inner = new DrizzleRepo(txdb as Db, this.d);
      return fn(inner);
    });
  }

  /**
   * The standing fence read — ONE row, TWO stamps, and the erasure decided here.
   *
   * `status` is the caller's question and travels back unjudged; `erased_at` is the seam's, so a
   * stamped row throws its class rather than being handed to a caller that admits `error` and
   * `disabled`. Both come out of the one locked read the removal fence already paid for.
   */
  async mailboxStatusForWrite(mailboxId: string, ingestAccount?: string, folderAccountId?: string): Promise<string | null> {
    // Settings first, then the thread structure, then the mailbox row.
    if (folderAccountId !== undefined) {
      await lockSettingsStamp(this.db as LedgerTx, folderAccountId, new Date(), "existing");
    }
    if (ingestAccount) await this.lockAccountThreadStructure(ingestAccount);
    const rows = await this.d.forUpdate(
      this.db.select({ status: mailboxes.status, erasedAt: mailboxes.erasedAt }).from(mailboxes)
        .where(and(eq(mailboxes.id, mailboxId), ingestAccount ? eq(mailboxes.accountId, ingestAccount) : undefined)).limit(1),
      { mode: "share" },
    );
    if (rows[0]?.erasedAt != null) throw new MailboxErasedError(mailboxId);
    return rows[0]?.status ?? null;
  }

  async getMailbox(mailboxId: string) {
    // The kickstart's mark rides the one read (`pass_progress` since mail 0203): no row is NULL.
    const rows = await this.db.select({
      id: mailboxes.id, accountId: mailboxes.accountId, address: mailboxes.address,
      foldersDisabledAt: mailboxes.foldersDisabledAt, lastSyncAt: mailboxes.lastSyncAt, connectedAt: mailboxes.createdAt,
      kickstartAt: passMark("kickstart", "doneAt", mailboxes.accountId, mailboxes.id),
    }).from(mailboxes).where(eq(mailboxes.id, mailboxId)).limit(1);
    return rows[0]
      ? {
        id: rows[0].id, accountId: rows[0].accountId, address: rows[0].address,
        kickstartAt: rows[0].kickstartAt ?? null, foldersOff: rows[0].foldersDisabledAt != null,
        lastSyncAt: rows[0].lastSyncAt ?? null, connectedAt: rows[0].connectedAt,
      }
      : null;
  }

  /** The dates that decide which Sent letters are covered by a mailbox's review. */
  private async correspondenceScope(accountId: string, mailboxId: string) {
    const [row] = await this.db.select({
      connected: mailboxes.createdAt,
      consented: mailboxes.organizeConsentedAt,
      answered: accountSettings.seedConfirmedAt,
    })
      .from(mailboxes)
      .leftJoin(accountSettings, eq(accountSettings.accountId, mailboxes.accountId))
      .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, accountId)))
      .limit(1);
    return row;
  }

  async correspondenceSince(accountId: string, mailboxId: string): Promise<Date | null> {
    const row = await this.correspondenceScope(accountId, mailboxId);
    if (!row) return null;
    return row.answered && row.answered > row.connected ? row.answered : row.connected;
  }

  /**
   * Stamp the kickstart done for this mailbox — the one-shot marker (mail 0025; a row of
   * `pass_progress` since mail 0203).
   *
   * Claimed once by the database (`markPassDone`), so the answer is the DATABASE's and not a
   * read-then-write this process performed: two workers mid-leader-handover both finishing the
   * pass produce exactly one `true`. Deliberately NOT fenced on the leader epoch the way
   * `markMailboxFailed` is — this is not a lifecycle claim that a stale leader could get wrong,
   * it is "the work happened", and the work HAS happened whoever performed it.
   */
  async markKickstarted(mailboxId: string, at: Date): Promise<boolean> {
    // The mark is keyed by the mailbox's account; a mailbox that is gone has nothing to mark.
    const [mb] = await this.db.select({ accountId: mailboxes.accountId }).from(mailboxes)
      .where(eq(mailboxes.id, mailboxId)).limit(1);
    if (!mb) return false;
    return markPassDone(this.db as unknown as Tx, mailboxPass("kickstart", mb.accountId, mailboxId), at);
  }

  /** Known correspondents, deduped and lowercased. Returns the count of genuinely NEW rows. */
  async upsertContacts(accountId: string, addresses: readonly string[], source: ContactSource): Promise<number> {
    // An address no transport delivers to is no correspondent, and it would not fit the index.
    // SORTED: two writers inserting overlapping addresses take their row locks in one order.
    const unique = [...new Set(addresses.map((a) => a.trim().toLowerCase())
      .filter((a) => a.includes("@") && a.length <= MAX_STORED_ADDRESS_CHARS))].sort();
    let created = 0;
    for (let at = 0; at < unique.length; at += MESSAGE_ROWS_CHUNK) {
      const chunk = unique.slice(at, at + MESSAGE_ROWS_CHUNK);
      // A person's act upgrades a row an automatic writer made.
      if (source === "person") {
        created += await upsertPersonContacts(this.db.insert(contactsTbl), accountId, chunk);
      } else {
        const rows = await this.db.insert(contactsTbl)
          .values(chunk.map((address) => ({ accountId, address, source })))
          .onConflictDoNothing({ target: [contactsTbl.accountId, contactsTbl.address] })
          .returning({ id: contactsTbl.id });
        created += rows.length;
      }
    }
    return created;
  }

  /** {@link RepoPort.learnHistoricCorrespondents}: who of these the store accepts silently. */
  async learnHistoricCorrespondents(
    accountId: string, mailboxId: string, letters: readonly HistoricLetter[],
  ): Promise<number> {
    if (letters.length === 0) return 0;
    const row = await this.correspondenceScope(accountId, mailboxId);
    if (!row || (row.consented === null && row.answered === null)) return 0;
    const own = await readHistoricalOwnAddresses(this.db as unknown as Tx, accountId);
    const candidates = new Set<string>();
    for (const letter of letters) {
      const author = letter.author.trim().toLowerCase();
      if (letter.observedInSent !== true && !own.has(author)) continue;
      for (const raw of letter.recipients) {
        const a = raw.trim().toLowerCase();
        if (ADDRESS_SHAPE.test(a) && a !== author && !own.has(a) && a.length <= MAX_STORED_ADDRESS_CHARS) candidates.add(a);
      }
    }
    if (candidates.size === 0) return 0;
    const settled = await knownOrDecidedCorrespondents(this.db as unknown as Tx, accountId, [...candidates]);
    const open = [...candidates].filter((address) => !settled.has(address));
    if (open.length === 0) return 0;
    const answered = row.answered;
    if (answered === null) return this.upsertContacts(accountId, open, "person");

    // THE ANSWERED REVIEW'S PEOPLE KEEP THEIR ANSWER: whoever an own letter stored by the answer names
    // may have been shown, in this answer or an earlier one, and unticked — an untick records nothing,
    // so every such person stays out of the silent path. Read wide on purpose (any own letter stored
    // by then, not the review's scan as it would be worked out today): a person the scan never
    // reached is a missed acceptance, which leaves their mail where it was; the narrow reading could
    // accept someone the person declined.
    const ownFrom = sql`trim(lower(${messages.fromAddress})) in (${sql.join([...own].map((a) => sql`${a}`), sql`, `)})`;
    const storedByThen = and(
      eq(messages.accountId, accountId),
      or(ownFrom, messageInResolvedSentSql()),
      lte(messages.createdAt, answered),
    );
    const keep: string[] = [];
    for (const a of open) {
      const named = this.d.search.recipient({ accountId, address: a, message: sql`${messages}` });
      const [shown] = await this.db.select({ one: sql<number>`1` }).from(messages)
        .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, messages.accountId)))
        .where(and(storedByThen, named)).limit(1);
      if (!shown) keep.push(a);
    }
    return keep.length === 0 ? 0 : this.upsertContacts(accountId, keep, "person");
  }

  async listScreenerBacklog(
    mailboxId: string, opts: { limit: number; afterId?: string },
  ): Promise<ScreenerBacklogRow[]> {
    const filters = [
      eq(messages.mailboxId, mailboxId),
      eq(folderState.desiredFolder, "ohmail/Screener"),
      eq(folderState.lastSetBy, "us"),
      // The user's decisions are off limits: a `rules` row for this sender (or domain) is what
      // `POST /screener/:id` writes. Un-narrowed rules only — `subject_contains`/`body_contains`
      // (mail 0050, 0052) are conjunctions that can only make a rule fire less often, so matching
      // on `kind`/`match` alone let one narrow rule remove every other message from that sender
      // from this backlog. Those messages now reach `evaluateRules`, which is the licence for
      // narrowing here: this backlog is handed to a pass that runs the evaluator.
      // `apps/worker/src/screener-auto.ts` keeps the identical predicate un-narrowed because it
      // has no evaluator downstream. This method's one caller, the connect-time re-route, was
      // retired — corrected anyway, because a wrong predicate on a live interface traps its next
      // caller.
      sql`not exists (
        select 1 from ${rulesTbl} r
         where r.account_id = ${messages.accountId}
           and r.enabled = true
           and r.subject_contains is null
           and r.body_contains is null
           and ${ruleNamesSenderSql(this.d, { kind: sql`r.kind`, match: sql`r.match`, destination: sql`r.destination` }, sql`lower(${messages.fromAddress})`)}
      )`,
    ];
    if (opts.afterId) filters.push(sql`${messages.id} > ${this.d.castUuid(opts.afterId)}`);

    const page = this.db.select({
      messageId: messages.id,
      fromAddress: messages.fromAddress,
      subject: messages.subject,
      observedFolder: folderState.observedFolder,
      headers: messageBodies.headers,
    }).from(folderState)
      .innerJoin(messages, eq(messages.id, folderState.messageId))
      .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(...filters))
      .orderBy(messages.id)
      .limit(opts.limit);
    // `of: folderState` and not the whole join: `message_bodies` is on the NULLABLE side of a
    // LEFT JOIN, which the server refuses to lock, and locking `messages` would serialize the
    // pass against ordinary ingest for no benefit.
    const rows = await this.d.forUpdate(page, { of: folderState });

    return rows.map((r) => ({
      messageId: r.messageId,
      fromAddress: r.fromAddress,
      subject: r.subject,
      headers: (r.headers as Record<string, string[]> | null) ?? {},
      observedFolder: r.observedFolder,
    }));
  }

  async getMailboxFolders(mailboxId: string) {
    const rows = await this.db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, mailboxId));
    return rows.map((r) => ({
      folder: r.folder,
      uidValidity: r.uidvalidity != null ? String(r.uidvalidity) : "0",
      uidNext: r.uidnext != null ? Number(r.uidnext) : 0,
      highestModseq: r.highestmodseq != null ? String(r.highestmodseq) : "0",
      // Mail 0083. Carried on the read so `buildCursor`'s round trip preserves it — without this
      // the value written by one cycle would be absent from the cursor the NEXT cycle hands back
      // to `upsertMailboxFolder`, which is harmless only because the writer skips an absent one.
      // Carrying it keeps the cursor a faithful round trip of the row.
      ...(r.serverExists == null ? {} : { serverExists: r.serverExists }),
      ...(r.scanNextUid == null ? {} : { scanNextUid: Number(r.scanNextUid) }),
      ...(r.scanResetAfter == null ? {} : { scanResetAfter: r.scanResetAfter }),
      // Mail 0115, on the line above's rule: carried on the READ so `buildCursor` can hand the
      // stop back as `ImapCursor.budgetStop` and the pass resumes where the last one ran out.
      // BOTH columns or neither — a uid whose epoch did not survive the read names a different
      // message, so a half-written pair is dropped here rather than presented as a fact.
      ...(r.budgetStopUid == null || r.budgetStopUidvalidity == null
        ? {}
        : { budgetStop: { uidValidity: String(r.budgetStopUidvalidity), uid: Number(r.budgetStopUid) } }),
    }));
  }

  async upsertMailboxFolder(mailboxId: string, folder: string, cursor: PersistedFolderCursor): Promise<void> {
    await this.upsertMailboxFolders(mailboxId, [{ folder, cursor }]);
  }

  async upsertMailboxFolders(
    mailboxId: string, entries: ReadonlyArray<{ folder: string; cursor: PersistedFolderCursor }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    // The mailbox tombstone — `insertMessage`'s note, same key and same order. Once per mailbox.
    await fenceErasedMailbox(this.db as unknown as Tx, this.d, mailboxId);
    /**
     * `server_exists` (mail 0083): absent means this pass did not open the folder (the passive fast
     * path, every fake adapter), and an absent value must leave the stored count alone — NULL means
     * never opened under this build, a different fact from zero. One statement carries rows with
     * and without it, so the conflict arm keeps the stored count wherever the row brought none.
     */
    const excluded = (c: string) => sql.raw("excluded." + c);
    // A folder the server listed that has NO row yet is a folder every client's list lacks: its
    // first row writes the folder `create` the delta carries, as the retirement writes the delete.
    // Without it a folder made elsewhere, or made again after it left, waited for a re-snapshot.
    const names = entries.map((e) => e.folder);
    const had = new Set((await this.db.select({ folder: mailboxFolders.folder }).from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), inArray(mailboxFolders.folder, names))))
      .map((r) => r.folder));
    await this.db.insert(mailboxFolders).values(entries.map(({ folder, cursor }) => ({
      mailboxId, accountId: accountOfMailbox(mailboxId), folder,
      uidvalidity: BigInt(cursor.uidValidity), uidnext: BigInt(cursor.uidNext), highestmodseq: BigInt(cursor.highestModseq),
      serverExists: cursor.serverExists ?? null,
      scanNextUid: cursor.scanNextUid === undefined ? null : BigInt(cursor.scanNextUid),
      scanResetAfter: cursor.scanResetAfter ?? null,
    }))).onConflictDoUpdate({
      target: [mailboxFolders.mailboxId, mailboxFolders.folder],
      set: {
        uidvalidity: excluded("uidvalidity"), uidnext: excluded("uidnext"),
        highestmodseq: excluded("highestmodseq"), updatedAt: new Date(),
        scanNextUid: excluded("scan_next_uid"),
        scanResetAfter: excluded("scan_reset_after"),
        serverExists: sql`coalesce(${excluded("server_exists")}, ${mailboxFolders.serverExists})`,
      },
    });
    await this.announceNewFolders(mailboxId, names.filter((n) => !had.has(n)));
  }

  /**
   * The folder `create` for rows this call made, read back by name. Callers pass only paths the
   * one exclusion rule admits; the materializer still decides the rest (a mailbox with folders
   * off drains it as a tombstone of an id nobody holds).
   */
  private async announceNewFolders(mailboxId: string, candidates: readonly string[]): Promise<void> {
    if (candidates.length === 0) return;
    const [mb] = await this.db.select({ accountId: mailboxes.accountId, sentFolder: mailboxes.sentFolder }).from(mailboxes)
      .where(eq(mailboxes.id, mailboxId)).limit(1);
    if (!mb) return;
    // Only the user's own folders announce: the recorded Sent is read once, here.
    const made = candidates.filter((n) => userFolderExclusion(n, mb.sentFolder) === null);
    if (made.length === 0) return;
    const rows = await this.db.select({ id: mailboxFolders.id }).from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), inArray(mailboxFolders.folder, [...made])));
    const changes = rows.map((r) => ({
      accountId: mb.accountId, entityType: "folder" as const, entityId: r.id, op: "create" as const, meta: null,
    }));
    // Every production caller is inside the cycle's write group; a bare handle opens its own.
    if (typeof (this.db as unknown as { rollback?: unknown }).rollback === "function") {
      await recordChangesTx(this.db as LedgerTx, changes);
    } else {
      await this.db.transaction(async (tx) => { await recordChangesTx(tx as unknown as LedgerTx, changes); });
    }
  }

  /**
   * Mail 0115 — see {@link WorkerRepo.setMailboxBudgetStop}. Two statements, in this order: the
   * clear, then the set. A process that dies between them leaves NO stop, which is the state
   * every mailbox was in before the column existed — the next pass begins at INBOX and loses one
   * pass's lead, never a message. `updated_at` is deliberately not touched by the clear: the
   * cursor did not move, and the surfaces reading that stamp are about the cursor.
   */
  async setMailboxBudgetStop(mailboxId: string, stop: BudgetStop | null): Promise<void> {
    // The mailbox tombstone — `upsertMailboxFolder`'s note, same key and same order.
    await fenceErasedMailbox(this.db as unknown as Tx, this.d, mailboxId);
    await this.db.update(mailboxFolders)
      .set({ budgetStopUid: null, budgetStopUidvalidity: null })
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), isNotNull(mailboxFolders.budgetStopUid)));
    if (stop === null) return;
    // UPSERT, because the stopped folder is one this pass took NOTHING from: it may have no row
    // at all yet, and a row whose three cursor columns stay NULL is exactly the cold state the
    // adapter already reads for a folder with no row.
    const [had] = await this.db.select({ id: mailboxFolders.id }).from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), eq(mailboxFolders.folder, stop.folder))).limit(1);
    await this.db.insert(mailboxFolders).values({
      mailboxId, accountId: accountOfMailbox(mailboxId), folder: stop.folder,
      budgetStopUid: BigInt(stop.uid), budgetStopUidvalidity: BigInt(stop.uidValidity),
    }).onConflictDoUpdate({
      target: [mailboxFolders.mailboxId, mailboxFolders.folder],
      set: { budgetStopUid: BigInt(stop.uid), budgetStopUidvalidity: BigInt(stop.uidValidity) },
    });
    if (!had) await this.announceNewFolders(mailboxId, [stop.folder]);
  }

  /**
   * User-commanded folder operations (`folder_ops`, mail 0074) — the folder-op pass's repo half,
   * driven by `packages/organizer/src/folder-ops.ts` inside the mailbox's serial cycle, fenced. Two
   * string-prefix idioms recur below, both deliberate: subtree membership is `col = path OR
   * substr(col, 1, len+1) = path || '/'` — exact string functions, never LIKE, since a folder
   * name may contain `_` and an unescaped pattern would let `a_b` claim `axb/...`; the swap is
   * `to || substr(col, len(from)+1)` — the subject maps to `to` exactly, a descendant keeps its
   * relative path.
   */

  async listFolderOps(mailboxId: string): Promise<FolderOpRow[]> {
    const rows = await this.db.select({
      id: folderOps.id, accountId: folderOps.accountId, mailboxId: folderOps.mailboxId,
      folderId: folderOps.folderId, folder: mailboxFolders.folder,
      op: folderOps.op, toFolder: folderOps.toFolder, attempts: folderOps.attempts, sweep: folderOps.error,
    }).from(folderOps)
      .innerJoin(mailboxFolders, eq(mailboxFolders.id, folderOps.folderId))
      .where(and(eq(folderOps.mailboxId, mailboxId), eq(folderOps.status, "pending")))
      .orderBy(asc(folderOps.requestedAt), asc(folderOps.id));
    return rows.map((r) => ({ ...r, op: r.op as FolderOpRow["op"] }));
  }

  // Only failed commands expose an error. While a delete is pending the list of folder ids
  // lives here, replaced with a closed refusal code by failFolderOp.
  async saveFolderSweep(opId: string, folderIds: string | null): Promise<void> {
    const saved = await this.db.update(folderOps).set({ error: folderIds })
      .where(and(eq(folderOps.id, opId), eq(folderOps.status, "pending"), eq(folderOps.op, "delete")))
      .returning({ id: folderOps.id });
    if (!saved.length) throw new Error("Folder deletion is no longer pending");
  }

  async completeFolderCreate(
    op: Pick<FolderOpRow, "id" | "accountId" | "mailboxId" | "folder" | "folderId">,
    /**
     * Where the CREATE actually LANDED (the adapter's answer) — a personal-namespace server
     * files a root-named create under INBOX, so the commanded row must be re-spelt to the real
     * path or it stands as a phantom whose rename/delete answer "gone" for ever (measured
     * live). Three shapes: landed = commanded (the ordinary case — touch and settle); landed
     * elsewhere with no row there yet (re-spell the row); landed where DISCOVERY already
     * adopted a row (the discovered row IS the folder — the commanded row retires with a
     * tombstone, and the entity the rail keeps is the one every join already works against).
     */
    landed: string,
  ): Promise<void> {
    await this.db.delete(folderOps).where(eq(folderOps.id, op.id));
    if (landed !== op.folder) {
      const [existing] = await this.db.select({ id: mailboxFolders.id }).from(mailboxFolders)
        .where(and(eq(mailboxFolders.mailboxId, op.mailboxId), eq(mailboxFolders.folder, landed)))
        .limit(1);
      if (existing) {
        const changed = await retireFolderPreferences(this.db as LedgerTx, op.accountId, new Set([op.folderId]), existing.id);
        await this.db.delete(mailboxFolders).where(eq(mailboxFolders.id, op.folderId));
        if (changed) await this.recordChange({
          accountId: op.accountId, entityType: "settings", entityId: op.accountId, op: "update", meta: null,
        });
        await this.recordChange({
          accountId: op.accountId, entityType: "folder", entityId: op.folderId, op: "delete", meta: null,
        });
        await this.recordChange({
          accountId: op.accountId, entityType: "folder", entityId: existing.id, op: "update", meta: null,
        });
        return;
      }
      await this.db.update(mailboxFolders).set({ folder: landed, updatedAt: new Date() })
        .where(eq(mailboxFolders.id, op.folderId));
      await this.recordChange({
        accountId: op.accountId, entityType: "folder", entityId: op.folderId, op: "update", meta: null,
      });
      return;
    }
    await this.db.update(mailboxFolders).set({ updatedAt: new Date() })
      .where(eq(mailboxFolders.id, op.folderId));
    await this.recordChange({
      accountId: op.accountId, entityType: "folder", entityId: op.folderId, op: "update", meta: null,
    });
  }

  async applyFolderRename(
    op: Pick<FolderOpRow, "id" | "accountId" | "mailboxId" | "folder"> & { toFolder: string },
  ): Promise<{ folders: number; messages: number }> {
    const { accountId, mailboxId, folder: from, toFolder: to } = op;
    // SQL `length`, not JS `.length` — inSubtree's argument, one screen up. `||` here is string
    // concatenation, which both stores spell that way.
    const swap = (col: SQLWrapper) => sql`${to} || substr(${col}, length(${from}) + 1)`;
    const now = new Date();
    const changes: ChangeInput[] = [];

    // 1. Anything squatting a target path is a PHANTOM by definition: enqueue refused a real
    //    collision, and the IMAP RENAME just succeeded, so the server has nothing there. Its row
    //    goes, tombstoned, before the subtree swap would trip UNIQUE(mailbox_id, folder).
    const squatters = await this.db.select({ id: mailboxFolders.id }).from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), inSubtree(mailboxFolders.folder, to)));
    if (await retireFolderPreferences(this.db as LedgerTx, accountId, new Set(squatters.map(s => s.id)))) {
      changes.push({ accountId, entityType: "settings", entityId: accountId, op: "update", meta: null });
    }
    for (const s of squatters) {
      await this.db.delete(mailboxFolders).where(eq(mailboxFolders.id, s.id));
      changes.push({ accountId, entityType: "folder", entityId: s.id, op: "delete", meta: null });
    }

    // 2. The message ids whose RENDERED folder string moves — read BEFORE the swap, with the
    //    exact derivation `MessageDTO.folder` uses (`folder_state.desired`, else the locator),
    //    so the change rows cover precisely the DTOs that changed. Tombstoned rows are already
    //    deleted on every mirror; their strings still swap below, but no row travels for them.
    const moved = await this.db.select({ id: messages.id }).from(messages)
      .leftJoin(folderState, eq(folderState.messageId, messages.id))
      .where(and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.accountId, accountId),
        isNull(messages.deletedAt),
        inSubtree(sql`coalesce(${folderState.desiredFolder}, ${messages.nativeLocator}->>'folder')`, from),
      ));

    // 3. The inventory subtree, cursors riding along untouched.
    const subtree = await this.db.select({ id: mailboxFolders.id }).from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), inSubtree(mailboxFolders.folder, from)));
    await this.db.update(mailboxFolders)
      .set({ folder: swap(mailboxFolders.folder) as unknown as string, updatedAt: now })
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), inSubtree(mailboxFolders.folder, from)));
    for (const f of subtree) {
      changes.push({ accountId, entityType: "folder", entityId: f.id, op: "update", meta: null });
    }

    // 4. Every other spelling of the old path. `folder_state` desired and observed move
    //    INDEPENDENTLY (a pending move INTO the subtree retargets; its source stays put), and
    //    both sides scope through the mailbox's own messages.
    const ofThisMailbox = sql`${folderState.messageId} in
      (select ${messages.id} from ${messages} where ${messages.mailboxId} = ${mailboxId})`;
    await this.db.update(folderState)
      .set({ desiredFolder: swap(folderState.desiredFolder) as unknown as string, updatedAt: now })
      .where(and(ofThisMailbox, inSubtree(folderState.desiredFolder, from)));
    await this.db.update(folderState)
      .set({ observedFolder: swap(folderState.observedFolder) as unknown as string, updatedAt: now })
      .where(and(ofThisMailbox, inSubtree(folderState.observedFolder, from)));
    await this.db.update(messages)
      .set({
        /* ONE TOP-LEVEL KEY, through the seam. `jsonb_set(doc, '{folder}', to_jsonb(v))` is the
           server's single-key setter and the device store has no such function; a shallow merge of
           a one-key object is the same write, and the `is not null` below is what keeps it the
           same on a NULL locator — the server's setter answers NULL there and the merge would
           create a row. */
        nativeLocator: this.d.jsonMergeShallow(
          messages.nativeLocator,
          this.d.jsonObject({
            folder: sql`${to} || substr(${messages.nativeLocator}->>'folder', length(${from}) + 1)`,
          }),
        ) as unknown as NativeLocator,
        updatedAt: now,
      })
      .where(and(
        eq(messages.mailboxId, mailboxId),
        sql`${messages.nativeLocator} is not null`,
        inSubtree(sql`${messages.nativeLocator}->>'folder'`, from),
      ));
    await this.db.update(messageInstances)
      .set({ folder: swap(messageInstances.folder) as unknown as string, lastSeenAt: now })
      .where(and(eq(messageInstances.mailboxId, mailboxId), inSubtree(messageInstances.folder, from)));
    await this.db.update(messageFailures)
      .set({ folder: swap(messageFailures.folder) as unknown as string })
      .where(and(eq(messageFailures.mailboxId, mailboxId), inSubtree(messageFailures.folder, from)));

    // 5. The command retires with the swap — same transaction, so a crash leaves it pending and
    //    the pass's idempotent-completion arm re-enters.
    await this.db.delete(folderOps).where(eq(folderOps.id, op.id));

    for (const m of moved) {
      changes.push({ accountId, entityType: "message", entityId: m.id, op: "update", meta: null });
    }
    // Batched through `recordChanges` — one seq-range allocation and one wake per CHUNK rather
    // than a per-row lock acquisition (the 30-second class of defect §17.1 measured on this
    // feature's enable path) — and CHUNKED because one unbounded multi-row INSERT crosses
    // PostgreSQL's 65 535 bind-parameter ceiling around ten thousand rows: the IMAP RENAME has
    // already happened by now, so a failed insert would strand the command in a retry loop
    // whose database half can never succeed. All chunks ride THIS transaction — the swap stays
    // all-or-nothing; only the statement size is bounded.
    for (let i = 0; i < changes.length; i += RENAME_CHANGE_CHUNK) {
      await recordChangesTx(this.db as LedgerTx, changes.slice(i, i + RENAME_CHANGE_CHUNK));
    }

    return { folders: subtree.length, messages: moved.length };
  }

  async listFolderSubtree(mailboxId: string, folder: string): Promise<Array<{ id: string; folder: string }>> {
    const rows = await this.db.select({ id: mailboxFolders.id, folder: mailboxFolders.folder })
      .from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), inSubtree(mailboxFolders.folder, folder)));
    // Leaf-deepest first — the folder delete's order: children leave the server before their
    // parent, so no IMAP DELETE ever targets a folder with inferiors.
    return rows.sort((a, b) => (b.folder.length - a.folder.length) || (a.folder < b.folder ? -1 : 1));
  }

  async tombstoneFolderMessages(
    accountId: string, mailboxId: string, folder: string, limit: number,
    /**
     * The mailbox's RESOLVED Sent path (`capabilities().watchedSentFolder`), when the caller
     * holds a live adapter — the stale-residue guard's primary comparison. The shape belt
     * below stays as the fallback (and the belt for UNRESOLVED Sent-shaped siblings an old
     * mailbox can carry): both err toward PRESERVING, because lost Sent evidence never heals
     * while a lingering stale row is re-taught by the next end-to-end enumeration.
     */
    sentFolder?: string | null,
  ): Promise<number> {
    const now = new Date();
    const changes: ChangeInput[] = [];

    /**
     * The EPOCH-VALID survivor of one message, or null — the promotion target when a swept
     * copy was the primary. Valid means: a watched instance in another folder whose
     * UIDVALIDITY matches that folder's CURRENT inventory epoch (an epochless inventory row —
     * the "0"/null cold sentinel — vetoes nothing). Reset-orphaned rows of a dead epoch can
     * coexist with current ones, and promoting one would write a locator the server no longer
     * has, permanently, while the real copy stays "known" and can never repair it. Answered by
     * ROW ID so the promotion updates exactly one row — a folder that reused a UID across
     * epochs would otherwise match two and trip the primary uniqueness mid-transaction.
     */
    const survivorOf = async (messageId: string) => {
      // TIER 1 — a CONFIRMED survivor: a folder the inventory knows, in that folder's current
      // epoch (an epochless cursor — the "0"/null cold sentinel — vetoes nothing). Reset
      // residue of a dead epoch can coexist with the live row, and promoting it would write a
      // locator the server no longer has while the real copy stays known.
      const [confirmed] = await this.db.select({
        id: messageInstances.id, folder: messageInstances.folder,
        uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
      }).from(messageInstances)
        .innerJoin(mailboxFolders, and(
          eq(mailboxFolders.mailboxId, messageInstances.mailboxId),
          eq(mailboxFolders.folder, messageInstances.folder),
        ))
        .where(and(
          eq(messageInstances.messageId, messageId),
          sql`(${mailboxFolders.uidvalidity} is null or ${mailboxFolders.uidvalidity} in (0, ${messageInstances.uidvalidity}))`,
        ))
        .orderBy(sql`${messageInstances.isPrimary} desc`, asc(messageInstances.firstSeenAt))
        .limit(1);
      if (confirmed) return confirmed;
      // TIER 2 — a MISSING-CURSOR copy ONLY: an instance whose folder has no cursor row at all
      // (ingest commits per message and the cursor lands after the batch, so a crash window
      // leaves real copies cursor-less). A missing cursor is UNKNOWN, never evidence of
      // deletion — tombstoning would hide a message the server still shows, permanently — and
      // a stale promotion self-heals (a dead locator answers MessageGoneError; enumeration
      // adopts the real copy). A cursor that EXISTS with a different epoch is the opposite
      // case and stays rejected: that row is KNOWN dead (old-epoch deletes are deliberately
      // ignored after a UIDVALIDITY reset, so the residue lingers), and promoting it would
      // pin a locator the server can never resolve.
      const [cursorless] = await this.db.select({
        id: messageInstances.id, folder: messageInstances.folder,
        uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
      }).from(messageInstances)
        .leftJoin(mailboxFolders, and(
          eq(mailboxFolders.mailboxId, messageInstances.mailboxId),
          eq(mailboxFolders.folder, messageInstances.folder),
        ))
        .where(and(
          eq(messageInstances.messageId, messageId),
          sql`${mailboxFolders.id} is null`,
        ))
        .orderBy(sql`${messageInstances.isPrimary} desc`, asc(messageInstances.firstSeenAt))
        .limit(1);
      return cursorless ?? null;
    };

    /** Promote one survivor row: primary flag + the message's locator, an update on the wire. */
    const promote = async (messageId: string, survivor: NonNullable<Awaited<ReturnType<typeof survivorOf>>>) => {
      await this.db.update(messageInstances).set({ isPrimary: true, lastSeenAt: now })
        .where(eq(messageInstances.id, survivor.id));
      await this.db.update(messages).set({
        nativeLocator: { folder: survivor.folder, ref: `${survivor.uidvalidity}:${survivor.uid}` } as NativeLocator,
        updatedAt: now,
      }).where(eq(messages.id, messageId));
    };

    // ── The RENDERED residents: messages every view shows in this folder ──────────────────
    const victims = await this.db.select({ id: messages.id }).from(messages)
      .leftJoin(folderState, eq(folderState.messageId, messages.id))
      .where(and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.accountId, accountId),
        isNull(messages.deletedAt),
        sql`coalesce(${folderState.desiredFolder}, ${messages.nativeLocator}->>'folder') = ${folder}`,
      ))
      .orderBy(asc(messages.id))
      .limit(limit);
    for (const v of victims) {
      // The swept folder's instance rows go FIRST, so "what remains" below is the survivor
      // question `forgetInstanceAt` asks: a logical message whose primary copy lived here may
      // hold another WATCHED copy elsewhere, and tombstoning it whole would hide a message the
      // server still shows (the known-set would keep its UID known, so nothing would ever
      // resurrect it).
      await this.db.delete(messageInstances)
        .where(and(eq(messageInstances.messageId, v.id), eq(messageInstances.folder, folder)));
      const survivor = await survivorOf(v.id);
      if (survivor) {
        // PROMOTE, never tombstone: the message lives on in watched space. The pending
        // folder_state row (if any) is retired — its move was into a folder that is going away
        // — and the mirror hears an update whose rendered folder is now the survivor's.
        await promote(v.id, survivor);
        await this.db.delete(folderState).where(eq(folderState.messageId, v.id));
        changes.push({ accountId, entityType: "message", entityId: v.id, op: "update", meta: null });
        continue;
      }
      // No copy left anywhere watched — the delete verb's own mirror semantics
      // (`tombstoneInstanceless` is the template): the header row stays (identity, attribution,
      // the resurrect-on-return path), its body is husked, and the locator is dropped because
      // the server sweep moved the copy to Trash by folder, so no per-message locator survives
      // to point anywhere true.
      await this.db.update(messages).set({ deletedAt: now, updatedAt: now, nativeLocator: null })
        .where(eq(messages.id, v.id));
      await this.huskBody(accountId, v.id, "expunged");
      await this.db.delete(folderState).where(eq(folderState.messageId, v.id));
      changes.push({ accountId, entityType: "message", entityId: v.id, op: "delete", meta: null });
    }

    // ── The STRAGGLERS: instance rows still in the swept folder whose message RENDERS
    // elsewhere — a pending move OUT (`desired_folder` points away), or an already-tombstoned
    // row. Their copies left the server with the sweep too, and each is processed through the
    // SAME survivor question — a bulk delete here once removed a message's only primary row
    // without promotion, leaving a permanent locator into a deleted folder. Only entered once
    // the victims pick has drained (< limit), and bounded like it.
    let stragglerCount = 0;
    if (victims.length < limit) {
      // Paged by MESSAGE, never by instance row: a row-level page could split one message's
      // copies across pages — its primary unselected while the per-message delete below takes
      // every row, bypassing promotion — and could under-fill while unselected messages
      // remain, letting the caller read "clean" off a folder that still holds instances.
      const group = await this.db.selectDistinct({ messageId: messageInstances.messageId })
        .from(messageInstances)
        .where(and(eq(messageInstances.mailboxId, mailboxId), eq(messageInstances.folder, folder)))
        .orderBy(asc(messageInstances.messageId))
        .limit(limit);
      stragglerCount = group.length;
      for (const st of group) {
        const removed = await this.db.delete(messageInstances)
          .where(and(eq(messageInstances.messageId, st.messageId), eq(messageInstances.folder, folder)))
          .returning({ isPrimary: messageInstances.isPrimary });
        const hadPrimary = removed.some((r) => r.isPrimary);
        if (!hadPrimary) continue;
        const [m] = await this.db.select({ deletedAt: messages.deletedAt }).from(messages)
          .where(eq(messages.id, st.messageId));
        if (!m || m.deletedAt !== null) continue;
        const survivor = await survivorOf(st.messageId);
        if (survivor) {
          await promote(st.messageId, survivor);
          const [fs] = await this.db.select({ desiredFolder: folderState.desiredFolder })
            .from(folderState).where(eq(folderState.messageId, st.messageId)).limit(1);
          if (fs && fs.desiredFolder !== survivor.folder) {
            // The user's pending move STANDS — its subject copy is gone, but the message lives
            // on at the survivor, so reconciliation continues from there: observed moves to
            // the survivor's folder, desired stays the user's own word (pending user moves are
            // never discarded — the folder_state contract).
            await this.db.update(folderState)
              .set({ observedFolder: survivor.folder, updatedAt: now })
              .where(eq(folderState.messageId, st.messageId));
          } else if (fs) {
            // The survivor IS the destination — the move is done in effect. Kept, the row
            // would drive a same-folder move whose destination precheck expunges the "old"
            // copy: the survivor itself.
            await this.db.delete(folderState).where(eq(folderState.messageId, st.messageId));
          }
          changes.push({ accountId, entityType: "message", entityId: st.messageId, op: "update", meta: null });
          continue;
        }
        // No admissible survivor. TWO sub-cases, split on whether a move was IN FLIGHT:
        const [pending] = await this.db.select({ desiredFolder: folderState.desiredFolder })
          .from(folderState).where(eq(folderState.messageId, st.messageId)).limit(1);
        if (pending && pending.desiredFolder !== folder) {
          // A pending move out whose IMAP half may already have succeeded, its completion lost
          // (this pass runs before changesSince, so no survivor row exists yet). Tombstoning
          // would hide real server mail for ever, so defer instead, preserving the adoption
          // evidence `primaryInstanceVanished` reads: if the move landed, the destination copy is
          // adopted on ingest; if not, the row parks under the reconciler's bounded retry.
          // Known-stale residue goes first: a dead-epoch instance row would keep the message out
          // of every terminal check for ever. Except Sent: it is scanned by UID watermark, never
          // enumerated whole, so after a UIDVALIDITY reset a stale Sent row is the last evidence
          // its copy exists — deleting it would let the phantom reaper tombstone real mail.
          const staleRows = await this.db.select({
            id: messageInstances.id, folder: messageInstances.folder,
          }).from(messageInstances)
            .innerJoin(mailboxFolders, and(
              eq(mailboxFolders.mailboxId, messageInstances.mailboxId),
              eq(mailboxFolders.folder, messageInstances.folder),
            ))
            .where(and(
              eq(messageInstances.messageId, st.messageId),
              sql`${mailboxFolders.uidvalidity} is not null and ${mailboxFolders.uidvalidity} not in (0, ${messageInstances.uidvalidity})`,
            ));
          const removable = staleRows
            .filter((r) => !isSentFolderOf(r.folder, sentFolder))
            .map((r) => r.id);
          if (removable.length > 0) {
            await this.db.delete(messageInstances).where(inArray(messageInstances.id, removable));
          }
          changes.push({ accountId, entityType: "message", entityId: st.messageId, op: "update", meta: null });
          continue;
        }
        // No move in flight: the user's folder delete swept this message's only copy to Trash,
        // so it takes the delete verb's own tombstone — never a retired state that would
        // rematerialize it in the Imbox.
        await this.db.update(messages).set({ deletedAt: now, updatedAt: now, nativeLocator: null })
          .where(eq(messages.id, st.messageId));
        await this.huskBody(accountId, st.messageId, "expunged");
        await this.db.delete(folderState).where(eq(folderState.messageId, st.messageId));
        changes.push({ accountId, entityType: "message", entityId: st.messageId, op: "delete", meta: null });
      }
    }

    await recordChangesTx(this.db as LedgerTx, changes);
    return victims.length + stragglerCount;
  }
  async removeFolderRow(accountId: string, folderId: string): Promise<void> {
    const changed = await retireFolderPreferences(this.db as LedgerTx, accountId, new Set([folderId]));
    await this.db.delete(mailboxFolders).where(eq(mailboxFolders.id, folderId));
    if (changed) await this.recordChange({
      accountId, entityType: "settings", entityId: accountId, op: "update", meta: null,
    });
    await this.recordChange({
      accountId, entityType: "folder", entityId: folderId, op: "delete", meta: null,
    });
  }

  async retireGoneFolder(accountId: string, mailboxId: string, folder: string): Promise<"retired" | "held" | "absent" | "repair_owed" | "more"> {
    const [row] = await this.db.select({ id: mailboxFolders.id }).from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, mailboxId), eq(mailboxFolders.folder, folder))).limit(1);
    if (!row) return "absent";
    const [op] = await this.db.select({ id: folderOps.id }).from(folderOps)
      .where(eq(folderOps.folderId, row.id)).limit(1);
    if (op) return "held";
    // The legacy News name is News under its old spelling: its letters did not leave with a folder,
    // and forgetting them here would hand a letter whose only record is that spelling to the reaper.
    // The repair re-points or marks them first; the row goes once none is left.
    if (folder === LEGACY_NEWS_FOLDER) {
      const [left] = await this.db.select({ id: messageInstances.id }).from(messageInstances)
        .where(and(eq(messageInstances.mailboxId, mailboxId), eq(messageInstances.folder, folder))).limit(1);
      if (left) return "repair_owed";
    }
    // The server's statement covers every epoch: residue of a dead one is no copy either, and a
    // row-less folder would turn it into a "maybe alive" survivor the reaper never takes.
    const limit = 512;
    const residue = await this.db.select({ uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid })
      .from(messageInstances)
      .where(and(eq(messageInstances.mailboxId, mailboxId), eq(messageInstances.folder, folder)))
      .orderBy(asc(messageInstances.uidvalidity), asc(messageInstances.uid))
      .limit(limit + 1);
    for (const r of residue.slice(0, limit)) {
      await this.forgetInstanceAt(mailboxId, { folder, ref: `${String(r.uidvalidity)}:${r.uid}` });
    }
    if (residue.length > limit) return "more";
    await this.removeFolderRow(accountId, row.id);
    return "retired";
  }

  /** See {@link WorkerRepo.hasLegacyNewsRows}: the repair's candidate read, one row at most. */
  async hasLegacyNewsRows(accountId: string, mailboxId: string): Promise<boolean> {
    return (await legacyNewsCandidates(this.db, accountId, mailboxId, 1)).length > 0;
  }

  /** See {@link WorkerRepo.isLegacyNewsClean}. */
  async isLegacyNewsClean(accountId: string, mailboxId: string): Promise<boolean> {
    return (await readPassProgress(this.db as unknown as Tx, mailboxPass("news_repair", accountId, mailboxId))).doneAt !== null;
  }

  /** See {@link WorkerRepo.markLegacyNewsClean}: the first mark stands. */
  async markLegacyNewsClean(accountId: string, mailboxId: string): Promise<void> {
    // The door writes a mailbox's mark only for a mailbox this account holds.
    await markPassDone(this.db as unknown as Tx, mailboxPass("news_repair", accountId, mailboxId), new Date());
  }

  /**
   * See {@link WorkerRepo.repairLegacyNews}. A LIVE copy is an instance at its folder's cursor
   * epoch (a folder with no cursor row is unknown, never evidence of loss); News's is the epoch a
   * re-read recorded the letter under after the rename, which is the content match: that row
   * exists only because the dedup key found this message. Nothing here trusts a bare uid.
   */
  async repairLegacyNews(accountId: string, mailboxId: string, opts: { limit: number }): Promise<LegacyNewsRepair> {
    const out: LegacyNewsRepair = { examined: 0, repointed: 0, forgotten: 0, missing: [], spellings: 0, more: false };
    const cursors = await this.db.select({ folder: mailboxFolders.folder, uidvalidity: mailboxFolders.uidvalidity })
      .from(mailboxFolders).where(eq(mailboxFolders.mailboxId, mailboxId));
    const cursorEpoch = new Map(cursors.map((c) => [c.folder, epochOf(c.uidvalidity)] as const));
    const newsEpoch = cursorEpoch.get(NEWS_FOLDER);
    if (newsEpoch === undefined || !newsEpoch.known) return { ...out, skipped: "no_news_cursor" };
    const legacy = LEGACY_NEWS_FOLDER;
    const picked = await legacyNewsCandidates(this.db, accountId, mailboxId, opts.limit + 1);
    out.more = picked.length > opts.limit;
    const ids = picked.slice(0, opts.limit).map((r) => r.id);
    out.examined = ids.length;
    if (ids.length === 0) return out;

    const rows = await this.db.select({
      id: messages.id, loc: messages.nativeLocator, deletedAt: messages.deletedAt, missingAt: messages.serverMissingAt,
    }).from(messages).where(and(eq(messages.accountId, accountId), inArray(messages.id, ids)));
    const instances = await this.db.select({
      id: messageInstances.id, messageId: messageInstances.messageId, folder: messageInstances.folder,
      uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
      isPrimary: messageInstances.isPrimary, firstSeenAt: messageInstances.firstSeenAt,
    }).from(messageInstances).where(and(eq(messageInstances.mailboxId, mailboxId), inArray(messageInstances.messageId, ids)));
    const states = await this.db.select({
      messageId: folderState.messageId, desired: folderState.desiredFolder, observed: folderState.observedFolder,
      status: folderState.reconcileStatus, conflict: folderState.conflict,
    }).from(folderState).where(inArray(folderState.messageId, ids));
    const stateOf = new Map(states.map((s) => [s.messageId, s] as const));
    const now = new Date();
    const changes: ChangeInput[] = [];
    const byAge = (a: { firstSeenAt: Date; uid: number }, b: { firstSeenAt: Date; uid: number }) =>
      (a.firstSeenAt.getTime() - b.firstSeenAt.getTime()) || (a.uid - b.uid);

    for (const m of rows) {
      const mine = instances.filter((i) => i.messageId === m.id);
      const liveNews = mine.filter((i) => i.folder === NEWS_FOLDER && sameEpoch(epochOf(i.uidvalidity), newsEpoch));
      const stale = mine.filter((i) => i.folder === legacy
        || (i.folder === NEWS_FOLDER && !sameEpoch(epochOf(i.uidvalidity), newsEpoch)));
      const kept = mine.filter((i) => !stale.includes(i));
      const isLive = (i: (typeof mine)[number]): boolean => {
        const e = cursorEpoch.get(i.folder);
        return e === undefined || sameEpoch(epochOf(i.uidvalidity), e);
      };
      const wasPrimary = mine.find((i) => i.isPrimary) ?? null;
      const choice = (wasPrimary !== null && kept.includes(wasPrimary) && isLive(wasPrimary))
        ? wasPrimary
        : ([...liveNews].sort(byAge)[0] ?? [...kept.filter(isLive)].sort(byAge)[0] ?? null);

      if (stale.length > 0) {
        await this.db.delete(messageInstances).where(inArray(messageInstances.id, stale.map((i) => i.id)));
        out.forgotten += stale.length;
      }
      const loc = (m.loc as NativeLocator | null) ?? null;
      const asLocator = (i: (typeof mine)[number]): NativeLocator =>
        ({ folder: i.folder, ref: `${String(i.uidvalidity)}:${i.uid}` });
      let next: NativeLocator | null = loc;
      if (choice !== null) {
        if (!choice.isPrimary) {
          // The partial unique admits one primary: the old one goes first, unless it was stale above.
          if (wasPrimary !== null && kept.includes(wasPrimary)) {
            await this.db.update(messageInstances).set({ isPrimary: false }).where(eq(messageInstances.id, wasPrimary.id));
          }
          await this.db.update(messageInstances).set({ isPrimary: true, lastSeenAt: now })
            .where(eq(messageInstances.id, choice.id));
        }
        next = asLocator(choice);
      } else if (wasPrimary !== null && kept.includes(wasPrimary)) {
        // No live copy, and the primary is another folder's residue: the locator stays its mirror.
        next = asLocator(wasPrimary);
      } else if (loc !== null && loc.folder === legacy) {
        // No live copy: the locator keeps its ref, under the one spelling.
        next = { folder: NEWS_FOLDER, ref: loc.ref };
      }
      const moved = next !== null && (loc === null || next.folder !== loc.folder || next.ref !== loc.ref);
      if (moved) {
        await this.db.update(messages).set({ nativeLocator: next, updatedAt: now }).where(eq(messages.id, m.id));
        if (choice !== null) out.repointed++;
      }
      // Only a letter the server once held (a locator on record), as the reaper reads it.
      const marking = choice === null && loc !== null && m.deletedAt === null && m.missingAt === null;
      if (marking) {
        await this.db.update(messages).set({ serverMissingAt: now, updatedAt: now }).where(eq(messages.id, m.id));
        out.missing.push(m.id);
      }

      const st = stateOf.get(m.id);
      let stateWritten = false;
      if (st !== undefined) {
        const desired = canonicalDestination(st.desired);
        const observed = canonicalDestination(st.observed);
        const respelled = desired !== st.desired || observed !== st.observed;
        // `kept` is what the message has left: one copy is no conflict, whatever a re-read said.
        const clearConflict = st.conflict && kept.length <= 1;
        const rearm = moved && choice !== null && st.status === "pending";
        if (respelled || clearConflict || rearm) {
          // CONDITIONAL on the pair this chunk read: a press since owns `desired_folder`, and a
          // re-spelt copy of the older desire may not be written over it. A miss waits a visit.
          const written = await this.db.update(folderState).set({
            desiredFolder: desired, observedFolder: observed,
            ...(clearConflict ? { conflict: false } : {}),
            // The refusals were earned against a locator the server no longer resolves.
            ...(rearm ? { attempts: 0, nextAttemptAt: null, lastErrorClass: null } : {}),
          }).where(and(
            eq(folderState.messageId, m.id),
            eq(folderState.desiredFolder, st.desired), eq(folderState.observedFolder, st.observed),
          )).returning({ id: folderState.messageId });
          stateWritten = written.length > 0;
          if (respelled && stateWritten) out.spellings++;
        }
      }
      if (moved || marking || stateWritten || stale.length > 0) {
        changes.push({ accountId, entityType: "message", entityId: m.id, op: "update", meta: null });
      }
    }
    await recordChangesTx(this.db as LedgerTx, changes);
    return out;
  }

  /** See {@link WorkerRepo.instanceAtEpoch}. One read of at most one row. */
  async instanceAtEpoch(messageId: string, folders: readonly string[], uidValidity: string): Promise<NativeLocator | null> {
    const epoch = epochOf(uidValidity);
    if (!epoch.known || folders.length === 0) return null;
    const [row] = await this.db.select({
      folder: messageInstances.folder, uidvalidity: messageInstances.uidvalidity, uid: messageInstances.uid,
    }).from(messageInstances).where(and(
      eq(messageInstances.messageId, messageId),
      inArray(messageInstances.folder, [...folders]),
      eq(messageInstances.uidvalidity, BigInt(epoch.value)),
    )).orderBy(desc(messageInstances.isPrimary), asc(messageInstances.firstSeenAt), asc(messageInstances.uid)).limit(1);
    return row ? { folder: row.folder, ref: `${String(row.uidvalidity)}:${row.uid}` } : null;
  }

  /** See {@link RepoPort.clearServerMissing}: a no-op on an unmarked row. */
  async clearServerMissing(accountId: string, messageId: string): Promise<boolean> {
    const cleared = await this.db.update(messages).set({ serverMissingAt: null, updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), eq(messages.accountId, accountId), isNotNull(messages.serverMissingAt)))
      .returning({ id: messages.id });
    return cleared.length > 0;
  }

  async failFolderOp(op: Pick<FolderOpRow, "id" | "accountId" | "folderId">, error: string): Promise<void> {
    await this.db.update(folderOps).set({ status: "failed", error, updatedAt: new Date() })
      .where(eq(folderOps.id, op.id));
    await this.recordChange({
      accountId: op.accountId, entityType: "folder", entityId: op.folderId, op: "update", meta: null,
    });
  }

  async deferFolderOp(opId: string, attempts: number): Promise<void> {
    await this.db.update(folderOps).set({ attempts, updatedAt: new Date() })
      .where(eq(folderOps.id, opId));
  }

  async listPendingJunkRescues(mailboxId: string, limit?: number): Promise<PendingJunkRescue[]> {
    const base = this.db.select({
      id: junkRescues.id, accountId: junkRescues.accountId, mailboxId: junkRescues.mailboxId,
      folder: junkRescues.folder, uidvalidity: junkRescues.uidvalidity, uid: junkRescues.uid,
      attempts: junkRescues.attempts,
      // One more column on a join this select has to make anyway — never a second query, which
      // would spend the round trip it exists to save (`listPendingFolderStates`' rule).
      foldersDisabledAt: mailboxes.foldersDisabledAt,
    }).from(junkRescues).innerJoin(mailboxes, eq(mailboxes.id, junkRescues.mailboxId))
      .where(and(
        eq(junkRescues.mailboxId, mailboxId), eq(junkRescues.status, "pending"),
        dueNow(junkRescues.nextAttemptAt),
      ))
      // ORDERED WHETHER OR NOT IT IS LIMITED, on the filing queue's rule: a LIMIT over physical
      // row order is a queue that can starve, and the ordering costs nothing unlimited. By the
      // PRESS, so the oldest command a person is still waiting on goes first.
      .orderBy(asc(junkRescues.requestedAt), asc(junkRescues.id));
    const rows = await (limit != null ? base.limit(limit) : base);
    return rows.map((r) => ({
      id: r.id, accountId: r.accountId, mailboxId: r.mailboxId, folder: r.folder,
      // `String(bigint)` and never a Number: a UIDVALIDITY above 2^53 would come back one or two
      // away from the epoch the guard compares against, which is a stranger moved to the inbox.
      uidValidity: r.uidvalidity != null ? String(r.uidvalidity) : "0",
      uid: r.uid, attempts: r.attempts,
      foldersOff: r.foldersDisabledAt !== null,
    }));
  }

  async resolveJunkRescue(id: string): Promise<void> {
    await this.db.delete(junkRescues).where(eq(junkRescues.id, id));
  }

  async deferJunkRescue(
    id: string, attempts: number, nextAttemptAt: Date, errorClass: FilingRefusalClass,
  ): Promise<void> {
    await this.db.update(junkRescues)
      .set({ attempts, nextAttemptAt, lastErrorClass: errorClass, updatedAt: new Date() })
      .where(eq(junkRescues.id, id));
  }

  async refuseJunkRescue(
    id: string, attempts: number, errorClass: FilingRefusalClass,
  ): Promise<void> {
    // The schedule is CLEARED with the terminal status: a refused row is not due at any instant,
    // and a stale `next_attempt_at` beside it would read as a retry somebody is waiting for.
    await this.db.update(junkRescues)
      .set({
        status: "refused", attempts, nextAttemptAt: null,
        lastErrorClass: errorClass, updatedAt: new Date(),
      })
      .where(eq(junkRescues.id, id));
  }

  /**
   * This reads `message_instances`, and that terminates the re-fetch loop. Built from
   * `messages.native_locator` it named one locator per logical message, so every locator the
   * pipeline declined to make primary was re-enumerated, re-fetched and re-classified every cycle
   * for ever. `own_copy` escaped by accident behind the Sent UID watermark; INBOX has no
   * watermark, and `external_copy` declines there — the second delivery of a forged message would
   * have its body re-fetched on every poll. The epoch is a column now, an indexable `bigint`;
   * `buildCursor` still drops epoch-0 entries. `messages.message_id_header` stays a property of
   * the logical message — `correlateMoves` pairs on it.
   */
  async listPriorKnownLocators(mailboxId: string, folder: string, epoch: string, after: string, limit: number) {
    const afterEpoch = BigInt(parseUidValidity(after));
    const afterUid = parseUid(after);
    const current = BigInt(epoch);
    const rows = await this.db.select({
      uid: messageInstances.uid, uidValidity: messageInstances.uidvalidity,
      messageId: sql<string | null>`case when length(${messages.messageIdHeader}) <= 1024 then ${messages.messageIdHeader} end`,
      hasCurrentCopy: sql<boolean>`exists (
        select 1 from ${messageInstances} as current_instance
        where current_instance.mailbox_id = ${messageInstances.mailboxId}
          and current_instance.message_id = ${messageInstances.messageId}
          and current_instance.folder = ${messageInstances.folder}
          and current_instance.uidvalidity = ${sql.param(current, messageInstances.uidvalidity)}
      )`,
    }).from(messageInstances)
      .innerJoin(messages, eq(messages.id, messageInstances.messageId))
      .where(and(eq(messageInstances.mailboxId, mailboxId), eq(messageInstances.folder, folder),
        sql`${messageInstances.uidvalidity} <> ${sql.param(current, messageInstances.uidvalidity)}`,
        sql`(${messageInstances.uidvalidity}, ${messageInstances.uid}) > (${sql.param(afterEpoch, messageInstances.uidvalidity)}, ${afterUid})`))
      .orderBy(asc(messageInstances.uidvalidity), asc(messageInstances.uid)).limit(limit);
    return rows.map((r) => ({ ...r, uidValidity: String(r.uidValidity), hasCurrentCopy: Boolean(r.hasCurrentCopy) }));
  }

  async listKnownLocatorsWithin(mailboxId: string, limit: number): Promise<KnownLocator[] | null> {
    const rows = await this.listKnownLocators(mailboxId, limit + 1);
    return rows.length <= limit ? rows : null;
  }

  async listKnownLocatorRange(
    mailboxId: string, folder: string, epoch: string, from: number, through: number, limit: number,
  ): Promise<KnownLocator[]> {
    if (through < from) return [];
    // An uncorrelated lookup shares the range's snapshot, including a newly recorded Sent folder.
    const sent = sql`(select ${mailboxes.sentFolder} from ${mailboxes} where ${mailboxes.id} = ${mailboxId})`;
    return knownLocatorPage(this.db, mailboxId, sent, [
      eq(messageInstances.folder, folder),
      eq(messageInstances.uidvalidity, BigInt(epoch)),
      gte(messageInstances.uid, from), lte(messageInstances.uid, through),
    ], limit, true, this.d.name === "pg");
  }

  async countKnownLocators(mailboxId: string): Promise<Array<{ folder: string; uidValidity: string; letters: number }>> {
    const uidValidity = sql<string>`cast(${messageInstances.uidvalidity} as text)`;
    const letters = sql<number>`count(*)`.mapWith(Number);
    // The locator's unique index answers this alone; one more column would read every row for it.
    const all = await this.db.select({ folder: messageInstances.folder, uidValidity, letters })
      .from(messageInstances).where(eq(messageInstances.mailboxId, mailboxId))
      .groupBy(messageInstances.folder, messageInstances.uidvalidity);
    // The known set's one exclusion, asked of the only rows it can name: second copies in INBOX.
    const sent = sql`(select ${mailboxes.sentFolder} from ${mailboxes} where ${mailboxes.id} = ${mailboxId})`;
    const left = new Map((await this.db.select({ uidValidity, letters })
      .from(messageInstances).innerJoin(messages, eq(messages.id, messageInstances.messageId))
      .where(and(eq(messageInstances.mailboxId, mailboxId), inboxCopyOfSentRow(sent, true)))
      .groupBy(messageInstances.uidvalidity)).map((row) => [row.uidValidity, row.letters]));
    return all.map((row) => (row.folder === "INBOX" ? { ...row, letters: row.letters - (left.get(row.uidValidity) ?? 0) } : row));
  }

  async listKnownLocators(mailboxId: string, maxRows = Number.POSITIVE_INFINITY): Promise<KnownLocator[]> {
    const out: KnownLocator[] = [];
    const recordedSent = await recordedSentForLocators(this.db, mailboxId);
    // Below every stored key, so every page is one statement text (`pglite-plans.ts` pins it).
    let after: { folder: string; uidvalidity: bigint; uid: number } = { folder: "", uidvalidity: -1n, uid: -1 };
    for (;;) {
      const limit = Math.min(KNOWN_LOCATOR_PAGE_ROWS, maxRows - out.length);
      if (limit <= 0) return out;
      const rows = await knownLocatorPage(this.db, mailboxId, recordedSent, [
        // The locator's unique key, so a page edge can neither skip nor repeat a row.
        sql`(${messageInstances.folder}, ${messageInstances.uidvalidity}, ${messageInstances.uid}) > (${
          sql.param(after.folder, messageInstances.folder)}, ${sql.param(after.uidvalidity, messageInstances.uidvalidity)}, ${
          sql.param(after.uid, messageInstances.uid)})`,
      ], limit, Number.isFinite(maxRows));
      for (const row of rows) out.push(row);
      if (rows.length < limit || out.length >= maxRows) return out;
      const last = rows[rows.length - 1]!;
      after = { folder: last.folder, uidvalidity: BigInt(last.uidValidity), uid: last.uid };
      // A macrotask, not `setImmediate`: the phone's is a microtask shim and gives no turn.
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }

  /**
   * The reconcile polls' mailbox bound, beside the account bound that is mail 0181's index range
   * (`folderQueueOf`, `flagQueueOf`). On the device store, which keeps no statistics, the plain term
   * makes SQLite walk every message of the mailbox; the unary `+` leaves it no index, so the read
   * starts from the account's pending rows instead.
   */
  private pendingQueueMailbox(mailboxId: string): SQL {
    return this.d.name === "sqlite" ? sql`+${messages.mailboxId} = ${mailboxId}` : eq(messages.mailboxId, mailboxId);
  }

  async listPendingFolderStates(mailboxId: string, limit?: number, only?: readonly string[]): Promise<PendingFolderState[]> {
    const base = this.db.select({
      messageId: folderState.messageId, desiredFolder: folderState.desiredFolder, observedFolder: folderState.observedFolder,
      lastSetBy: folderState.lastSetBy, nativeLocator: messages.nativeLocator,
      attempts: folderState.attempts,
      // One more column on the join this select already makes — never a second query, which
      // would spend the round trip it exists to save.
      deletedAt: messages.deletedAt,
      serverMissingAt: messages.serverMissingAt,
      trashedFrom: folderState.trashedFrom,
    }).from(folderState).innerJoin(messages, eq(messages.id, folderState.messageId))
      .where(and(
        // The mailbox's account, then a literal as mail 0181's partial index spells it, so even a
        // generic plan reads that index at this account and never another account's queue.
        folderQueueOf(mailboxId), this.pendingQueueMailbox(mailboxId), sql`${folderState.reconcileStatus} = 'pending'`,
        dueNow(folderState.nextAttemptAt),
        only === undefined ? undefined : inArray(folderState.messageId, [...only]),
      ))
      // ORDERED WHETHER OR NOT IT IS LIMITED — see the port's doc. A LIMIT over physical row
      // order is a queue that can starve, and the ordering costs nothing on the unbounded call.
      .orderBy(asc(folderState.updatedAt), asc(folderState.messageId));
    const rows = await (limit != null ? base.limit(limit) : base);
    return rows.map((r) => ({
      messageId: r.messageId, desiredFolder: r.desiredFolder, observedFolder: r.observedFolder,
      lastSetBy: r.lastSetBy as FolderAttribution, nativeLocator: (r.nativeLocator as NativeLocator | null) ?? null,
      attempts: r.attempts,
      deletedAt: r.deletedAt,
      serverMissing: r.serverMissingAt !== null,
      trashedFrom: r.trashedFrom,
    }));
  }

  async listPendingFlagStates(
    mailboxId: string, limit?: number, excludedFolders: readonly string[] = [],
  ): Promise<PendingFlagState[]> {
    const base = this.db.select({
      messageId: flagState.messageId, desiredSeen: flagState.desiredSeen, observedSeen: flagState.observedSeen,
      lastSetBy: flagState.lastSetBy, nativeLocator: messages.nativeLocator,
      attempts: flagState.attempts,
    }).from(flagState).innerJoin(messages, eq(messages.id, flagState.messageId))
      .where(and(
        flagQueueOf(mailboxId), this.pendingQueueMailbox(mailboxId), sql`${flagState.reconcileStatus} = 'pending'`,
        dueNow(flagState.nextAttemptAt),
        excludedFolders.length === 0 ? undefined
          : notInArray(sql`coalesce(${messages.nativeLocator}->>'folder', '')`, [...excludedFolders]),
      ))
      // ORDERED WHETHER OR NOT IT IS LIMITED, and for the folder queue's reason: a LIMIT over
      // physical row order is a queue that can starve, and the ordering costs nothing unlimited.
      .orderBy(asc(flagState.updatedAt), asc(flagState.messageId));
    const rows = await (limit != null ? base.limit(limit) : base);
    return rows.map((r) => ({
      messageId: r.messageId, desiredSeen: r.desiredSeen, observedSeen: r.observedSeen,
      lastSetBy: r.lastSetBy as FolderAttribution, nativeLocator: (r.nativeLocator as NativeLocator | null) ?? null,
      attempts: r.attempts,
    }));
  }

  async deferFolderReconcile(
    messageId: string,
    next: { attempts: number; nextAttemptAt: Date; errorClass: FilingRefusalClass },
  ): Promise<void> {
    // THREE COLUMNS AND NO OTHERS — see the port's doc for why each omission matters, `updated_at`
    // most of all: it is this row's place in the oldest-first queue, and a refusal is not a
    // re-filing. The class is the third and it moves with the pair, never on its own.
    await this.db.update(folderState)
      .set({
        attempts: next.attempts,
        nextAttemptAt: next.nextAttemptAt,
        lastErrorClass: next.errorClass,
      })
      .where(eq(folderState.messageId, messageId));
  }

  async deferFlagReconcile(
    messageId: string, next: { attempts: number; nextAttemptAt: Date },
  ): Promise<void> {
    await this.db.update(flagState)
      .set({ attempts: next.attempts, nextAttemptAt: next.nextAttemptAt })
      .where(eq(flagState.messageId, messageId));
  }

  /**
   * Locate the message at `locator` inside this mailbox and adopt the server's `\Seen`. The
   * lookup is on the jsonb locator because there is no UID column — `messages.native_locator` is
   * the only record of where a message sits, and `listKnownLocators` reads it the same way; flag
   * changes arrive only on the CONDSTORE fast path, so this is a bounded per-cycle cost. The
   * mailbox scoping is the account-isolation boundary: a `(folder, uid)` pair repeats across
   * every mailbox on the planet, and without `mailbox_id` one account's IMAP server could dictate
   * another account's read state.
   */
  async applyExternalFlag(
    mailboxId: string, locator: NativeLocator, seen: boolean,
  ): Promise<ExternalFlagOutcome | null> {
    const [row] = await this.db.select({
      id: messages.id,
      unread: messages.unread,
      desiredSeen: flagState.desiredSeen,
      observedSeen: flagState.observedSeen,
      lastSetBy: flagState.lastSetBy,
      conflict: flagState.conflict,
    }).from(messages)
      .leftJoin(flagState, eq(flagState.messageId, messages.id))
      .where(and(
        eq(messages.mailboxId, mailboxId),
        sql`${messages.nativeLocator}->>'folder' = ${locator.folder}`,
        sql`${messages.nativeLocator}->>'ref' = ${locator.ref}`,
      )).limit(1);
    if (!row) return null;

    // OUR STORE's answer was lost, so this report is the server's flag: record it, keep the intent.
    if (row.lastSetBy === "us" && row.desiredSeen != null && row.conflict === true) {
      await this.completeFlagState(row.id, {
        expectDesiredSeen: row.desiredSeen, observedSeen: seen, lastSetBy: "us", physicalObservation: true,
      });
      return { messageId: row.id, applied: false, changed: false };
    }

    // OUR write is still in flight → the user's intent outranks the stale value the server is
    // still reporting. Leave everything; the reconcile pass below this one will push it.
    const ourWritePending =
      row.lastSetBy === "us" && row.desiredSeen != null && row.desiredSeen !== row.observedSeen;
    if (ourWritePending) return { messageId: row.id, applied: false, changed: false };

    const changed = row.unread !== !seen;
    if (changed) {
      /**
       * This branch adopts a `\Seen` the server reports — someone read the message in another
       * client. IMAP carries the flag, not when it was set, so the stamp is when we first saw it,
       * which can lag the real reading by a sync cycle. Accepted, because the alternative errs
       * worse: leaving the column NULL files mail read minutes ago in another client below
       * everything read here, under the rule that unstamped rows sort last. Within one sync cycle
       * the two orderings agree.
       */
      await this.db.update(messages)
        // A `\Seen` set elsewhere never places a row; one taken away clears the open read.
        .set({ unread: !seen, lastReadAt: seen ? new Date() : null, updatedAt: new Date(), ...(seen ? {} : { openReadAt: null }) })
        .where(eq(messages.id, row.id));
    }
    // The flag row is written either way: an unchanged value still RECORDS that the server has
    // been observed at `seen`, which is what a later user-wins decision reads.
    await this.upsertFlagState(row.id, { desiredSeen: seen, observedSeen: seen, lastSetBy: "external" });
    return { messageId: row.id, applied: true, changed };
  }
}

export function makeDrizzleRepo(db: Db): DrizzleRepo {
  return new DrizzleRepo(db);
}


/**
 * THE ATTACH'S DISCOVERY, WRITTEN DOWN — the one write both attach paths make (the hosted
 * worker's and the local engine's). Junk and Trash from `findSpecialFolders`; Sent as the scan
 * watches it, `watchedSentFolder ?? sentFolder` (mail 0132). `false` when the adapter or the repo
 * cannot say, leaving the row as it stood; an adapter's throw is the caller's to log.
 */
export async function recordSpecialFolders(
  adapter: Pick<MailboxAdapter, "findSpecialFolders" | "capabilities">,
  repo: Pick<WorkerRepo, "setMailboxSpecialFolders">,
  mailboxId: string,
): Promise<boolean> {
  if (typeof adapter.findSpecialFolders !== "function" || typeof repo.setMailboxSpecialFolders !== "function") {
    return false;
  }
  const found = await adapter.findSpecialFolders();
  const caps = typeof adapter.capabilities === "function" ? await adapter.capabilities() : null;
  const sentFolder = resolvedSentOf(caps);
  await repo.setMailboxSpecialFolders(mailboxId, { junkFolder: found.junk, trashFolder: found.trash, sentFolder });
  recordedSent.set(adapter, sentFolder);
  recordedTrash.set(adapter, { trash: found.trash, askedAt: Date.now() });
  return true;
}

/** The Sent path the adapter resolved, as the scan watches it (mail 0132). */
function resolvedSentOf(
  caps: { watchedSentFolder?: string | null; sentFolder?: string | null } | null | undefined,
): string | null {
  return caps?.watchedSentFolder ?? caps?.sentFolder ?? null;
}

/** What this adapter's store last holds for Sent, as written here; absent until a write. */
const recordedSent = new WeakMap<object, string | null>();

/**
 * A SENT FOLDER THAT APPEARED AFTER THE ATTACH, written down: the adapter's own answer (the one
 * decision the send files by), filled only where the column is still empty. One statement per newly
 * resolved folder per adapter; a throw remembers nothing, so the next cycle asks again.
 */
export async function recordAppearedSentFolder(
  adapter: Pick<MailboxAdapter, "capabilities">,
  repo: Pick<WorkerRepo, "fillMailboxSentFolder">,
  accountId: string,
  mailboxId: string,
): Promise<void> {
  if (typeof adapter.capabilities !== "function" || typeof repo.fillMailboxSentFolder !== "function") return;
  const sent = resolvedSentOf(await adapter.capabilities());
  if (sent === null || recordedSent.get(adapter) === sent) return;
  await repo.fillMailboxSentFolder(accountId, mailboxId, sent);
  recordedSent.set(adapter, sent);
}

/** What is known of this adapter's Trash: the folder once written down, else when it was last asked for. */
const recordedTrash = new WeakMap<object, { trash: string | null; askedAt: number }>();
/** A mailbox without a Trash folder is asked for one again no sooner than this. */
const TRASH_ASK_EVERY_MS = 10 * 60_000;

/**
 * A TRASH FOLDER THAT APPEARED AFTER THE ATTACH, written down from the same discovery the attach uses, only where the
 * column is still empty. While there is none the server is asked every ten minutes, an ask it refused included.
 */
export async function recordAppearedTrashFolder(
  adapter: Pick<MailboxAdapter, "findSpecialFolders">,
  repo: Pick<WorkerRepo, "fillMailboxTrashFolder">,
  accountId: string,
  mailboxId: string,
): Promise<void> {
  if (typeof adapter.findSpecialFolders !== "function" || typeof repo.fillMailboxTrashFolder !== "function") return;
  const seen = recordedTrash.get(adapter);
  if (seen !== undefined && (seen.trash !== null || Date.now() - seen.askedAt < TRASH_ASK_EVERY_MS)) return;
  recordedTrash.set(adapter, { trash: null, askedAt: Date.now() });
  const { trash } = await adapter.findSpecialFolders();
  if (trash === null) return;
  await repo.fillMailboxTrashFolder(accountId, mailboxId, trash);
  recordedTrash.set(adapter, { trash, askedAt: Date.now() });
}

/**
 * WHAT THE LAST ATTACH WROTE DOWN, for the next dial's `ImapConfig.storedFolders` — the second
 * step of the role precedence (`folder-roles.ts`), so a role never moves because a name table did.
 * `undefined` when the repo cannot say. A read that fails THROWS: dialling on without it could
 * move a role and `recordSpecialFolders` would then write the move down.
 */
export async function storedFoldersOf(
  repo: Pick<WorkerRepo, "getMailboxSpecialFolders">, mailboxId: string,
): Promise<ImapConfig["storedFolders"]> {
  if (typeof repo.getMailboxSpecialFolders !== "function") return undefined;
  const f = await repo.getMailboxSpecialFolders(mailboxId);
  return { sent: f.sentFolder ?? null, junk: f.junkFolder, trash: f.trashFolder };
}

/**
 * The authserv-ids a mailbox's own provider signs `Authentication-Results` with, resolved from
 * the IMAP host on its credential row. The one sanctioned bridge from a mailbox id to
 * `authserv-ids.ts#providerAuthservIds` for consumers holding a database handle but not the live
 * config — the unsubscribe service and the three re-derivation passes; seams that hold the config
 * call `providerAuthservIds(host)` on the host they dial, so the two paths cannot disagree.
 * `meta` is the credential row's non-secret half; `secret_enc` is never selected. No `imap` row
 * or no host resolves to the empty set: verdicts stay `"unavailable"` and nothing is demoted.
 */
export async function mailboxProviderAuthservIds(
  db: Db, mailboxId: string,
): Promise<ReadonlySet<string>> {
  const [row] = await db.select({ meta: mailboxCredentials.meta })
    .from(mailboxCredentials)
    .where(and(
      eq(mailboxCredentials.mailboxId, mailboxId),
      eq(mailboxCredentials.transport, "imap"),
    ))
    .limit(1);
  const meta = row?.meta as { host?: unknown } | null | undefined;
  return providerAuthservIds(typeof meta?.host === "string" ? meta.host : null);
}

function headerArray(value: unknown): unknown {
  // SQLite's JSON projection returns serialized arrays, while Postgres decodes them.
  if (typeof value !== "string" || !value.startsWith("[")) return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * A read letter in a live mail folder is evidence of interest in this sender. `other` excludes the
 * letter being judged, by id and never by ingest time: the first sync of a new mailbox can store
 * years of a sender's mail after the letter being judged, or in the same instant.
 */
function priorReadLetter(accountId: string, sender: SQL, other?: SQL): SQL<boolean> {
  return priorReadLetterWhere(accountId, sql`lower(campaign_history.from_address) = ${sender}`, other);
}

/**
 * The same evidence for any address at the sender's domain (first-`@` domain, the indexed
 * `messages_account_from_domain_idx` spelling): a company whose mail the person reads is no stranger
 * when a colleague writes from a new address. The caller keeps it to custom domains, never a shared
 * mail provider's.
 */
function priorReadLetterAtDomain(accountId: string, d: ReturnType<typeof dialect>, address: SQL, other: SQL): SQL<boolean> {
  return priorReadLetterWhere(accountId, sql`${d.domainOf(sql`campaign_history.from_address`)} = ${d.domainOf(address)}`, other);
}

function readHistorySql(): SQL {
  return sql`(campaign_history.unread = false or campaign_history.open_read_at is not null)
      and campaign_history.deleted_at is null
      and prior_folder.desired_folder not in ('ohmail/Quarantine', 'Trash')
      and prior_folder.desired_folder is distinct from campaign_mailbox.trash_folder
      and prior_folder.desired_folder is distinct from campaign_mailbox.junk_folder
      and prior_folder.observed_folder is distinct from campaign_mailbox.junk_folder
      and prior_folder.observed_folder is distinct from campaign_mailbox.trash_folder`;
}

function priorReadLetterWhere(accountId: string, match: SQL, other?: SQL): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${messages} campaign_history
    join ${folderState} prior_folder on prior_folder.message_id = campaign_history.id
    join ${mailboxes} campaign_mailbox on campaign_mailbox.id = campaign_history.mailbox_id
    where campaign_history.account_id = ${accountId}
      and ${match}
      and ${readHistorySql()}
      ${other === undefined ? sql`` : sql`and campaign_history.id <> ${other}`}
  )`;
}

/** Volume alone says nothing about whether the person kept any of the mail. */
const SENDER_HISTORY_LIMIT = 200;
const DOMAIN_HISTORY_LIMIT = 64;

function protectedHistory(accountId: string, match: SQL, sender: boolean): SQL<boolean | null> {
  // A busy domain can span many unrelated senders. Only the non-bulk check uses this shorter range.
  const limit = sender ? SENDER_HISTORY_LIMIT : DOMAIN_HISTORY_LIMIT;
  const range = sql`campaign_history.account_id = ${accountId} and campaign_history.id <> ${messages.id} and ${match}`;
  return sql<boolean | null>`case when exists (
    select 1 from ${messages} campaign_history where ${range} limit 1 offset ${limit}
  ) then null else exists (
    select 1 from ${messages} campaign_history
    join ${folderState} prior_folder on prior_folder.message_id = campaign_history.id
    ${sender ? sql`join ${mailboxes} campaign_mailbox on campaign_mailbox.id = campaign_history.mailbox_id` : sql``}
    where ${range} and campaign_history.deleted_at is null and ${keptHistorySql(sender, sql`campaign_history`)}
  ) end`;
}

/** Only overflowing ranges need ordering. Exclude the judged letter before taking the limit. */
function recentKeptHistory(accountId: string, match: SQL, sender: boolean): SQL<boolean> {
  const limit = sender ? SENDER_HISTORY_LIMIT : DOMAIN_HISTORY_LIMIT;
  return sql<boolean>`exists (
    select 1 from (
      select id, mailbox_id, deleted_at, open_read_at from ${messages} campaign_history
      where campaign_history.account_id = ${accountId} and campaign_history.id <> messages.id and ${match}
      order by coalesce(campaign_history.date, campaign_history.created_at) desc, campaign_history.id desc
      limit ${limit}
    ) recent
    join ${folderState} prior_folder on prior_folder.message_id = recent.id
    ${sender ? sql`join ${mailboxes} campaign_mailbox on campaign_mailbox.id = recent.mailbox_id` : sql``}
    where recent.deleted_at is null and ${keptHistorySql(sender, sql`recent`)}
  )`;
}

/** ohmail sorts imported mail into News by itself, so a letter there counts once the person opened or placed it. */
function keptHistorySql(sender: boolean, letter: SQL): SQL {
  return sender ? sql`(prior_folder.desired_folder = 'ohmail/Receipts'
    or (prior_folder.desired_folder = 'ohmail/News' and (${letter}.open_read_at is not null or prior_folder.decided_at is not null))
    or ${ownFolderSql(sql`prior_folder.desired_folder`, sql`campaign_mailbox`)})`
    : sql`prior_folder.desired_folder = 'INBOX'`;
}

/** A path whose last part is one of these names, whichever separator the server uses. */
function folderNamed(folder: SQL, names: readonly string[]): SQL {
  const leaf = sql`'/' || replace(lower(${folder}), '.', '/')`;
  return sql.join(names.map(name => sql`${leaf} like ${"%/" + name}`), sql` or `);
}

/** The inbox or a folder of the person's own: none of ohmail's, no junk, trash, drafts or sent. */
function ownFolderSql(folder: SQL, box: SQL): SQL {
  return sql`(
    lower(${folder}) not like 'ohmail/%'
    and not (${folderNamed(folder, ["promotions", "junk", "spam", "trash", "drafts", "sent", "werbung", "papierkorb"])})
    and ${folder} is distinct from ${box}.junk_folder
    and ${folder} is distinct from ${box}.trash_folder
    and ${folder} is distinct from ${box}.sent_folder
  )`;
}

/** Where a person keeps mail: the Ohbox, News, Receipts or a folder of their own that is not a trash by its name. */
export function keptPlaceSql(folder: SQL, box: SQL): SQL {
  return sql`(${folder} in ('ohmail/News', 'ohmail/Receipts') or (${ownFolderSql(folder, box)}
    and not (${folderNamed(folder, COMMON_TRASH_NAMES)})))`;
}

// The lock is installed before service startup. Only a role subject to it needs
// grouped reads. Self-hosted pools still bind accounts but can seek the indexes.
const historyPolicies = new WeakMap<object, boolean>();
async function groupScreeningHistory(db: Tx, accountId: string): Promise<boolean> {
  if (!onServerPool(db) || bindingOf(db)?.account !== accountId) return false;
  const pool = poolKeyOf(db);
  const known = historyPolicies.get(pool);
  if (known !== undefined) return known;
  const [policy] = await dialect(db).exec(db, sql`select pg_catalog.row_security_active('public.messages')`);
  const active = policy?.[0] === true;
  historyPolicies.set(pool, active);
  return active;
}

/**
 * Row security can turn each expression-index probe into a walk of the account.
 * Group the requested senders and domains in one pass. Keep one extra id
 * so each letter can exclude itself before taking the newest others.
 */
function pageHistory(d: Dialect, accountId: string, ids: readonly string[], view?: SQL): SQL {
  const domain = d.domainOf(sql`campaign_history.from_address`);
  // Seek each distinct domain once through the account view. Offset zero keeps
  // the indexed lookup ahead of the joins, even for a page of rare senders.
  const history = view ? pgOnly(sql`
      from (select distinct host from wanted) domains
      cross join lateral (
        select id, from_address, date, created_at, deleted_at, unread, open_read_at from ${view} campaign_history
        where campaign_history.account_id = ${accountId} and ${domain} = domains.host
        offset 0
      ) campaign_history`) : sql`
      from ${messages} campaign_history
      join (select distinct host from wanted) domains on domains.host = ${domain}
      where campaign_history.account_id = ${accountId}`;
  const opened = pgOnly(sql`array(
    select candidate.id
    from unnest(read_ids) candidate(id)
    join ${messages} campaign_history on campaign_history.id = candidate.id
      and campaign_history.account_id = ${accountId}
    join lateral (
      select desired_folder, observed_folder from ${folderState}
      where message_id = candidate.id limit 1
    ) prior_folder on true
    left join ${mailboxes} campaign_mailbox on campaign_mailbox.id = campaign_history.mailbox_id
    where campaign_mailbox.id is not null and ${readHistorySql()}
    limit 2
  )`);
  const kept = (sender: boolean) => pgOnly(sql`exists (
    select 1 from (
      select id from unnest(${sender ? sql`s.recent` : sql`h.recent`}) copies(id)
      where id <> w.id limit ${sender ? SENDER_HISTORY_LIMIT : DOMAIN_HISTORY_LIMIT}
    ) recent
    join ${messages} prior on prior.id = recent.id and prior.account_id = ${accountId}
    join lateral (
      select desired_folder, decided_at from ${folderState} where message_id = recent.id limit 1
    ) prior_folder on true
    ${sender ? sql`join ${mailboxes} campaign_mailbox on campaign_mailbox.id = prior.mailbox_id` : sql``}
    where prior.deleted_at is null and ${keptHistorySql(sender, sql`prior`)}
  )`);
  return pgOnly(sql`(
    with wanted as materialized (
      select id, lower(from_address) as sender, ${d.domainOf(sql`from_address`)} as host from ${messages}
      where account_id = ${accountId} and ${inArray(sql`id`, [...ids])}
    ), history as (
      select campaign_history.id, lower(campaign_history.from_address) as sender, domains.host,
        coalesce(campaign_history.date, campaign_history.created_at) as at_date, campaign_history.deleted_at is null as live,
        (campaign_history.unread = false or campaign_history.open_read_at is not null) as opened
      ${history}
    ), buckets as (
      select by_sender, name,
        (array_agg(id order by at_date desc, id desc))[1:case when by_sender then ${SENDER_HISTORY_LIMIT+1}::int
          else ${DOMAIN_HISTORY_LIMIT+1}::int end] as recent,
        array_agg(id) filter (where live and opened) as read_ids
      from history
      cross join lateral (values (true, sender), (false, host)) parts(by_sender, name)
      where not by_sender or name in (select sender from wanted)
      group by by_sender, name
    ), facts as materialized (
      select by_sender, name, recent, ${opened} as opened from buckets
    ), answers as materialized (
      select w.id,
        ${kept(true)} as has_sender,
        ${kept(false)} as has_domain,
        w.id <> any(s.opened) as read_sender, w.id <> any(h.opened) as read_domain
      from wanted w
      join facts s on s.by_sender and s.name = w.sender
      join facts h on not h.by_sender and h.name = w.host
    )
    select * from answers
  ) page_history`);
}

type ScreeningPage = Awaited<ReturnType<typeof screeningLetters>>["letters"];

/** On an indexed page, look up the local parts before reading placements. A tag or a
 * different spelling of the host can follow the same local part. A dot-insensitive
 * provider has no such fixed prefix, so use the account read in that case. */
function priorSenders(accountId: string, page?: ScreeningPage) {
  const all = sql`${folderState} placement join ${messages} prior on prior.id = placement.message_id`;
  if (!page?.length) return all;
  const locals = new Map<string, string>();
  for (const letter of page) {
    const key = screeningAddress(letter.fromAddress);
    const at = key.lastIndexOf("@");
    if (at < 1 || DOTLESS_HOSTS.has(key.slice(at + 1))) return all;
    const local = key.slice(0, at);
    // Some collations ignore punctuation. Bound by the next letter or digit
    // of the mailbox itself, independently of the following tag and host.
    const stem = local.replace(/[^a-y0-8]+$/u, "");
    if (!stem) return all;
    locals.set(local, stem.slice(0, -1) + String.fromCharCode(stem.charCodeAt(stem.length - 1) + 1));
  }
  const ranges = [...locals].map(([local, end]) => sql`(${local}, ${end})`);
  return pgOnly(sql`(
    select candidate.* from (values ${sql.join(ranges, sql`, `)}) as wanted(local_part, upper_bound)
    cross join lateral (
      select id, account_id, from_address from ${messages}
      where account_id = ${accountId}
        and lower(from_address) >= wanted.local_part and lower(from_address) < wanted.upper_bound
        and split_part(split_part(lower(from_address), '@', 1), '+', 1) = wanted.local_part
        and id <> all(array[${sql.join(page.map(row => sql`${row.id}`),sql`, `)}]::uuid[])
      offset 0
    ) candidate
  ) prior cross join lateral (
    select account_id, auto_filing_undone_at, decided_at, desired_folder from ${folderState}
    where account_id = ${accountId} and message_id = prior.id limit 1
  ) placement`);
}

/** Read the account's decisions once, across every spelling of a waiting sender. */
export async function readScreeningProtection(db: Tx, accountId: string, forFiling = false, page?: ScreeningPage) {
  const d = dialect(db);
  const query = sql`
    select distinct prior.from_address as address,
      case when placement.auto_filing_undone_at is not null then 'returned'
        when placement.decided_at is not null then 'decided' else 'spelling' end as fact
    from ${priorSenders(accountId, page)}
    where placement.account_id = ${accountId} and prior.account_id = ${accountId}
      and (placement.auto_filing_undone_at is not null or placement.decided_at is not null
        ${forFiling ? sql`or placement.desired_folder in ('ohmail/Quarantine', 'ohmail/Screener')` : sql``})
    union all select r.match, case when r.kind = 'domain' then 'domain' else 'admitted' end
      from ${rulesTbl} r where r.account_id = ${accountId} and r.enabled and r.kind in ('sender','domain')
        and r.destination in ('INBOX', 'ohmail/News', 'ohmail/Receipts')
        and (r.admitted_thread_id is null or r.person_decided_at is not null)
    union all select c.address, 'admitted' from ${contactsTbl} c where c.account_id = ${accountId}
    union all select address, 'admitted' from (${listAddressesLetInSql(db, accountId)}) admitted
    union all select address, case when ${mailboxCountsAsOwnSql(mailboxes)} then 'own' else 'historic' end
      from ${mailboxes} where account_id = ${accountId}
  `;
  const rows = page && onServerPool(db) && !inTransactionHandle(db)
    ? await db.transaction(async tx => {
      await d.disableLocalJit(tx);
      return d.exec(tx as unknown as Tx, query);
    }, { accessMode: "read only" })
    : await d.exec(db, query);
  return screeningProtection([...rows, ...(page ?? []).flatMap(row =>
    row.placementFact ? [[row.fromAddress, row.placementFact]] : [])]);
}

/** A Sent copy at any date can veto Spam. It cannot grant consent to admit or teach a rule. */
async function exactSentRecipients(db: Tx, accountId: string, senders: string[], grouped: boolean, view?: SQL): Promise<Set<string>> {
  const wanted = new Set(senders.map(screeningAddress));
  if (!wanted.size) return wanted;
  const d = dialect(db);
  // The exact To/Cc lookup covers every date. No other folder can grant Sent history.
  // Keep the exact spelling too when the sender itself has a tag. Offset zero keeps
  // the indexed recipient probe ahead of the Sent-instance test on Postgres.
  const addresses = new Set([...wanted, ...senders.map(sender => sender.trim().toLowerCase())]);
  const candidates = d.jsonArrayElements(d.castJsonb(sql`${JSON.stringify([...addresses])}`), "screening_recipient");
  const sent = sql`exists (
    select 1 from ${messageInstances} mi join ${mailboxes} mb on mb.id = mi.mailbox_id
    where mb.account_id = ${accountId} and mi.message_id = m.id
      and ${inSentFolderSql(sql`mi.folder`, sql`mb.sent_folder`)}
    limit 1 offset 0
  )`;
  const probe = (on: Tx) => {
    if (grouped && !view) {
      // Row security can prevent the array containment probe using its index. Match the
      // same stored recipient keys in one pass, then verify Sent placement only for hits.
      return on.selectDistinct({ address: sql<string>`m.address` }).from(pgOnly(sql`(
        select copies.id, ${candidates.text} as address
        from (
          select id, unnest(recipient_keys) as recipient from ${messages}
          where account_id = ${accountId}
        ) copies join ${candidates.from}
          on copies.recipient = ${accountId}::text || ':' || lower(${candidates.text})
        offset 0
      ) m`))
        .where(sent);
    }
    return on.select({ address: sql<string>`${candidates.text}`.as("screening_address") })
      .from(candidates.from).where(sql`exists (
        select 1 from ${view ?? messages} m where m.account_id = ${accountId}
          and ${d.search.recipient({ accountId, address: candidates.text })} and ${sent}
        limit 1 offset 0
      )`);
  };
  const exact = onServerPool(db) && !inTransactionHandle(db)
    ? await db.transaction(async (tx) => {
      await d.disableLocalJit(tx);
      return probe(tx as unknown as Tx);
    }, { accessMode: "read only" })
    : await probe(db);
  return new Set(exact.map(row => screeningAddress(row.address)));
}

/**
 * Alternate spellings among the latest Sent recipients, including dots, tags and international hosts.
 * It asks nothing of the letters being judged, so it starts beside their own read; the caller keeps
 * only the senders that still need a Sent veto.
 */
async function recentSentAliases(db: Tx, accountId: string, domains: Set<string>): Promise<Set<string>> {
  const found = new Set<string>();
  // Use the physical folder and descending IMAP UIDs so the locator index can stop after
  // the latest copies. Only Sent recipients can extend the exact, all-date lookup.
  const boxes = await db.select({ id: mailboxes.id, recorded: mailboxes.sentFolder, path: mailboxFolders.folder })
    .from(mailboxes)
    .leftJoin(mailboxFolders, and(eq(mailboxFolders.mailboxId, mailboxes.id),
      inSentFolderSql(mailboxFolders.folder, mailboxes.sentFolder)))
    .where(eq(mailboxes.accountId, accountId));
  for (const box of boxes) {
    const recent = db.select({ messageId: messageInstances.messageId }).from(messageInstances)
      .where(and(eq(messageInstances.mailboxId, box.id), eq(messageInstances.folder, box.path ?? box.recorded ?? "Sent")))
      .orderBy(desc(messageInstances.uidvalidity), desc(messageInstances.uid)).limit(2_000).as("recent_sent");
    // Batch the ids in index order so repeated btree pages need only one visit.
    const tagged = await db.select({ to: messages.toAddresses, cc: messages.ccAddresses })
      .from(messages).where(and(eq(messages.accountId, accountId),
        dialect(db).name === "pg"
          ? pgOnly(sql`${messages.id} = any(array(select ${recent.messageId} from ${recent}))`)
          : inArray(messages.id, db.select({ id: recent.messageId }).from(recent))));
    for (const copy of tagged) {
      for (const address of [...addressesOf(copy.to), ...addressesOf(copy.cc)]) {
        const key = screeningAddress(address);
        if (key !== address) found.add(key);
        const domain = customMailDomain(key);
        if (domain) domains.add(domain);
      }
    }
  }
  return found;
}

// Project only the presence of a mailing service marker. Never send header values to the model.
const MAILING_HEADERS = [
  "x-campaign", "x-campaign-id", "x-mailgun-sid", "x-sg-eid", "x-ses-outgoing", "x-mc-user",
  "x-mandrill-user", "x-mailer-id", "x-feedback-id", "feedback-id",
];

/** Only an absent Reply-To or one unambiguous reply to the author can support a direct note. */
function replyToMismatch(value: unknown, from: string): boolean {
  if (value == null) return false;
  const lines = headerArray(value);
  if (!Array.isArray(lines) || lines.length !== 1 || typeof lines[0] !== "string") return true;
  const raw = lines[0].trim();
  const angle = /^[^<>@,;]*<([^<>]+)>$/u.exec(raw);
  return (angle?.[1] ?? raw).trim().toLowerCase() !== from.trim().toLowerCase();
}

/** Match visible addresses only. A delivery header can identify an alias, never add a recipient. */
function directRecipientCount(row: {
  recipients: ReadonlySet<string>; soleTo: boolean; mailboxAddress: string; delivered: unknown; original: unknown;
  envelope: unknown; envelopeTo: unknown;
}, own: ReadonlySet<string>): number {
  const addressed = row.recipients.has(screeningAddress(row.mailboxAddress));
  if (row.recipients.size === 1) return row.soleTo && addressed ? 1 : 0;
  if (addressed) return row.recipients.size;
  for (const address of row.recipients) if (own.has(address)) return row.recipients.size;
  for (const value of [row.delivered, row.original, row.envelope, row.envelopeTo]) {
    for (const line of headerLines(value)) {
      const address = line.trim().replace(/^<([^<>]+)>$/u, "$1");
      if (row.recipients.has(screeningAddress(address))) return row.recipients.size;
    }
  }
  return 0;
}

async function screeningLetters(
  db: Tx, accountId: string, messageIds: readonly string[], grouped: boolean, view?: SQL,
) {
  const d = dialect(db);
  // An accepted participant protects the conversation. For a personal suggestion,
  // require both our From address and a Sent copy, whether primary or another instance.
  const sentByPerson = (letter: SQLWrapper) => sql<boolean>`(
    ${senderIsOwnSql(d, accountId, sql`lower(${letter}.from_address)`)}
    and exists (
      select 1 from ${mailboxes} box where box.id = ${letter}.mailbox_id and box.account_id = ${accountId}
        and (${inSentFolderSql(sql`${letter}.native_locator->>'folder'`, sql`box.sent_folder`)}
          or exists (
            select 1 from ${messageInstances} mi where mi.account_id = ${accountId}
              and mi.message_id = ${letter}.id and mi.mailbox_id = box.id
              and ${inSentFolderSql(sql`mi.folder`, sql`box.sent_folder`)}
          ))
    )
  )`;
  const threadPeer = (kind: "any" | "sent" | "accepted") => sql<boolean>`exists (
    select 1 from ${messages} peer where peer.account_id = ${accountId}
      and peer.thread_id = ${messages.threadId} and peer.id <> ${messages.id} and peer.deleted_at is null
      ${kind === "any" ? sql`` : kind === "sent" ? sql`and ${sentByPerson(sql`peer`)}` : sql`and exists (
        select 1 from ${folderState} accepted where accepted.account_id = ${accountId}
          and accepted.message_id = peer.id and accepted.desired_folder = 'INBOX'
          and (accepted.decided_at is not null or accepted.admission_thread_id is not null or exists (
            select 1 from ${rulesTbl} admission where admission.account_id = ${accountId}
              and admission.enabled and admission.destination = 'INBOX'
              and ${ruleNamesSenderSql(d, { kind: sql`admission.kind`, match: sql`admission.match`, destination: sql`admission.destination` }, sql`lower(peer.from_address)`)}
          ))
      )`}
  )`;
  const lettersQuery = db
    .select({
      id: messages.id,
      fromAddress: messages.fromAddress,
      to: messages.toAddresses,
      cc: messages.ccAddresses,
      delivered: d.jsonGet(messageBodies.headers, "delivered-to").as("screening_delivered"),
      original: d.jsonGet(messageBodies.headers, "x-original-to").as("screening_original"),
      envelope: d.jsonGet(messageBodies.headers, "x-envelope-to").as("screening_envelope"),
      envelopeTo: d.jsonGet(messageBodies.headers, "envelope-to").as("screening_envelope_to"),
      bulkSender: sql<boolean>`(${sql.join(MAILING_HEADERS.map(name =>
        sql`${d.jsonGet(messageBodies.headers, name)} is not null`), sql` or `)})`,
      mailboxAddress: mailboxes.address,
      observedFolder: folderState.observedFolder,
      placementFact: sql<string | null>`case when ${folderState.autoFilingUndoneAt} is not null then 'returned'
        when ${folderState.decidedAt} is not null then 'decided' end`,
      excluded: sql<boolean>`not (${automaticFilingAdmits()})`,
      category: messages.sensitivityCategory,
      junkFolder: mailboxes.junkFolder,
      unsubscribe: d.jsonGet(messageBodies.headers, "list-unsubscribe").as("classifier_unsubscribe"),
      listId: d.jsonGet(messageBodies.headers, "list-id").as("classifier_list_id"),
      previouslyRead: grouped ? sql<boolean>`page_history.read_sender`
        : priorReadLetter(accountId, sql`lower(${messages.fromAddress})`, sql`${messages.id}`),
      senderHistory: grouped ? sql<boolean>`page_history.has_sender`
        : protectedHistory(accountId, sql`lower(campaign_history.from_address) = lower(${messages.fromAddress})`, true),
      domainHistory: grouped ? sql<boolean>`page_history.has_domain`
        : protectedHistory(accountId, sql`${d.domainOf(sql`campaign_history.from_address`)} = ${d.domainOf(messages.fromAddress)}`, false),
      readDomain: grouped ? sql<boolean>`page_history.read_domain` : sql<boolean>`false`,
      listPost: d.jsonGet(messageBodies.headers, "list-post").as("screening_post"),
      calendar: screeningInvitation(accountId),
      ownHeader: messages.messageIdHeader,
      replyTo: d.jsonGet(messageBodies.headers, "reply-to").as("screening_reply_to"),
      reply: d.jsonGet(messageBodies.headers, "in-reply-to").as("screening_reply"),
      refs: d.jsonGet(messageBodies.headers, "references").as("screening_refs"),
      // Even a first message can have a thread id. Look for another live letter in this account.
      threadPeer: threadPeer("any"),
      ownThreadPeer: threadPeer("sent"),
      acceptedThread: threadPeer("accepted"),
      campaignText: sql<string | null>`case when length(${messageBodies.text}) <= ${CAMPAIGN_TEXT_LIMIT}
        then ${messageBodies.text} else substr(${messageBodies.text}, 1, ${CAMPAIGN_TEXT_LIMIT / 2})
          || ' ' || substr(${messageBodies.text}, length(${messageBodies.text}) - ${CAMPAIGN_TEXT_LIMIT / 2} + 1) end`,
      precedence: d.jsonGet(messageBodies.headers, "precedence").as("classifier_precedence"),
      submitted: d.jsonGet(messageBodies.headers, "auto-submitted").as("classifier_submitted"),
      attachments: messages.hasAttachments,
    })
    .from(messages)
    .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, messages.accountId)))
    .leftJoin(folderState, and(
      eq(folderState.messageId, messages.id),
      d.name === "pg" ? eq(folderState.accountId, messages.accountId) : undefined,
    ))
    .leftJoin(
      messageBodies,
      and(
        eq(messageBodies.messageId, messages.id),
        d.name === "pg" ? eq(messageBodies.accountId, messages.accountId) : undefined,
      ),
    );
  const withHistory = grouped
    ? lettersQuery.innerJoin(pageHistory(d, accountId, messageIds, view), sql`page_history.id = ${messages.id}`)
    : lettersQuery;
  const rows = await withHistory
    .where(and(eq(messages.accountId, accountId), inArray(messages.id, [...messageIds])));
  // A personal letter from an already protected domain needs no additional Sent veto.
  // A bulk sender at that domain still needs its own address checked.
  const letters = rows.map(row => {
    const headers = classifierHeaderFacts({
      "list-unsubscribe": headerArray(row.unsubscribe),
      "list-id": headerArray(row.listId),
      precedence: headerArray(row.precedence),
      "auto-submitted": headerArray(row.submitted),
    }, row.attachments);
    const bulk = headers.listId || headers.listUnsubscribe || headers.bulk || headers.listPrecedence;
    const to = addressesOf(row.to);
    const cc = addressesOf(row.cc);
    const recipients = new Set([...to, ...cc].map(screeningAddress));
    return { ...row, headers, bulk, recipients, soleTo: to.length === 1 && cc.length === 0 };
  });
  return { letters, sentByPerson };
}

/** Resolve a truncated range only if it can change the verdict. An actual Sent
 * recipient already protects its company, independently of where incoming mail went. */
async function completeHistory(db: Tx, accountId: string, letters: ScreeningPage, sentDomains: Set<string>) {
  const d = dialect(db);
  const overflow = letters.filter(row => row.senderHistory === null ||
    (row.domainHistory === null && !sentDomains.has(customMailDomain(row.fromAddress))));
  if (!overflow.length) return;
  const rows = await db.select({
    id: messages.id,
    sender: recentKeptHistory(accountId, sql`lower(campaign_history.from_address) = lower(${messages.fromAddress})`, true),
    domain: recentKeptHistory(accountId, sql`${d.domainOf(sql`campaign_history.from_address`)} = ${d.domainOf(messages.fromAddress)}`, false),
  }).from(messages).where(and(eq(messages.accountId, accountId), inArray(messages.id, overflow.map(row => row.id))));
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const row of overflow) {
    const kept = byId.get(row.id);
    if (!kept) continue;
    row.senderHistory ??= kept.sender;
    row.domainHistory ??= kept.domain;
  }
}

async function readThreadAndDomainHistory(
  db: Tx, accountId: string, { letters, sentByPerson }: Awaited<ReturnType<typeof screeningLetters>>,
  grouped: boolean, ownDomains: Set<string>, includeWriting?: boolean,
) {
  const d = dialect(db);
  const references = new Map(letters.map(row => [row.id, boundedReferenceIds(row.ownHeader,
    parseMessageIds(headerLines(headerArray(row.reply))), parseMessageIds(headerLines(headerArray(row.refs))))]));
  const ids = [...new Set([...references.values()].flat())];
  const cited = new Set<string>();
  const citedSent = new Set<string>();
  const ownReferences = new Set(ids.filter(id => {
    const folded = foldMessageIdDomain(id);
    return folded.includes("@") && ownDomains.has(folded.slice(folded.lastIndexOf("@") + 1));
  }));
  for (let start = 0; start < ids.length; start += 400) {
    const matches = await db.select({ header: messages.messageIdHeader, sent: sentByPerson(messages) }).from(messages).where(and(
      eq(messages.accountId, accountId), isNull(messages.deletedAt),
      inArray(messages.messageIdHeader, ids.slice(start, start + 400)),
    ));
    for (const match of matches) {
      if (!match.header) continue;
      cited.add(match.header);
      if (match.sent) citedSent.add(match.header);
    }
  }
  const writtenDomains = new Set<string>();
  const written = new Set<string>();
  if (includeWriting && letters.some((row) => customMailDomain(row.fromAddress))) {
    for (const address of (await recipientsOfOwnWriting(db, accountId)).keys()) {
      written.add(screeningAddress(address));
      const domain = customMailDomain(screeningAddress(address));
      if (domain) writtenDomains.add(domain);
    }
  }
  // The domain read only where it can change the answer: a custom domain (never a shared mail
  // provider's, whose other addresses are other people), not read at this address, not written to.
  // A domain with many letters and none read is a long index range, so it is not asked per row blindly.
  const domainCandidates = letters.filter((row) => {
    if (row.domainHistory === null || (row.domainHistory && !row.bulk)) return false;
    const domain = customMailDomain(row.fromAddress);
    return domain !== "" && !row.previouslyRead && !writtenDomains.has(domain);
  }).map((row) => row.id);
  const readDomains = new Set<string>();
  if (grouped) {
    const candidates = new Set(domainCandidates);
    for (const row of letters) if (row.readDomain && candidates.has(row.id)) readDomains.add(row.id);
  } else if (domainCandidates.length > 0) {
    const read = await db.select({
      id: messages.id,
      read: priorReadLetterAtDomain(accountId, d, sql`${messages.fromAddress}`, sql`${messages.id}`),
    }).from(messages).where(and(eq(messages.accountId, accountId), inArray(messages.id, domainCandidates)));
    for (const row of read) if (row.read) readDomains.add(row.id);
  }
  return { references, cited, citedSent, ownReferences, writtenDomains, written, readDomains };
}

/** Read the mailbox, Sent history and fixed header facts for the advised letters. */
export async function readScreeningEvidence(
  db: Tx,
  accountId: string,
  messageIds: readonly string[],
  opts: { includeWriting?: boolean; relations?: AccountRelations; protection?: Awaited<ReturnType<typeof readScreeningProtection>> } = {},
): Promise<Map<string, ScreeningEvidence>> {
  if (messageIds.length === 0) return new Map();
  const d = dialect(db);
  // The tagged Sent recipients depend on no letter here: read beside the letters themselves.
  const view = d.name === "pg" && opts.relations?.through === "views" ? sql.raw(opts.relations.messages) : undefined;
  const grouped = d.name === "pg" && await groupScreeningHistory(db, accountId);
  const sentDomains = new Set<string>();
  const taggedRead = opts.includeWriting ? recentSentAliases(db, accountId, sentDomains) : Promise.resolve(new Set<string>());
  // Settled on every path, so a failure of the letters' read leaves no rejection unhandled.
  taggedRead.catch(() => undefined);
  const page = await screeningLetters(db, accountId, messageIds, grouped, view);
  const { letters } = page;
  const tagged = await taggedRead;
  await completeHistory(db, accountId, letters, sentDomains);
  const protection = opts.protection ?? await readScreeningProtection(db, accountId, false, d.name === "pg" && !grouped ? letters : undefined);
  const { own } = protection;
  const senders = opts.includeWriting
    ? letters.map(row => row.fromAddress)
    : [];

  const [exact, history] = await Promise.all([
    exactSentRecipients(db, accountId, senders, grouped, view),
    readThreadAndDomainHistory(db, accountId, page, grouped, protection.historicalDomains, opts.includeWriting),
  ]);
  const { references, cited, citedSent, ownReferences, writtenDomains, written, readDomains } = history;
  const domains = new Set([...own].map(customMailDomain).filter(Boolean));
  return new Map(
    letters.map((row) => [
      row.id,
      {
        directRecipientCount: directRecipientCount(row, own),
        ownDomain: domains.has(customMailDomain(screeningAddress(row.fromAddress))),
        protection: protection.reason(row.fromAddress),
        excluded: exclusionReason(row.category, Boolean(row.excluded)),
        writtenTo: written.has(screeningAddress(row.fromAddress)) || exact.has(screeningAddress(row.fromAddress)) || tagged.has(screeningAddress(row.fromAddress)),
        bulkSender: Boolean(row.bulkSender),
        mailboxAddress: row.mailboxAddress,
        writtenToDomain: writtenDomains.has(customMailDomain(screeningAddress(row.fromAddress))),
        providerSpam: row.junkFolder !== null && row.junkFolder === row.observedFolder,
        previouslyRead: Boolean(row.previouslyRead),
        senderHistory: Boolean(row.senderHistory) || exact.has(screeningAddress(row.fromAddress)) ||
          tagged.has(screeningAddress(row.fromAddress)),
        listPost: headerLines(row.listPost).length > 0,
        calendar: Boolean(row.calendar),
        domainInOhbox: Boolean(row.domainHistory) && !!customMailDomain(row.fromAddress),
        replyToMismatch: replyToMismatch(row.replyTo, row.fromAddress),
        threadPeer: Boolean(row.threadPeer),
        ownThreadPeer: Boolean(row.ownThreadPeer),
        acceptedThread: Boolean(row.acceptedThread),
        citesOwnMessage: references.get(row.id)?.some(id => citedSent.has(id)),
        citesMessage: references.get(row.id)?.some(id => cited.has(id)),
        citesOwnDomain: references.get(row.id)?.some(id => ownReferences.has(id)),
        readFromDomain: readDomains.has(row.id),
        campaignText: row.campaignText ?? undefined,
        headers: row.headers,
      },
    ]),
  );
}

/** Check complete Sent history once for letters that could otherwise move. */
export async function sentProtection(db: Tx, accountId: string, senders: readonly string[]) {
  const { reason, collect } = sentRecipients(senders);
  // Remember each physical Sent folder's last locator. A new copy can arrive between
  // planning the page and committing a filing. Seek only the newly assigned UIDs then.
  const folders = new Map<string, { box: string; path: string; epoch: number; uid: number }>();
  const remember = (box: string, path: string, epoch = 0, uid = 0) => {
    const name = JSON.stringify([box, path]);
    const previous = folders.get(name);
    if (!previous || epoch > previous.epoch || (epoch === previous.epoch && uid > previous.uid))
      folders.set(name, { box, path, epoch, uid });
  };
  if (senders.length) {
    const boxes = await db
      .select({ box: mailboxes.id, recorded: mailboxes.sentFolder, path: mailboxFolders.folder })
      .from(mailboxes)
      .leftJoin(
        mailboxFolders,
        and(
          eq(mailboxFolders.mailboxId, mailboxes.id),
          inSentFolderSql(mailboxFolders.folder, mailboxes.sentFolder),
        ),
      )
      .where(eq(mailboxes.accountId, accountId));
    for (const { box, recorded, path } of boxes) {
      remember(box, recorded ?? "Sent");
      if (path) remember(box, path);
    }
    const copies = await dialect(db).exec(
      db,
      sql`
      select mi.mailbox_id, mi.folder, mi.uidvalidity, mi.uid, sent_recipients.to_addresses, sent_recipients.cc_addresses
      from ${messageInstances} mi join ${mailboxes} mb on mb.id = mi.mailbox_id
      join ${messages} sent_recipients on sent_recipients.id = mi.message_id
      where mi.account_id = ${accountId} and mb.account_id = ${accountId} and sent_recipients.account_id = ${accountId}
        and ${inSentFolderSql(sql`mi.folder`, sql`mb.sent_folder`)}
    `,
    );
    for (const [box, path, epoch, uid, to, cc] of copies) {
      remember(String(box), String(path), Number(epoch), Number(uid));
      collect(to, cc);
    }
  }
  async function recheck(tx: Tx, sender: string) {
    if (reason(sender)) return true;
    for (const { box, path, epoch, uid } of folders.values()) {
      const rows = await dialect(tx).exec(
        tx,
        sql`
        select late_sent.to_addresses, late_sent.cc_addresses from ${messageInstances} mi
        join ${messages} late_sent on late_sent.id = mi.message_id
        where mi.mailbox_id = ${box} and mi.folder = ${path} and mi.account_id = ${accountId}
          and (mi.uidvalidity, mi.uid) > (${epoch}, ${uid}) and late_sent.account_id = ${accountId}
      `,
      );
      for (const [to, cc] of rows) collect(to, cc);
    }
    return !!reason(sender);
  }
  return { reason, recheck };
}

/** What the intent write needs off a row: which message, and where it sits right now. */
export interface PlacementRow { messageId: string; observedFolder: string }

/**
 * Write the INTENT and nothing else: the new desired folder, observed untouched. `reconcile_status`
 * is DERIVED (desired ≠ observed ⇒ `pending`), so a row can never claim a convergence it does not
 * have, and `pending` is what makes the worker's reconciler perform the physical move. An UPSERT,
 * never a delete — the placement is durable and the user can drag it back.
 */
export async function writePlacementIntent(
  t: Tx, row: PlacementRow, destination: string, now: Date, admissionThreadId?: string,
): Promise<void> {
  const admission = admissionThreadId === undefined ? {} : { admissionThreadId, admissionRuleId: null };
  const reconcileStatus = destination === row.observedFolder ? "reconciled" : "pending";
  await t.insert(folderState).values({
    messageId: row.messageId, accountId: accountOfMessage(row.messageId), desiredFolder: destination, observedFolder: row.observedFolder,
    lastSetBy: "us", reconcileStatus, conflict: false, ...admission,
  }).onConflictDoUpdate({
    target: folderState.messageId,
    set: {
      desiredFolder: destination, observedFolder: row.observedFolder, lastSetBy: "us",
      reconcileStatus, conflict: false, updatedAt: now, ...admission,
    },
  });
}

/** {@link writePlacementIntent} for many rows, one statement a destination: a step holds its locks for as long as it writes. */
export async function writePlacementIntents(
  t: Tx, rows: readonly PlacementRow[], destination: string, now: Date,
): Promise<void> {
  if (rows.length === 0) return;
  await t.insert(folderState).values(rows.map((row) => ({
    messageId: row.messageId, accountId: accountOfMessage(row.messageId), desiredFolder: destination, observedFolder: row.observedFolder,
    lastSetBy: "us" as const, reconcileStatus: destination === row.observedFolder ? "reconciled" as const : "pending" as const, conflict: false,
  }))).onConflictDoUpdate({
    target: folderState.messageId,
    set: {
      desiredFolder: destination, observedFolder: sql`excluded.observed_folder`, lastSetBy: "us",
      reconcileStatus: sql`excluded.reconcile_status`, conflict: false, updatedAt: now,
    },
  });
}

const OHBOX = "INBOX";
const UNDONE_AUDIT = "screener.thread_admission_undone";

/** One sender's admissions on record since their last undo. */
export interface Admitted {
  address: string;
  threadId: string;
  /** A conversation-only placement never teaches a sender rule. */
  continuation?: boolean;
  /** The accepted letter the first admission cited, or null where none is on record. */
  citedMessageId: string | null;
  messageIds: string[];
  contactCreated: boolean;
}

/** The rule key as it stood before consent was withdrawn. */
export interface ThreadAdmissionRuleScope {
  kind: string;
  match: string;
  admittedThreadId?: string | null;
}

// Keep the literal JSON key aligned with the audit index on both stores.
const AUDIT_THREAD_KEY = sql<string>`(${auditLog.payload} ->> 'threadId')`;
const AUDIT_MESSAGE_KEY = sql<string>`(${auditLog.payload} ->> 'messageId')`;
// Keep these literals aligned with the partial placement indexes on both stores.
const OPEN_ADMISSION_PLACEMENT = sql`${folderState.desiredFolder} = 'INBOX'
  and ${folderState.lastSetBy} = 'us' and ${folderState.decidedAt} is null`;

/** The threads an accepting sender or domain rule could have supported. */
async function threadsAffectedByRule(
  db: Tx, accountId: string, rule: ThreadAdmissionRuleScope, after: string | undefined, limit: number,
): Promise<string[]> {
  const d = dialect(db);
  const match = ruleMatchKey(rule.match);
  const sender = rule.kind === "sender" ? sql`lower(${messages.fromAddress})`
    : rule.kind === "domain" ? d.domainOf(messages.fromAddress) : undefined;
  if (sender === undefined) return [];
  const thread = AUDIT_THREAD_KEY;
  const admitted = db.select({ id: auditLog.id }).from(auditLog).where(and(
    eq(auditLog.accountId, accountId),
    eq(auditLog.action, auditAction(THREAD_ADMITTED_AUDIT)),
    eq(thread, d.castText(messages.threadId)),
  ));
  const automatic = db.select({ id: rulesTbl.id }).from(rulesTbl).where(and(
    eq(rulesTbl.accountId, accountId), eq(rulesTbl.admittedThreadId, messages.threadId),
  ));
  const rows = await db.selectDistinct({ threadId: messages.threadId }).from(messages).where(and(
    eq(messages.accountId, accountId),
    eq(sender, match),
    eq(messages.authVerdict, "pass"),
    isNull(messages.deletedAt),
    isNotNull(messages.threadId),
    after === undefined ? undefined : gt(messages.threadId, after),
    or(exists(admitted), exists(automatic)),
  )).orderBy(asc(messages.threadId)).limit(limit);
  return rows.map((r) => r.threadId!);
}

/** The periodic pass also finds admissions made before a worker stopped, and retained rules. */
async function threadsWithAdmissions(
  db: Tx, accountId: string, after: string | undefined, limit: number,
): Promise<string[]> {
  const thread = folderState.admissionThreadId;
  const placements = await db.selectDistinct({ threadId: thread }).from(folderState).where(and(
    eq(folderState.accountId, accountId), OPEN_ADMISSION_PLACEMENT, isNotNull(thread),
    after === undefined ? undefined : gt(thread, after),
  )).orderBy(asc(thread)).limit(limit);
  const ruled = await db.selectDistinct({ threadId: rulesTbl.admittedThreadId }).from(rulesTbl).where(and(
    eq(rulesTbl.accountId, accountId),
    isNotNull(rulesTbl.admittedThreadId),
    isNull(rulesTbl.personDecidedAt),
    after === undefined ? undefined : gt(rulesTbl.admittedThreadId, after),
  )).orderBy(asc(rulesTbl.admittedThreadId)).limit(limit);
  return [...new Set([...placements, ...ruled].map((r) => r.threadId!))].sort().slice(0, limit);
}

/** Recheck committed admissions after an admission or a withdrawal has committed. */
export async function undoWithdrawnThreadAdmissions(
  db: Tx,
  accountId: string,
  opts: {
    messageId?: string;
    threadId?: string;
    rule?: ThreadAdmissionRuleScope;
    now?: Date;
    page?: number;
    apply?: typeof undoThreadAdmission;
  } = {},
): Promise<number> {
  let { threadId } = opts;
  if (opts.messageId !== undefined) {
    const [letter] = await db
      .select({ threadId: messages.threadId })
      .from(messages)
      .where(and(eq(messages.accountId, accountId), eq(messages.id, opts.messageId)))
      .limit(1);
    if (!letter?.threadId) return 0;
    threadId = letter.threadId;
  }

  const now = opts.now ?? new Date();
  const apply = opts.apply ?? undoThreadAdmission;
  if (threadId !== undefined) return undoAdmissionsInThread(db, accountId, threadId, now, apply);

  const rule = opts.rule;
  const page = opts.page ?? THREAD_ADMISSION_LETTERS;
  if (page <= 0) return 0;
  if (rule === undefined) return undoAdmissionPage(db, accountId, now, apply, page);

  const original = rule.admittedThreadId;
  let undone = original ? await undoAdmissionsInThread(db, accountId, original, now, apply) : 0;
  let after: string | undefined;
  for (;;) {
    const threads = await threadsAffectedByRule(db, accountId, rule, after, page);
    for (const id of threads) {
      if (id !== original) undone += await undoAdmissionsInThread(db, accountId, id, now, apply);
    }
    if (threads.length < page) return undone;
    after = threads.at(-1);
  }
}

async function undoAdmissionPage(
  db: Tx, accountId: string, now: Date, apply: typeof undoThreadAdmission, page: number,
): Promise<number> {
  const pass = accountPass("screener_correspondent_retro", accountId);
  const { cursor } = await readPassProgress(db, pass);
  const threads = await threadsWithAdmissions(db, accountId, cursor ?? undefined, page);
  let undone = 0;
  for (const id of threads) undone += await undoAdmissionsInThread(db, accountId, id, now, apply);
  const next = threads.length === page ? threads.at(-1)! : null;
  if (next !== cursor) {
    await fencedAccountWrite(db, { accountId }, (tx) => writePassProgress(tx, pass, { cursor: next }, {
      now, when: cursor === null ? isNull(passProgress.cursor) : eq(passProgress.cursor, cursor),
    }));
  }
  return undone;
}

async function undoAdmissionsInThread(
  db: Tx, accountId: string, threadId: string, now: Date, apply: typeof undoThreadAdmission,
): Promise<number> {
  const admitted = await admissionsOnRecord(db, accountId, threadId);
  let undone = 0;
  for (const candidate of await undoCandidates(db, accountId, admitted, threadId)) {
    if (await apply(db, accountId, candidate, now)) undone++;
  }
  // Also recover arrivals whose rule was removed before an earlier sweep could see them.
  const late = await db.selectDistinct({ ruleId: folderState.admissionRuleId }).from(folderState).where(and(
    eq(folderState.accountId, accountId), eq(folderState.admissionThreadId, threadId),
    OPEN_ADMISSION_PLACEMENT, isNotNull(folderState.admissionRuleId),
  ));
  for (const { ruleId } of late) {
    if (await recheckRuleAdmissions(db, accountId, { threadId, ruleId: ruleId! }, now)) undone++;
  }
  return undone;
}

function threadAdmissionPayload(value: unknown): Record<string, unknown> | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

async function admissionsOnRecord(db: Tx, accountId: string, threadId: string): Promise<Map<string, Admitted>> {
  const rows = await db.select({ action: auditLog.action, payload: auditLog.payload }).from(auditLog).where(and(
    eq(auditLog.accountId, accountId),
    inArray(auditLog.action, [auditAction(THREAD_ADMITTED_AUDIT), auditAction(UNDONE_AUDIT)]),
    eq(AUDIT_THREAD_KEY, threadId),
  )).orderBy(desc(auditLog.createdAt), desc(auditLog.id));
  return openAdmissions(db, accountId, rows, "undo");
}

/** Read a page of provisional placements and advance by placement, even if none is promotable. */
export async function admissionPromotionPage(
  db: Tx, accountId: string, limit: number, cursor: string | null,
): Promise<{ admitted: Map<string, Admitted>; next: string | null }> {
  const [afterThread, afterMessage] = cursor?.split(":") ?? [];
  const thread = folderState.admissionThreadId;
  const message = folderState.messageId;
  const ruled = db.select({ id: rulesTbl.id }).from(rulesTbl).where(and(
    eq(rulesTbl.accountId, accountId), eq(rulesTbl.kind, "sender"),
    eq(ruleMatchKeySql(rulesTbl.match), sql`lower(${messages.fromAddress})`),
  ));
  const placements = await db.select({ threadId: thread, id: message }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId)).where(and(
    eq(folderState.accountId, accountId), OPEN_ADMISSION_PLACEMENT,
    isNotNull(thread), isNull(folderState.admissionRuleId),
    afterThread && afterMessage ? sql`(${thread}, ${message}) > (${afterThread}, ${afterMessage})` : undefined,
    isNull(messages.deletedAt), notExists(ruled),
  )).orderBy(asc(thread), asc(message)).limit(limit);
  const last = placements.at(-1);
  if (last === undefined) return { admitted: new Map(), next: null };
  const rows = await db.select({ action: auditLog.action, payload: auditLog.payload }).from(auditLog).where(and(
    eq(auditLog.accountId, accountId), eq(auditLog.action, auditAction(THREAD_ADMITTED_AUDIT)),
    inArray(AUDIT_MESSAGE_KEY, placements.map((p) => p.id)),
  )).orderBy(desc(auditLog.createdAt), desc(auditLog.id));
  return {
    admitted: await openAdmissions(db, accountId, rows, "promotion"),
    next: placements.length === limit ? `${last.threadId}:${last.id}` : null,
  };
}

/** Resolve the sender of each recorded admission and discard those already undone. */
async function openAdmissions(
  db: Tx, accountId: string, rows: ReadonlyArray<{ action: string; payload: unknown }>, purpose: "undo" | "promotion",
): Promise<Map<string, Admitted>> {
  const closed = new Set<string>();
  const records: Array<{
    messageId: string;
    threadId: string;
    cited: string | null;
    continuation: boolean;
    contactCreated: boolean;
  }> = [];
  for (const r of rows) {
    const p = threadAdmissionPayload(r.payload);
    if (r.action === UNDONE_AUDIT) {
      for (const id of Array.isArray(p?.messageIds) ? p.messageIds : [])
        if (typeof id === "string") closed.add(id);
      continue;
    }
    if (typeof p?.threadId !== "string" || typeof p.messageId !== "string" || closed.has(p.messageId))
      continue;
    const continuation = p.corroboration === "continuation";
    if (continuation && purpose === "promotion") continue;
    records.push({
      messageId: p.messageId,
      threadId: p.threadId,
      continuation,
      cited: typeof p.citedMessageId === "string" ? p.citedMessageId : null,
      contactCreated: p.contactCreated === true,
    });
  }
  const authors = new Map<string, string>();
  const ids = [...new Set(records.map((r) => r.messageId))];
  for (let at = 0; at < ids.length; at += 500) {
    const letters = await db
      .select({ id: messages.id, from: messages.fromAddress })
      .from(messages)
      .where(and(eq(messages.accountId, accountId), inArray(messages.id, ids.slice(at, at + 500))));
    for (const l of letters) authors.set(l.id, l.from.trim().toLowerCase());
  }
  const out = new Map<string, Admitted>();
  for (const r of records) {
    const address = authors.get(r.messageId);
    if (address === undefined) continue;
    const a = out.get(address) ?? {
      address,
      threadId: r.threadId,
      citedMessageId: r.cited,
      continuation: r.continuation,
      messageIds: [],
      contactCreated: false,
    };
    if (a.threadId === r.threadId) {
      a.messageIds.push(r.messageId);
      // A standing admission must still meet the stricter naming check.
      if (!r.continuation || a.continuation) a.citedMessageId = r.cited ?? a.citedMessageId;
      if (!r.continuation) a.continuation = false;
    }
    if (r.contactCreated) a.contactCreated = true;
    out.set(address, a);
  }
  return out;
}

export async function sendersWithRules(
  db: Tx,
  accountId: string,
  addresses: readonly string[],
): Promise<Set<string>> {
  if (addresses.length === 0) return new Set();
  const rows = await db
    .select({ key: sql<string>`${ruleMatchKeySql(rulesTbl.match)}`.as("ta_key") })
    .from(rulesTbl)
    .where(
      and(
        eq(rulesTbl.accountId, accountId),
        eq(rulesTbl.kind, "sender"),
        inArray(ruleMatchKeySql(rulesTbl.match), [...addresses]),
      ),
    );
  return new Set(rows.map((r) => r.key));
}

/**
 * IS THIS CONVERSATION STILL ACCEPTED, for somebody admitted through it: read whole
 * (`correspondent.ts#conversationStillAccepts`). Only a standing admission also needs a naming letter.
 */
export function stillAccepted(
  db: Tx,
  accountId: string,
  a: Pick<Admitted, "threadId" | "address" | "citedMessageId" | "continuation">,
): Promise<boolean> {
  return conversationStillAccepts(db, accountId, a.threadId, a.address, a.citedMessageId, a.continuation);
}

/**
 * THE SENDERS TO RE-HOLD: an admitted rule nobody changed, or an admission on record with no rule at all,
 * whose conversation is no longer accepted. The Undo transaction checks the evidence again.
 */
async function undoCandidates(
  db: Tx,
  accountId: string,
  admitted: ReadonlyMap<string, Admitted>,
  threadId: string,
): Promise<Array<Admitted & { ruleId: string | null }>> {
  const rows = await db
    .select({ id: rulesTbl.id, match: rulesTbl.match, threadId: rulesTbl.admittedThreadId })
    .from(rulesTbl)
    .where(
      and(
        eq(rulesTbl.accountId, accountId),
        eq(rulesTbl.kind, "sender"),
        isNotNull(rulesTbl.admittedThreadId),
        eq(rulesTbl.admittedThreadId, threadId),
        isNull(rulesTbl.personDecidedAt),
      ),
    );
  const ruled = await sendersWithRules(db, accountId, [...admitted.keys()]);
  const out: Array<Admitted & { ruleId: string | null }> = [];
  for (const r of rows) {
    const address = ruleMatchKey(r.match);
    const a = admitted.get(address);
    out.push({
      address,
      threadId: r.threadId!,
      citedMessageId: a?.threadId === r.threadId ? a.citedMessageId : null,
      messageIds: a?.messageIds ?? [],
      contactCreated: a?.contactCreated ?? false,
      ruleId: r.id,
    });
  }
  for (const a of admitted.values()) {
    if (!ruled.has(a.address)) out.push({ ...a, ruleId: null });
  }
  const keep: Array<Admitted & { ruleId: string | null }> = [];
  for (const c of out) if (!(await stillAccepted(db, accountId, c))) keep.push(c);
  return keep;
}

function sameRuleTimestamp(a: Date | null, b: Date | null): boolean {
  return a !== null && b !== null && Math.abs(a.getTime() - b.getTime()) < 1;
}

/**
 * ONE SENDER RE-HELD, under the locks: the rule this arm wrote (unchanged since), the contact it created
 * (unless it now carries the person's name or note, or this account wrote to them), and their letters it
 * let in back to the Screener —
 * the letters on record and, with a rule, what that rule placed since. An Undo already applied
 * or superseded by a person's decision leaves no audit entry.
 */
export async function undoThreadAdmission(
  db: Tx,
  accountId: string,
  a: Admitted & { ruleId: string | null },
  now: Date,
  opts?: {
    wroteTo: boolean;
    writePlacement: (tx: Tx, row: PlacementRow) => Promise<void>;
  },
): Promise<boolean> {
  const wroteTo = opts?.wroteTo ?? (await hasWrittenTo(db, accountId, a.address));
  const writer = opts?.writePlacement ?? ((tx: Tx, row: PlacementRow) =>
    writePlacementIntent(tx, row, SCREENER_FOLDER, now));
  let batch;
  try {
    batch = await writeThreadUndoBatch(db, accountId, a, now, wroteTo, writer, true);
  } catch (err) {
    if (err !== UNDO_GREW) throw err;
    batch = await writeThreadUndoBatch(db, accountId, a, now, wroteTo, writer, false);
  }
  if (batch === "retired" && a.ruleId) {
    await recheckRuleAdmissions(db, accountId, { ruleId: a.ruleId, threadId: a.threadId }, now);
  }
  return batch !== false;
}

const UNDO_BATCH = THREAD_ADMISSION_LETTERS + 1;
const UNDO_GREW = Symbol("the remaining Undo placements grew");

async function writeThreadUndoBatch(
  db: Tx, accountId: string, a: Admitted & { ruleId: string | null }, now: Date, wroteTo: boolean,
  writePlacement: (tx: Tx, row: PlacementRow) => Promise<void>, mayFinish: boolean,
): Promise<false | "batch" | "retired"> {
  return fencedAccountWrite(db, { accountId }, async (tx) => {
    const roles = await tx
      .selectDistinct({ role: mailboxes.organizerRole })
      .from(mailboxes)
      .where(and(eq(mailboxes.accountId, accountId), ne(mailboxes.status, "disabled")));
    if (roles.length > 0 && roles.every((r) => r.role !== "organizer")) return false;
    if (await stillAccepted(tx, accountId, a)) return false;
    if (a.ruleId !== null) await lockAccountRuleKeys(tx, accountId);
    const rulesNow = await tx
      .select({
        id: rulesTbl.id,
        createdAt: rulesTbl.createdAt,
        updatedAt: rulesTbl.updatedAt,
        personDecidedAt: rulesTbl.personDecidedAt,
        admittedThreadId: rulesTbl.admittedThreadId,
      })
      .from(rulesTbl)
      .where(
        and(
          eq(rulesTbl.accountId, accountId),
          eq(rulesTbl.kind, "sender"),
          sql`${ruleMatchKeySql(rulesTbl.match)} = ${a.address}`,
        ),
      );
    const mine = rulesNow.find((r) => r.id === a.ruleId);
    if (
      a.ruleId === null
        ? rulesNow.length > 0
        : mine === undefined ||
          rulesNow.length > 1 ||
          mine.personDecidedAt !== null ||
          mine.admittedThreadId !== a.threadId ||
          !sameRuleTimestamp(mine.createdAt, mine.updatedAt)
    )
      return false;
    const placedSince = mine ? gte(messages.createdAt, mine.createdAt) : undefined;
    const onRecord = a.messageIds.length > 0 ? inArray(messages.id, a.messageIds) : undefined;
    const which = placedSince && onRecord ? or(onRecord, placedSince) : (placedSince ?? onRecord);
    const placements = () => tx.select({ messageId: messages.id, observedFolder: folderState.observedFolder })
      .from(folderState)
      .innerJoin(messages, eq(messages.id, folderState.messageId))
      .where(and(
        eq(messages.accountId, accountId),
        eq(sql`lower(${messages.fromAddress})`, a.address),
        isNull(messages.deletedAt),
        sql`not exists (select 1 from ${mailboxes} mb where mb.id = ${messages.mailboxId}
          and (mb.status = 'disabled' or mb.organizer_role <> 'organizer'))`,
        which ?? sql`false`,
        eq(folderState.desiredFolder, OHBOX),
        eq(folderState.lastSetBy, "us"),
        isNull(folderState.decidedAt),
      ))
      .orderBy(asc(messages.id));

    // Keep the rule and admission record available while another batch is owed. On the last
    // batch, the rule and contact writes precede the placement locks in the usual writer order.
    const hasMore = async () => (await placements().limit(1).offset(UNDO_BATCH)).length > 0;
    const finish = mayFinish && (which === undefined || !(await hasMore()));
    const ruleRemoval = finish && mine !== undefined
      ? await deleteUntouchedThreadAdmissionRule(tx, accountId, mine.id, a.address) : undefined;
    if (finish && mine !== undefined && ruleRemoval === undefined) return false;
    const removeContact = finish && a.contactCreated && !wroteTo
      && await removeTaughtContact(tx, accountId, a.address);
    const rows = which === undefined ? [] : await dialect(tx).forUpdate(placements().limit(UNDO_BATCH), {
      of: folderState,
    });
    // An arrival can fill a batch between the two reads. Roll back tentative cleanup and
    // retry it as an ordinary batch that preserves its source.
    if (finish && rows.length === UNDO_BATCH && await hasMore()) throw UNDO_GREW;
    if (rows.length === 0 && !removeContact && ruleRemoval === undefined) return false;
    for (const m of rows) await writePlacement(tx, m);
    await recordChangesTx(tx as unknown as LedgerTx, [
      ...(ruleRemoval === undefined ? [] : [ruleRemoval]),
      ...rows.map((m) => ({
        accountId,
        entityType: "message" as const,
        entityId: m.messageId,
        op: "move" as const,
        meta: { from: OHBOX, to: SCREENER_FOLDER },
      })),
    ]);
    if (!finish) return "batch";
    await tx.insert(auditLog).values({
      accountId,
      action: auditAction(UNDONE_AUDIT),
      payload: {
        // Letters, never an address: the admissions these close, and the letters it returned.
        messageIds: [...new Set([...a.messageIds, ...rows.map((m) => m.messageId)])],
        ruleId: mine?.id ?? null,
        threadId: a.threadId,
        messages: rows.length,
        contactRemoved: removeContact,
      },
      inverse: null,
    });
    return ruleRemoval === undefined ? "batch" : "retired";
  });
}

/** Either side's committed read can settle an arrival that used the withdrawing rule. */
async function recheckRuleAdmissions(
  db: Tx, accountId: string, admission: RuleAdmission, now: Date, messageId?: string,
): Promise<number> {
  const [rule] = await db.select({
    match: rulesTbl.match, admittedThreadId: rulesTbl.admittedThreadId, personDecidedAt: rulesTbl.personDecidedAt,
    createdAt: rulesTbl.createdAt, updatedAt: rulesTbl.updatedAt, enabled: rulesTbl.enabled,
    destination: rulesTbl.destination, provenance: rulesTbl.provenance,
  }).from(rulesTbl).where(and(eq(rulesTbl.accountId, accountId), eq(rulesTbl.id, admission.ruleId))).limit(1);

  const changed = rule !== undefined && (rule.admittedThreadId !== admission.threadId
    || rule.personDecidedAt !== null || rule.provenance !== "promoted"
    || !sameRuleTimestamp(rule.createdAt, rule.updatedAt));
  if (rule && !changed && rule.enabled && rule.destination === OHBOX) {
    const address = ruleMatchKey(rule.match);
    const onRecord = await admissionsOnRecord(db, accountId, admission.threadId);
    if (await stillAccepted(db, accountId, {
      threadId: admission.threadId, address, citedMessageId: onRecord.get(address)?.citedMessageId ?? null,
    })) return 0;
  }

  if (changed) return 0;
  let moved = 0;
  for (;;) {
    const batch = await settleRuleAdmissionBatch(db, accountId, admission, now, messageId);
    moved += batch;
    if (batch < UNDO_BATCH || messageId !== undefined) return moved;
  }
}

async function settleRuleAdmissionBatch(
  db: Tx, accountId: string, admission: RuleAdmission, now: Date, messageId?: string,
): Promise<number> {
  return fencedAccountWrite(db, { accountId }, async (tx) => {
    const rows = await dialect(tx).forUpdate(
      tx.select({ messageId: folderState.messageId, observedFolder: folderState.observedFolder }).from(folderState)
        .innerJoin(messages, eq(messages.id, folderState.messageId))
        .innerJoin(mailboxes, eq(messages.mailboxId, mailboxes.id))
        .where(and(
          eq(folderState.accountId, accountId),
          eq(folderState.admissionRuleId, admission.ruleId),
          eq(folderState.admissionThreadId, admission.threadId),
          messageId === undefined ? undefined : eq(folderState.messageId, messageId),
          OPEN_ADMISSION_PLACEMENT,
          isNull(messages.deletedAt), ne(mailboxes.status, "disabled"), eq(mailboxes.organizerRole, "organizer"),
        )).orderBy(asc(folderState.messageId)).limit(UNDO_BATCH), { of: folderState },
    );
    if (rows.length === 0) return 0;
    for (const row of rows) await writePlacementIntent(tx, row, SCREENER_FOLDER, now);
    await recordChangesTx(tx as unknown as LedgerTx, rows.map((r) => ({
      accountId, entityType: "message", entityId: r.messageId, op: "move",
      meta: { from: OHBOX, to: SCREENER_FOLDER },
    })));
    await tx.insert(auditLog).values({
      accountId, action: auditAction(UNDONE_AUDIT),
      payload: { ...admission, messageIds: rows.map((r) => r.messageId), messages: rows.length, contactRemoved: false },
      inverse: null,
    });
    return rows.length;
  });
}

async function removeTaughtContact(tx: Tx, accountId: string, address: string): Promise<boolean> {
  const [contact] = await tx
    .select({ id: contactsTbl.id, name: contactsTbl.name })
    .from(contactsTbl)
    .where(and(eq(contactsTbl.accountId, accountId), eq(sql`lower(${contactsTbl.address})`, address)));
  const noted =
    contact === undefined
      ? 0
      : (
          await tx
            .select({ id: contactNotes.id })
            .from(contactNotes)
            .where(and(eq(contactNotes.accountId, accountId), eq(contactNotes.contactId, contact.id)))
            .limit(1)
        ).length;
  /* A name or a note is the person's hand on the CONTACT, never a decision about the rule: the contact
     stays, while the rule this arm wrote goes and the letters wait again as for everyone else. */
  const handOnContact = contact !== undefined && ((contact.name ?? "").trim() !== "" || noted > 0);
  const removed =
    contact !== undefined && !handOnContact
      ? await tx
          .delete(contactsTbl)
          .where(
            and(
              eq(contactsTbl.accountId, accountId),
              eq(contactsTbl.id, contact.id),
              eq(contactsTbl.source, "thread_admission"),
              sql`trim(coalesce(${contactsTbl.name}, '')) = ''`,
              sql`not exists (select 1 from ${contactNotes} where ${contactNotes.contactId} = ${contact.id})`,
            ),
          )
          .returning({ id: contactsTbl.id })
      : [];
  return removed.length > 0;
}

/** The caller locks settings before any mailbox row and publishes the change with its folder changes. */
export async function retireFolderPreferences(
  tx: LedgerTx,
  accountId: string,
  removed: ReadonlySet<string>,
  replacement?: string,
) {
  if (!removed.size) return false;
  const now = new Date();
  const raw = (await readAccountSettings(tx, accountId))?.uiPreferences;
  if (!isPreferenceDocument(raw)) return false;
  const known = readUiPreferences(raw).entries;
  const entries = { ...raw.entries };
  let changed = false;
  for (const member of ["folderBranches", "folderPins"] as const) {
    const entry = known[member];
    if (!Array.isArray(entry?.value) || !entry.value.some((id) => removed.has(id))) continue;
    const value = [...new Set(entry.value.flatMap((id) => (removed.has(id) ? (replacement ?? []) : id)))];
    entries[member] = { value, stamp: Math.max(now.getTime(), entry.stamp + 1) };
    changed = true;
  }
  if (changed)
    await tx
      .update(accountSettings)
      .set({ uiPreferences: { ...raw, entries }, updatedAt: now })
      .where(eq(accountSettings.accountId, accountId));
  return changed;
}

export const { probeThreadAnchors, repairThreadAnchors, safeAnchorGroup }: ReturnType<typeof threadAnchorResolver> = threadAnchorResolver?.({
  participantLimit: MAX_THREAD_PARTICIPANTS,
  resolveMissing: async (tx, accountId, row, step) => {
    const result = await resolveThread(new DrizzleRepo(tx as never, undefined, step), {
      accountId,
      messageId: row.id,
      messageIdHeader: row.own,
      headers: { "in-reply-to": headerLines(row.reply), references: headerLines(row.refs) },
      subject: row.subject,
      participants: row.from ? [{ address: row.from, name: null }] : [],
      date: row.date,
      emitMessageUpdate: true,
    });
    return result.changes;
  },
  candidatesOf: (own, reply, refs) =>
    orderedReferenceIds(own, parseMessageIds(headerLines(reply)), parseMessageIds(headerLines(refs))),
  sentCounterparty: (folder, recorded, to, cc, sender) =>
    !isSentFolderOf(folder, recorded) || [...addressesOf(to), ...addressesOf(cc)].includes(sender.trim().toLowerCase()),
}) ?? {};

// Screener reads shared by the service and the account-bound worker sample.

interface RelayColumns { fromAddress: SQL; fromName: SQL; subject: SQL; snippet: SQL }

const OWN_COLUMNS = (): RelayColumns => ({
  fromAddress: sql`${messages.fromAddress}`, fromName: sql`${messages.fromName}`,
  subject: sql`${messages.subject}`, snippet: sql`${messages.snippet}`,
});

/**
 * WHETHER THE ADDRESS IS UNDER A RELAY DOMAIN — the cheap half, on the address alone. Every arm of
 * {@link relayShareSql} needs it (a notification sender, a "via" name and Dropbox all name a relay
 * domain), so a letter that fails it is no relay share, and the costly word tests on its name,
 * subject and snippet never run for it.
 */
function relayDomainSql(fromAddress: SQL, d?: ReturnType<typeof dialect>): SQL {
  const address = sql`rtrim(lower(trim(${fromAddress})), '.')`;
  const patterns = SHARE_RELAYS.flatMap((domain) => ["%@" + domain, "%." + domain]);
  // Reject unrelated senders with one fixed-width suffix lookup. A suffix
  // alone never admits a relay: the full domain and boundary must match.
  if (d?.name === "pg") {
    const width = Math.min(...SHARE_RELAYS.map((domain) => domain.length));
    const suffixes = [...new Set(SHARE_RELAYS.map((domain) => domain.slice(-width)))];
    return pgOnly(sql`(case when right(${address}, ${width}) in (${sql.join(suffixes.map((s) => sql`${s}`), sql`, `)})
      then ${address} like any(array[${sql.join(patterns.map((pattern) => sql`${pattern}`), sql`, `)}])
      else false end)`);
  }
  return sql`(${sql.join(patterns.map((pattern) => sql`${address} like ${pattern}`), sql` or `)})`;
}

/**
 * The queue and release offer use the same relay names and notification patterns as the gate.
 * Guarded by {@link relayDomainSql}: 2.1.28 evaluated the word tests (thirteen nested `replace`s
 * per field, one copy per phrase) for every held letter, a third of the queue statement's time.
 * With the dialect named, Postgres turns an unrelated address away by its last letters alone.
 */
export function relayShareSql(cols: RelayColumns = OWN_COLUMNS(), d?: ReturnType<typeof dialect>): SQL {
  return sql`(case when ${relayDomainSql(cols.fromAddress, d)} then ${relayShareWordsSql(cols)} else false end)`;
}

/**
 * {@link relayShareSql} for a window's argument: only `id` and `from_address` are read from the
 * row, so the window's sort carries no name, subject or snippet (the width `heldSenderKeys` keeps
 * out of it), and the letter's words are read by id only under a relay domain.
 */
export function relayShareOfRowSql(d: ReturnType<typeof dialect>, id: SQL, fromAddress: SQL): SQL {
  const rs = sql.identifier("relay_row");
  type RelayColumn = (typeof messages)["fromAddress" | "fromName" | "subject" | "snippet" | "id"];
  const col = (column: RelayColumn) => sql`${rs}.${sql.identifier(column.name)}`;
  const own = relayShareWordsSql({
    fromAddress: col(messages.fromAddress), fromName: col(messages.fromName),
    subject: col(messages.subject), snippet: col(messages.snippet),
  });
  return sql`(${relayDomainSql(fromAddress, d)} and exists (select 1 from ${messages} ${rs}
    where ${col(messages.id)} = ${id} and ${own}))`;
}

/** A relay is a sender with a live share notice in the Inbox or Screener. */
export function relaySenderSql(d: ReturnType<typeof dialect>, accountId: string, fromAddress: SQL, gone: readonly string[]): SQL {
  const live = notGoneSql(d, sql`rs.mailbox_id`, gone);
  const words = relayShareWordsSql({
    fromAddress: sql`rs.from_address`, fromName: sql`rs.from_name`, subject: sql`rs.subject`, snippet: sql`rs.snippet`,
  });
  const source = sql`from messages rs join folder_state rf on rf.message_id = rs.id
    where rs.account_id = ${d.castUuid(accountId)}
      and rs.deleted_at is null ${live ? sql`and ${live}` : sql``}
      and rf.desired_folder in ('INBOX', 'ohmail/Screener')`;
  // Under row security Postgres cannot seek by lower(from_address). Build the
  // set once, only if a held letter needs it. The device can seek directly.
  const sender = sql`lower(${fromAddress})`;
  const relayed = d.name === "pg"
    ? sql`(${sender} in (select lower(rs.from_address) ${source}
        and case when ${relayDomainSql(sql`rs.from_address`, d)} then ${words} else false end)) is true`
    : sql`exists (select 1 ${source} and lower(rs.from_address) = ${sender} and ${words})`;
  return sql`(case when ${relayDomainSql(fromAddress, d)} then ${relayed} else false end)`;
}

function relayShareWordsSql(cols: RelayColumns): SQL {
  const words = (input: SQL) => {
    let text = sql`lower(${input})`;
    for (const mark of SHARE_MARKS) text = sql`replace(${text}, ${mark}, ' ')`;
    return sql`(' ' || ${text} || ' ')`;
  };
  const name = words(sql`coalesce(${cols.fromName}, '')`);
  const text = words(sql`${cols.subject} || '  ' || ${cols.snippet}`);
  const address = sql`rtrim(lower(trim(${cols.fromAddress})), '.')`;
  const domains = SHARE_RELAYS.map(
    (domain) => sql`(${address} like ${"%@" + domain} or ${address} like ${"%." + domain})`,
  );
  const dropbox = sql`(${address} like '%@dropbox.com' or ${address} like '%.dropbox.com'
    or ${address} like '%@dropboxmail.com' or ${address} like '%.dropboxmail.com')`;
  const notices = NOTIFICATIONS.map(({ domain, local, relay }) => {
    const pattern = local.replaceAll("_", "!_") + (local === "dse_na" ? "%" : "") + "@";
    const sender = sql`(${address} like ${pattern + domain} escape '!' or ${address} like ${pattern + "%." + domain} escape '!')`;
    return { sender, dedicated: !!relay.notificationOnly };
  });
  const markers = SHARE_PHRASES.map((phrase) => sql`${text} like ${"% " + phrase + " %"}`);
  const invitation = (field: SQL) =>
    sql`(${field} like '% shared with you %' or ${field} like '% shared % with you %')`;
  markers.push(sql`(${text} like '% shared %' and (not ${dropbox} or
    ${invitation(words(cols.subject))} or ${invitation(words(cols.snippet))}))`);
  const any = (dedicated: boolean) =>
    sql.join(
      notices.filter((n) => n.dedicated === dedicated).map((n) => n.sender),
      sql` or `,
    );
  return sql`(case when ${any(true)} then true
    when ${name} like '% via %' then (${sql.join(domains, sql` or `)})
    when ${dropbox} and (${name} like '% transfer %' or ${text} like '% transfer %') then true
    when ${dropbox} or ${any(false)} then (${sql.join(markers, sql` or `)})
    else false end)`;
}

/**
 * WHOSE WINDOW SCREENS EACH MAILBOX. The window belongs to a mailbox's ORGANIZER: on
 * a mailbox this install organizes it is the account's own row (`own`); on one it reads, it is the
 * window the organizer published in its settings document, read off this install's mirror
 * (`organizer`). With no mirrored document (`unread`) or one that states no window (`unstated`) the
 * folder is listed whole and the source says why. The reader's own row is never applied to a
 * mailbox it does not organize. Mirror only, no dial: a request opens no IMAP.
 */
export type WindowSource = "own" | "organizer" | "unread" | "unstated";

export interface EffectiveScreeningWindow {
  baselineAt: string | null;
  dormancyDays: number;
  scope: ScreeningScope;
  source: WindowSource;
  /** Who organizes the mailbox, on a mailbox this install reads; `null` on its own. */
  holder: OrganizedBy | null;
  /** When the mirrored document was read, where one is; `null` otherwise. */
  asOf: string | null;
}

/** The folder whole: what `unread` and `unstated` resolve to — no date retires anybody. */
const FOLDER_WHOLE = { baselineAt: null, dormancyDays: DEFAULT_DORMANCY_DAYS, scope: "all_time" as const };

/**
 * The envelope's window, well-formed only — the mirror stores what the parser kept. Its baseline is the
 * cutoff the queue and the count bind, from a copy anyone can write: a stated instant only, from 1970 on
 * and not after `notAfterMs` ({@link isStatedInstant}), also where an earlier build's parser kept another.
 */
function publishedWindow(doc: unknown, notAfterMs: number): Pick<EffectiveScreeningWindow, "baselineAt" | "dormancyDays" | "scope"> | null {
  const s = typeof doc === "object" && doc !== null ? (doc as { screening?: unknown }).screening : undefined;
  if (typeof s !== "object" || s === null) return null;
  const o = s as Record<string, unknown>;
  const days = o.dormancyDays;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1) return null;
  if (o.scope !== "window" && o.scope !== "all_time") return null;
  if (o.baselineAt !== null && !isStatedInstant(o.baselineAt, notAfterMs)) return null;
  return { baselineAt: o.baselineAt as string | null, dormancyDays: days, scope: o.scope };
}

/**
 * ONE QUERY over the account's mailboxes LEFT JOIN the mirror (the account column in the join
 * predicate: the mirror is keyed by mailbox alone), plus one `account_settings` read.
 */
export async function effectiveScreeningWindows(
  ctx: { db: Tx; accountId: string; now(): Date }, db: Tx = ctx.db, gone?: string[],
): Promise<Map<string, EffectiveScreeningWindow>> {
  const rows = await db.select({
    id: mailboxes.id,
    ...(gone ? { status: mailboxes.status, disabledReason: mailboxes.disabledReason, erasureDoneAt: mailboxes.erasureDoneAt } : {}),
    role: mailboxes.organizerRole,
    kind: mailboxes.organizedByKind,
    name: mailboxes.organizedByName,
    since: mailboxes.organizedSince,
    doc: mailboxProfileMirror.doc,
    readAt: mailboxProfileMirror.readAt,
  })
    .from(mailboxes)
    .leftJoin(mailboxProfileMirror, and(
      eq(mailboxProfileMirror.mailboxId, mailboxes.id),
      eq(mailboxProfileMirror.accountId, ctx.accountId),
    ))
    .where(eq(mailboxes.accountId, ctx.accountId));
  const [own] = await db.select({
    baselineAt: accountSettings.screeningBaselineAt,
    dormancyDays: accountSettings.dormancyDays,
    scope: accountSettings.screeningScope,
  }).from(accountSettings).where(eq(accountSettings.accountId, ctx.accountId)).limit(1);
  const ownDays = own?.dormancyDays;
  const ownWindow = {
    baselineAt: own?.baselineAt == null ? null : new Date(own.baselineAt).toISOString(),
    dormancyDays: typeof ownDays === "number" && ownDays > 0 ? ownDays : DEFAULT_DORMANCY_DAYS,
    scope: own?.scope === "all_time" ? "all_time" as const : "window" as const,
  };

  // The latest baseline a copy may state here: two clocks differ by at most the lease's skew bound.
  const notAfterMs = ctx.now().getTime() + clockSkewBoundMs(DEFAULT_STALE_AFTER_MS);
  const out = new Map<string, EffectiveScreeningWindow>();
  for (const r of rows) {
    if (gone && r.status !== undefined && !mailboxCountsAsOwn({
      status: r.status, disabledReason: r.disabledReason ?? null, erasureDoneAt: r.erasureDoneAt ?? null,
    })) gone.push(r.id);
    const role = isOrganizerRole(r.role) ? r.role : "reader";
    if (role === "organizer") {
      out.set(r.id, { ...ownWindow, source: "own", holder: null, asOf: null });
      continue;
    }
    const holder: OrganizedBy = {
      kind: isOrganizerKind(r.kind) ? r.kind : null,
      name: r.name ?? null,
      since: r.since ? new Date(r.since).toISOString() : null,
    };
    const asOf = r.readAt == null ? null : new Date(r.readAt).toISOString();
    if (r.doc == null) {
      out.set(r.id, { ...FOLDER_WHOLE, source: "unread", holder, asOf: null });
      continue;
    }
    const published = publishedWindow(r.doc, notAfterMs);
    out.set(r.id, published === null
      ? { ...FOLDER_WHOLE, source: "unstated", holder, asOf }
      : { ...published, source: "organizer", holder, asOf });
  }
  return out;
}

export function screeningFacts(w: EffectiveScreeningWindow, now: Date): CutlineFacts {
  return {
    baselineAt: w.baselineAt === null ? null : new Date(w.baselineAt),
    dormancyDays: w.dormancyDays, scope: w.scope, now,
  };
}

interface WaitingContext {
  db: Tx;
  accountId: string;
  now(): Date;
}

/**
 * 48 hours: wide enough that no time-zone spelling, DST shift or ordinarily delayed delivery
 * (greylisting, a provider outage, a weekend retry queue) ever trips it — those live in minutes
 * to hours. A `Date:` further than this from a KNOWN arrival is not "when this mail happened":
 * calendar systems stamp an event's creation era, forwards and re-sends carry the original's
 * date, and a stranger writes whatever they like. Position follows arrival then; the header is
 * still what every surface SHOWS, unless it is later than the sort instant (`messageDisplayTime`).
 */
export const SORT_TOLERANCE_MS = 48 * 60 * 60 * 1000;

/**
 * The row's sorting instant — {@link MessageDTO.sortAt}. `undefined` when arrival was never
 * recorded (rows before mail 0119): the header keeps deciding, exactly the pre-field order.
 * With a known arrival: the header while it lies at or before the arrival and within
 * {@link SORT_TOLERANCE_MS} of it (the sender's finer, meaningful instant), else the arrival
 * itself. A header after its arrival is a lie outright (no letter is written after it arrived,
 * the IMAP adapter's own `arrivalKey` rule); a months-old one is a calendar stamp or a re-send.
 * Pure and exported so the clamp is watchable without a database round trip.
 */
export function sortAtOf(date: Date | null | undefined, arrivedAt: Date | null | undefined): string | undefined {
  // `== null`: a hand-built row (several direct-projection tests) leaves the field ABSENT, and
  // absent must mean exactly what NULL means — "arrival not recorded", never a throw.
  if (arrivedAt == null || Number.isNaN(arrivedAt.getTime())) return undefined;
  if (date == null || Number.isNaN(date.getTime())) return arrivedAt.toISOString();
  const behind = arrivedAt.getTime() - date.getTime();
  return behind >= 0 && behind <= SORT_TOLERANCE_MS
    ? date.toISOString()
    : arrivedAt.toISOString();
}

/** The sender count and list share their selection with the worker's read-only sample. */
export class WaitingReader {
  constructor(
    private readonly relations?: (db: Tx) => Promise<AccountRelations>,
    private readonly localPending?: (d: ReturnType<typeof dialect>, source: SQL,
      rule: { kind: SQL; match: SQL; destination: SQL }, sender: SQL) => SQL,
  ) {}

  protected waitingCountQuery(ctx: WaitingContext, held: ReturnType<WaitingReader["heldSenderKeys"]>,
    cutline: CutlineSet, gone: readonly string[]) {
    const { reps, d, sets } = held;
    // scoped-by: the representatives come from heldWindow, which filters by account and mailbox.
    return ctx.db.select({ total: sql`count(*)` }).from(reps).where(and(
      ...this.waitingFilters(ctx, held, cutline, gone, sets !== undefined),
      sql`not ${this.decisionInFlightSql(ctx, d, sql`lower(${reps.fromAddress})`)}`,
    ));
  }

  /**
   * THE SAME WINDOW, CARRYING ONLY WHAT THE QUEUE'S FILTERS AND ORDER READ — the page joins its own
   * rows back by id. The window sorts every held message of the account; carried whole (subject,
   * snippet, locator) that sort left memory for disk on a large mailbox (74k: 12k held rows, 6 MB).
   */
  protected heldSenderKeys(ctx: WaitingContext, mailboxId: string | undefined, cutline: CutlineSet | undefined, gone: readonly string[]) {
    // A mailbox narrows the held rows only; activity, decided and own stay account-wide.
    const { d, filters, window } = this.heldWindow(ctx, mailboxId === undefined ? undefined : eq(messages.mailboxId, mailboxId), cutline, gone);
    // Start with the held folder. Otherwise Postgres can check the cutline and
    // review status of every message before it joins the held ids.
    const held = d.name === "pg" && onServerPool(ctx.db)
      ? ctx.db.select({
        messageId: sql<string>`${messages.id}`.as("id"),
        fromAddress: sql<string>`${messages.fromAddress}`.as("from_address"), ...window,
      }).from(folderState).innerJoin(pgOnly(sql`lateral (
        select id, account_id, mailbox_id, from_address, date, created_at, arrived_at, unread,
          deleted_at, sender_check, sender_check_by, sender_check_brand, unconfirmed_hold
        from ${messages} where account_id = ${ctx.accountId} and id = ${folderState.messageId} limit 1
      ) as messages`), sql`true`)
      : ctx.db.select({ messageId: messages.id, fromAddress: messages.fromAddress, ...window })
        .from(messages).innerJoin(folderState, eq(folderState.messageId, messages.id));
    const dated = cutline ? held.leftJoin(mailboxes, and(
      eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, ctx.accountId),
    )) : held;
    const rows = dated.where(and(...filters));
    // The CTE reference supplies typed columns; the page spells out its materialized body below.
    // scoped-by: `rows` inherits heldWindow's messages.accountId filter for ctx.accountId.
    // Server roles use the materialized sets. The device store can seek by sender and date.
    const sets = d.name === "pg" && onServerPool(ctx.db) ? cutline : undefined;
    const reps = sets ? ctx.db.$with("reps").as(ctx.db.select().from(rows.as("ranked"))) : rows.as("reps");
    return { reps, rows, d, sets };
  }

  /**
   * The window's predicate and its four columns, ONE definition for both projections above. A
   * `gone` mailbox's held rows are not in it: no representative, mark, arrival or total of theirs.
   */
  protected heldWindow(ctx: WaitingContext, extra: SQL | undefined, cutline: CutlineSet | undefined, gone: readonly string[]) {
    const d = dialect(ctx.db);
    // The one sort key (`@trafficflow/db#heldSortKey`): the header, else the mailbox's arrival —
    // the two worker passes choose the same representative by it.
    const sortKey = heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` });
    const sender = sql`lower(${messages.fromAddress})`;
    const filters: SQL[] = [
      eq(messages.accountId, ctx.accountId),
      eq(folderState.desiredFolder, SCREENER_FOLDER),
      // Mail 0065: a held message whose every watched copy was expunged is tombstoned by the
      // reaper, applied where the representative is CHOSEN — a tombstoned newest message must not
      // stand in for a sender whose older mail is live.
      isNull(messages.deletedAt),
    ];
    // The Postgres placement has the message's account; older device rows can have no account.
    if (d.name === "pg") filters.push(eq(folderState.accountId, ctx.accountId));
    const live = notGoneSql(d, messages.mailboxId, gone);
    if (live) filters.push(live);
    if (extra) filters.push(extra);
    // Moves into the Screener also stamp ordinary holds. Only a stamped
    // relay needs the account's share history to retire its letter.
    const mixed = relaySenderSql(d, ctx.accountId, sql`${messages.fromAddress}`, gone);
    filters.push(sql`case when ${folderState.decidedAt} is null then true else not ${mixed} end`);
    const relay = relayShareOfRowSql(d, sql`${messages.id}`, sql`${messages.fromAddress}`);
    const review = hasScreenerReview(messages.accountId, messages.id);
    const row = {
      folder: sql`${folderState.desiredFolder}`, deletedAt: sql`${messages.deletedAt}`, date: sql`${messages.date}`,
      arrivedAt: sql`${messages.arrivedAt}`, recordedAt: sql`${messages.createdAt}`, mailboxId: sql`${messages.mailboxId}`,
      importDone: sql`${mailboxes.initialImportCompletedAt}`,
    };
    const arrival = cutline && heldArrivedInsideSql(d, row, cutline);
    const active = cutline && activeSenderMessageSql(d, cutline, {
      at: cutlineInstant({ date: row.date, arrivedAt: row.recordedAt }),
      unread: sql`${messages.unread}`, mailboxId: row.mailboxId,
    });
    // Without a provider arrival or an ingest check, only a letter recorded
    // strictly after the first import finished can use the store's clock.
    const recorded = cutline ? activeSenderMessageSql(d, cutline, {
      at: row.recordedAt, unread: sql`false`, mailboxId: row.mailboxId,
    }) : sql`true`;
    const undated = cutline ? sql`(${row.arrivedAt} is null and ${messages.senderCheckBy} is null and ${recorded}
      and ${row.importDone} is not null and ${row.recordedAt} > ${row.importDone})` : sql`false`;
    if (cutline) {
      // Qualify each letter before ranking. Mail elsewhere cannot revive an old hold.
      const claim = heldClaimInsideSql(d, {
        ...row, senderCheck: sql`${messages.senderCheck}`, by: sql`${messages.senderCheckBy}`,
        unconfirmed: sql`${messages.unconfirmedHold}`,
      }, cutline);
      // Only a share notice may substitute its recording time for a missing arrival.
      filters.push(sql`(${active} or ${arrival} or ${claim} or ${review} or (${undated} and ${relay}))`);
    }
    // Only this notice can override a decision about the service.
    const individual = sql`(${messages.unconfirmedHold} is true or ${undated})`;
    // A newer invoice must not stand in for a held share with an older Date.
    const sharePriority = sql<number>`case when ${individual} and ${relay} then 1 else 0 end`;
    const window = {
      relay: sharePriority.as("relay_share"),
      // Decoded by the column's own reader, so the cursor carries the key the page sorted by.
      sortKey: sortKey.mapWith(messages.date).as("sort_key"),
      rank: sql<number>`row_number() over (
        partition by ${sender} order by ${sharePriority} desc, ${sortKey} desc, ${messages.id} desc
      )`.as("rank"),
      /* THE IDENTITY FACT FOR THE SENDER, over the same partition (mail 0148): any held message
         marked, and the brand of the newest marked one. A max of a case and a first_value, which
         both stores spell alike — a pg-only `bool_or` would break the phone's queue. A letter held
         for want of confirmation (mail 0176) marks the sender too, with no brand: `sender_held`. */
      senderMarked: sql<number>`max(case when ${heldForIdentitySql({ senderCheck: messages.senderCheck, unconfirmed: messages.unconfirmedHold })} then 1 else 0 end) over (
        partition by ${sender}
      )`.as("sender_marked"),
      reviewHeld: sql<number>`max(case when ${review} then 1 else 0 end)
        over (partition by ${sender})`.as("review_held"),
      senderHeld: sql<number>`max(case when ${messages.unconfirmedHold} is true then 1 else 0 end) over (
        partition by ${sender}
      )`.as("sender_held"),
      senderMarkedBrand: sql<string | null>`first_value(${messages.senderCheckBrand}) over (
        partition by ${sender}
        order by case when ${messages.senderCheck} = 'impersonation' then 1 else 0 end desc, ${sortKey} desc, ${messages.id} desc
      )`.as("sender_marked_brand"),
      /* A held letter is already in a presented folder. For its sender, unread or recent
         held mail can answer the activity check without visiting the other folders. */
      heldActive: (d.name === "pg" && active
        ? sql<number>`max(case when ${active} then 1 else 0 end) over (partition by ${sender})`
        : sql<number>`0`).as("held_active"),
      heldArrival: (arrival
        ? sql<number>`max(case when ${arrival} then 1 else 0 end) over (partition by ${sender})`
        : sql<number>`0`).as("held_arrival"),
    };
    return { d, sortKey, filters, window };
  }

  protected async waitingSelection(ctx: WaitingContext, opts: {
    after: { time: number; messageId: string } | null; cutline?: CutlineSet;
    withTotal?: boolean; mailboxId?: string; gone: readonly string[];
  }) {
    const held = this.heldSenderKeys(ctx, opts.mailboxId, opts.cutline, opts.gone);
    const { reps, d, sets } = held;

    /* ── THE CUTLINE, WITH THE RANK AND BEFORE THE LIMIT ────────────────────────────────────
     *
     * A retired sender must not occupy a row of the page, so it is a WHERE and not a filter over
     * the result. Out here beside the rank rather than inside the window: the test is about the
     * SENDER, so it is invariant across their held rows and cannot change which message
     * represents them, and the correlated read then runs once per representative rather than once
     * per held message. `senderIsActiveSql` is the SAME expression `cutlineCounts` counts
     * through — that is what makes this list and the count beside it one rule rather than two
     * that happen to agree.
     */
    /* A SENDER THIS ACCOUNT ALREADY KNOWS IS NOT A FIRST-TIME SENDER. Beside the cutline and not
       folded into it: the cutline asks whether a sender is worth ASKING about, this asks whether
       they were already ANSWERED. UNCONDITIONAL, unlike `active` — the cutline is a SETTING a
       caller may not have read, and this is not. Their held mail is not hidden by it: the
       held-releases surface and the gate-release pass both reach the rows this excludes. */
    /* THE TOTAL RIDES THE PAGE: a window over the filtered queue is computed before the ORDER BY
       and the LIMIT, so it counts every waiting sender the page's own predicate admits, less the
       in-flight ones. A second statement re-ran the whole window and its filters (74k: ~250 ms). */
    const waitingTotal = opts.withTotal
      ? sql<number | string>`sum(case when ${this.decisionInFlightSql(ctx, d, sql`lower(${reps.fromAddress})`)} then 0 else 1 end) over ()`
        .as("waiting_total")
      : sql<null>`null`.as("waiting_total");
    // scoped-by: `reps` is the account-scoped messages subquery (eq messages.accountId, ctx.accountId)
    const picked = ctx.db.select({
      messageId: reps.messageId, sortKey: reps.sortKey, senderMarked: reps.senderMarked,
      senderMarkedBrand: reps.senderMarkedBrand, senderHeld: reps.senderHeld, waitingTotal,
    }).from(reps).where(and(
        ...this.waitingFilters(ctx, held, opts.cutline, opts.gone, sets !== undefined),
        opts.after
          // Row comparison, which is the `date desc, id desc` keyset written as one expression:
          // strictly "older" than the cursor tuple, with the id breaking a shared date. Bound
          // through the seam so the comparison is the STORE's ordering of its own timestamp and id
          // types, not a string comparison that happens to agree with it.
          ? sql`(${reps.sortKey}, ${reps.messageId}) < (${d.ts(new Date(opts.after.time))}, ${d.castUuid(opts.after.messageId)})`
          : undefined,
      ))
      .orderBy(desc(reps.sortKey), desc(reps.messageId));
    const withSets = await this.waitingSets(ctx, held, sets, opts.gone);
    return { held, picked, withSets };
  }

  // Compare the count and the unpaged list in one snapshot. Only a bounded set of
  // representatives needs the independent letter decision, including omitted senders.
  async sampleWaiting(ctx: WaitingContext) {
    const gone: string[] = [];
    const windows = await effectiveScreeningWindows(ctx, ctx.db, gone);
    if (!windows.size) throw new Error("no visible mailbox for a duty account");
    const cutline = new Map([...windows].map(([id, w]) => [id, resolveCutline(screeningFacts(w, ctx.now()))]));
    const { held, picked, withSets } = await this.waitingSelection(ctx, {
      after: null, cutline, gone,
    });
    const { d, sets } = held;
    if (!sets) throw new Error("waiting sample requires the server pool");
    const count = this.waitingCountQuery(ctx, held, cutline, gone);
    const sender = sql`lower(r.from_address)`;
    // scoped-by: both CTEs read the account's held window. No message content leaves the store.
    const rows = await d.exec(ctx.db, sql`${withSets},
      listed as materialized (select id from (${picked}) p),
      candidates as materialized (
        select r.*, l.id is not null as listed, ${this.decisionInFlightSql(ctx, d, sender)} as pending
        from reps r left join listed l on l.id = r.id
      )
      select (${count.getSQL()}) as expected, (select count(*) from candidates where listed and not pending) as actual,
        r.listed, m.mailbox_id, m.date, m.arrived_at, m.created_at, m.unread,
        b.initial_import_completed_at, r.review_held, r.relay_share, m.unconfirmed_hold,
        m.sender_check = 'impersonation' as marked, m.sender_check_by,
        ${senderIsOwnSql(d, ctx.accountId, sender)} as own, ${senderIsDecidedSql(d, ctx.accountId, sender)} as decided,
        case when r.sender_marked = 1 then ${sender} in (select sender from claimed_senders) else false end
      from candidates r
      join messages m on m.id = r.id and m.account_id = ${d.castUuid(ctx.accountId)}
      join mailboxes b on b.id = m.mailbox_id and b.account_id = m.account_id
      where not r.pending order by r.sort_key desc, r.id desc limit 100`);
    const instant = (v: unknown) => v == null ? null : new Date(String(v));
    return {
      count: Number(rows[0]?.[0] ?? 0), listed: Number(rows[0]?.[1] ?? 0),
      candidates: rows.map(([, , listed, id, date, arrival, created, unread, done, review, relay, hold, marked, by, own, decided, claim]) => {
        const mailboxId = String(id);
        const window = cutline.get(mailboxId);
        if (!window) throw new Error("missing screening window");
        // Share classification is already resolved. A checked non-share must never
        // ask the decision to infer a share from the absent message content.
        const senderCheck = marked
          ? { reason: "impersonation" as const, by: by === "ingest" || by === "backfill" ? by : undefined }
          : Number(relay) === 1 ? undefined : null;
        return { listed: Boolean(listed), facts: {
          window: { ...window, cutoff: window.cutoff.getTime() },
          letter: { mailboxId, folder: SCREENER_FOLDER, unread: Boolean(unread),
            date: instant(date)?.toISOString() ?? null, sortAt: sortAtOf(instant(date), instant(arrival)),
            arrivedAt: instant(created)!.toISOString(), unconfirmedHold: Boolean(hold), senderCheck },
          imports: { [mailboxId]: instant(done)?.toISOString() ?? null },
          active: true, own: Boolean(own), review: Number(review) === 1, share: Number(relay) === 1,
          standing: decided ? "INBOX" as const : null, heldClaim: Boolean(claim),
          personSkip: Boolean(decided) && !claim,
        } };
      }),
    };
  }

  protected async waitingSets(
    ctx: WaitingContext, held: ReturnType<WaitingReader["heldSenderKeys"]>,
    cutline: CutlineSet | undefined, gone: readonly string[],
  ): Promise<SQL> {
    if (!cutline) return sql``;
    const { d } = held;
    const relations = await this.relations?.(ctx.db);
    const letters = relations?.through === "views" ? sql.raw(relations.messages) : undefined;
    // Both projections use the same materialized representatives. Activity is needed only
    // for senders whose held rows did not already answer the cutline.
    const candidates = sql`select lower(from_address) from reps where held_active = 0 and held_arrival = 0`;
    return sql`with reps as materialized (select * from (${held.rows}) ranked where rank = 1),
      active_senders as materialized (${activeSenderKeysSql(d, ctx.accountId, cutline, gone, candidates, letters)}),
      claimed_senders as materialized (${heldClaimKeysSql(d, ctx.accountId, cutline, SCREENING_AUTH_VERDICTS, gone, letters)})`;
  }

  /**
   * THE PAGE'S OWN FILTERS — representative, cutline, decided, own — which the page's `total`
   * counts through as well, so `total` and a walk of every page are one predicate.
   */
  private waitingFilters(
    ctx: WaitingContext, held: ReturnType<WaitingReader["heldSenderKeys"]>, cutline: CutlineSet | undefined,
    gone: readonly string[], useSets: boolean,
  ): Array<SQL | undefined> {
    const { reps, d } = held;
    const sender = sql`lower(${reps.fromAddress})`;
    // A held claim that keeps its sender waiting (`heldClaimWaitsSql`): dated by who wrote the fact,
    // never by its Date, and skipped for a person's consent only where the gate would not hold it now.
    // Such a claim is a live held message marked 'impersonation', a row of the window's partition,
    // so `sender_marked` is 1 wherever one can exist: asked first, the probe skips every other sender.
    const claim = cutline
      ? sql`(case when ${reps.senderMarked} = 1 then
        ${useSets ? sql`${sender} in (select sender from claimed_senders)`
          : senderHasHeldClaimSql(d, ctx.accountId, sender, cutline, SCREENING_AUTH_VERDICTS, gone)}
        else false end)`
      : undefined;
    const active = cutline && (useSets ? sql`${sender} in (select sender from active_senders)` : senderIsActiveSql(d, ctx.accountId, sender, cutline, gone));
    // A held letter that arrived inside the cutline whatever its Date, as the gate dated it.
    const arrival = useSets ? sql`(${reps.heldArrival} = 1 or ${reps.heldActive} = 1)` : sql`${reps.heldArrival} = 1`;
    // The representative's own share has already passed its window before ranking.
    const review = sql`(${reps.reviewHeld} = 1 or ${reps.relay} = 1)`;
    const waiting = senderWaits<SQL>({
      other: sql`not ${senderIsOwnSql(d, ctx.accountId, sender)}`,
      undecided: sql`not ${senderIsDecidedSql(d, ctx.accountId, sender)}`,
      review,
      ...(active && claim ? { activity: { arrival, active, claim } } : {}),
    }, (...terms) => or(...terms)!, (...terms) => and(...terms)!);
    return [eq(reps.rank, 1), waiting];
  }

  /**
   * A DECISION ABOUT THIS SENDER IS IN FLIGHT — `pending`/`sent`, the ones `list` leaves off its
   * pages and names in `pendingDecisions`. A subquery, so no id list leaves the store however many
   * decisions are queued.
   */
  private decisionInFlightSql(ctx: WaitingContext, d: ReturnType<typeof dialect>, sender: SQL): SQL {
    const field = (key: string) => d.jsonText(sql`o.payload`, key);
    const kind = field("scope");
    const match = field("match");
    const destination = field("appliedFolder");
    // scoped-by: `o.account_id` leads the in-flight read (organizer_requests is per account)
    const source = sql`from organizer_requests o
      where o.account_id = ${d.castUuid(ctx.accountId)} and o.state in ('pending', 'sent')`;
    if (d.name === "pg") return ruleSetNamesSenderSql(d, { kind, match, destination }, sender, source);
    if (!this.localPending) throw new Error("missing local pending decision reader");
    return this.localPending(d, source, { kind, match, destination }, sender);
  }
}
