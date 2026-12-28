import {
  planChange, commitChange, adoptPromotedCopy, canonicalDestination, isNewsFolder, isOrganizedFolder, signaturesForCycle, MAX_RAW_MESSAGE_BYTES,
  LEGACY_NEWS_FOLDER, NEWS_FOLDER, normalizeMime, dedupKeysOf, isFingerprintV2DedupKey, newMessageInsertOf, threadKeyOf, dsnVerdict,
  type NormalizedMessage, type InsertMessageInput,
  type BlankRepairMode, type Change, type ChangePlan, type ClassifierPort, type CommitDeps, type CreditGate, type PlanDeps,
  type CycleSignatures, type ImportHold, type Logger, type OhboxPolicy, type PlanSignatures, type ProcessResult,
  type StorageCap,
} from "@trafficflow/core/mail";
import {
  WATCHED_FOLDERS, OHMAIL_FOLDERS, ImapAdapter, MessageGoneError, EpochUnknownError, statesMailboxNonexistent, SameFolderMoveError, StoreRefusedError, StoreUnansweredError, WriteDeclinedError, parseRef, FILING_BATCH_MAX,
  isDestinationMissing, isProviderRefusal, isRefusedCommand, type MoveManyResult,
  epochOf, epochOfRef, epochVerdict, sameEpoch, UNKNOWN_EPOCH, isImapBoundExceeded, makeRef, type Epoch,
  type BudgetStop, type NativeLocator, type ImapCursor, type KnownEntry, type MailboxAdapter, type PersistedFolderCursor,
  newImapTurnDiagnostics, type ImapTurnDiagnostics, type FindLettersAnswer, type FolderKeys, type LetterVerdict,
} from "@trafficflow/core/adapters/imap";
import { LeaseUnavailableError } from "@trafficflow/core/adapters/organizer-lease";
// The role vocabulary lives in `@trafficflow/db` (mail 0083) because both the worker and the
// services layer need one spelling of it and the worker may not import services at runtime —
// `stand-down-sends.ts`'s reason, and the module reaches `schema-mail.js` alone. The one VALUE is
// the erasure refusal the ingest repository raises: `apps/sidecar/src/engine.ts` already imports
// this barrel beside this file, so it adds no module to the engine bundle. `@trafficflow/db/cloud`
// is the half that may not be named here.
import { MailboxErasedError, OWN_MAIL_RELEASE_BATCH } from "@trafficflow/db";
import type { FilingRefusalClass, OrganizerRole, RefundObligationPort } from "@trafficflow/db";
import type { WorkerRepo, DrizzleRepo, PendingFolderState, PendingFlagState, IngestRunContext, IngestRunResult } from "@trafficflow/core/adapters/drizzle-repo";
import { junkLiftSince, recordAppearedSentFolder, recordAppearedTrashFolder } from "@trafficflow/core/adapters/drizzle-repo";
import { ClassifierFaultError } from "./classifier-fault.js";
import {
  DeadLetterLedger, classifyIngestFault, isStoreStatementFault, nextAttemptAfter,
  DETERMINISTIC_MESSAGE_FAILURE_CODES, MAX_MESSAGE_RETRIES_PER_CYCLE,
  type MessageFailureCode,
} from "./dead-letter.js";
import { KNOWN_COLD_PROJECTION_ROWS, KNOWN_WORKING_PAGE_ROWS, KnownSetCache, watchKnownSet } from "./known-set.js";
import {
  completeFiling, junkAuditCode, physicalDestination, specialFoldersOf,
  SPAM_PILE, TOMBSTONE_MAX_PER_CYCLE, type SpecialFolderMap,
} from "./junk-filing.js";
import { junkRestoreDue, junkRestorePass, oweJunkWalk } from "./junk-restore.js";
import { forgetJunkProof, junkProved, junkGonePass } from "./junk-gone.js";
import { trashProved, forgetTrashProof, trashGonePass, TRASH_GONE_PAGE } from "./trash-gone.js";
import { refillStateFor, REFILL_EVERY_MS, storageRefillPass } from "./storage-refill.js";
import { invitationDone, invitationBackfillPass } from "./invitation-backfill.js";
import { blankSettled, blankRepairPass } from "./blank-repair.js";
import { folderOpsPass } from "./folder-ops.js";
import { junkRescuePass } from "./junk-rescue.js";
import { junkAllowedPass, junkLiftDue } from "./junk-allowed.js";
import { newsFoldPass } from "./news-fold.js";
import { legacyNewsRepairPass } from "./news-repair.js";
import {
  RECONCILE_BACKOFF_MINUTES, STALE_FLAG_RETIRES_AT, classifyMoveRefusal, isTransportFailure,
  nextReconcileAttemptAfter,
} from "./reconcile-refusal.js";
/* Re-exported where it has always lived: the ladder's one consumer outside this file is a test
   that reads it off `sync.js`, and moving the definition may not move the name. */
export { nextReconcileAttemptAfter };
import {
  assertMayWriteToMailbox, cycleWriteAuthority, OrganizerStandDownError, organizerFoldersUnavailable, writeDoorOf,
  type MailboxWriteAuthority, type OrganizerWriteAuthority,
} from "./lease.js";

/**
 * The leader fence over mail-bearing writes. One process at a time organizes a mailbox, under an
 * advisory-lock lease per shard; a lease can end mid-cycle and the loser does not learn synchronously.
 * Until this seam, only the mailbox LIFECYCLE columns were fenced — a worker that had lost its shard
 * kept committing messages, advancing cursors, appending `change_log` and issuing IMAP moves beside a
 * new leader. `SyncDeps.fence` is the seam; ABSENT ⇒ unfenced (the standalone desktop engine has no
 * shard to lose, the reconcile cron runs only while no worker leads). Three rules: every database write
 * rides `fencedWrite`/`fencedIngest`, refusing from a FRESH snapshot even after a lock wait (hence
 * transaction-shaped); every IMAP mutation is preceded by `fenceImapMutation` (a fresh check whose residual converges like a crash); and `lost()` is the SYNCHRONOUS tripwire. A refusal aborts the WHOLE cycle.
 */
export class LeaderFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeaderFencedError";
  }
}

/**
 * The mailbox this cycle is reading has been REMOVED — thrown from inside the commit's own
 * transaction by {@link assertMailboxStillHere}, aborting the whole cycle. The lease answers WHO
 * may organize a mailbox, not whether it is still there: a removal landing while an arrival awaited
 * classification left a tombstoned row, an emptied mirror, and the pending ingest committing that
 * message anyway — mail left on the machine. Standalone installs wait the pass out first
 * (`quiesce`); this is the ONLY thing holding on a hosted worker, where the removal happens in
 * another process that cannot wait for anything.
 */
export class MailboxRemovedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailboxRemovedError";
  }
}

/**
 * THE FENCE'S THIRD OUTCOME — the mailbox is not there to write into. Its opening statement takes
 * the mailbox row `FOR UPDATE` already, so reading `status` off that row costs nothing and answers
 * the removal question for every fenced writer at once; the row stays locked for the whole
 * transaction, so a removal that arrives after it either waits for our commit or is already the
 * tombstone we read. The verdict carries the STATUS rather than a decision — {@link
 * refuseRemovedMailbox} is still the one place that says what a status means for a write.
 */
export type FenceVerdict<T> =
  | { fenced: true; removed?: undefined }
  | { fenced: false; removed: string | null }
  | { fenced: false; removed?: undefined; result: T };

/** See the block above. Implemented by the hosted worker; absent everywhere else. */
export interface SyncWriteFence {
  /** TRUE once this process has observed losing its lease — synchronous, checked before work. */
  lost(): boolean;
  /** A fresh read of the leadership record, for mutations that cannot ride a transaction (IMAP). */
  stillLeader(): Promise<boolean>;
  /**
   * Run one write group inside a transaction that has verified — AFTER absorbing any lock
   * wait — that this process still leads its shard AND that the mailbox is still there. `fenced`
   * ⇒ nothing was written; `removed` ⇒ nothing was written either, and it is the mailbox that has
   * gone rather than the lease.
   */
  transaction<T>(
    fn: (repo: DrizzleRepo) => Promise<T>, folderAccountId?: string, ingestAccount?: string, incoming?: string | null,
  ): Promise<FenceVerdict<T>>;
}

/** The label of a build that names none: what a cycle writes when its host passes no {@link SyncDeps.buildVersion}. */
export const UNLABELLED_BUILD = "dev";

export interface SyncDeps {
  /** Account-bound reads made together immediately before this visit. */
  visit?: {
    failures: Awaited<ReturnType<WorkerRepo["listMessageFailures"]>>;
    folders?: Awaited<ReturnType<WorkerRepo["getMailboxFolders"]>>;
    operations: boolean;
    rescues: boolean;
    sweep: boolean;
    pending: boolean;
    junkFolder: string | null;
    trashFolder: string | null;
    sentFolder: string | null;
  };
  repo: WorkerRepo;
  adapter: MailboxAdapter;
  accountId: string;
  mailboxId: string;
  /**
   * What this install is to this mailbox — its ORGANIZER, or a READER of it (mail 0083). Reader sync
   * is a MODE of this one pipeline, never a second loop: same cursor, batch, dedup, commit,
   * `change_log`. What the mode changes is what the cycle is ENTITLED to do. A reader cycle SKIPS
   * `reconcileFolders`, the user-commanded folder-ops pass and the one-time junk sweep (IMAP writes an
   * organizer executes) and — at the composition roots — `ensureFolders`, `sendScheduled`, the
   * kickstart, every retro pass and the profile publish. It KEEPS the ingest (a reader's mirror must
   * GROW), the inbound read-state adopt, the reaper, the dead-letter ledger, every cursor write, and
   * `reconcileFlags` (the reader's ONE IMAP write verb). REQUIRED: an omitted `role` reads as ORGANIZER, and an organizer that is not the organizer is two installs moving one person's mail.
   */
  role: OrganizerRole;
  /** Close admission to new filing decisions before continuing the cycle as a reader. */
  onOrganizerFoldersUnavailable?: () => Promise<void>;
  /**
   * FILE PENDING MOVES BEFORE THE FOLDER WALK. Set by the local door on the first cycle of a drain,
   * so a Move pressed on the phone or the desktop reaches the server before `buildCursor`,
   * `changesSince` and ingest. Absent ⇒ the hosted order, unchanged. A reader skips it like every
   * move; the tail `reconcileMailbox` still runs, and `\Seen` writes stay there.
   */
  fileBeforeWalk?: boolean;
  /** Ingest new INBOX UIDs only. The worker schedules the full walk separately. */
  inboxOnly?: boolean;
  /** A provider-only visit files just the newly committed messages. */
  fileArrivals?: boolean;
  /**
   * THE `\Seen` WRITES ALONE: the tail's `reconcileMailbox` and nothing before it, no walk, no
   * ingest, no other pass. Set by the local door right after a read or unread press, so the press
   * reaches the server without waiting for a drain. Reader entitlement only: an organizer is refused.
   */
  seenOnly?: boolean;
  /** Optional AI classifier (design §5.3). Absent ⇒ Phase-0 routing (no AI branch). */
  classifier?: ClassifierPort;
  readModelConsent?: () => Promise<boolean>;
  consentRefunds?: RefundObligationPort;
  /**
   * The AI spend gate for THIS mailbox's account. Absent ⇒ unmetered.
   *
   * It is per-account and built by the worker's entry point from the MAILBOX ROW's `accountId`,
   * never from config: one worker process serves many accounts, and a gate bound to the wrong
   * one would charge the wrong customer.
   */
  credits?: CreditGate;
  /**
   * The blank repair's mode (`blank-repair.ts`): `off`, `dry` (read and count, write nothing) or
   * `apply`. Absent means apply. Every composition root hands over its configuration's mode
   * (`sync-role-census.test.ts`): the worker and the reconcile backstop read `OHMAIL_BLANK_REPAIR`,
   * the desktop engine the same variable, and the phone passes `off` (its build carries no repair:
   * `apps/sidecar/src/phone/blank-repair.ts`).
   */
  blankRepair?: BlankRepairMode;
  /**
   * The authserv-ids this MAILBOX's own provider signs `Authentication-Results` with —
   * `providerAuthservIds(<the IMAP host this connection dials>)`, resolved where the adapter is built
   * and threaded into `planChange`. REQUIRED, unlike every optional field around it, because for this
   * one the absent-config default IS the dangerous branch: an empty set makes `authVerdictFromHeaders`
   * answer `"unavailable"` for every message, the demote-only branch never fires, and a forged
   * known-contact `From` inherits that contact's Ohbox admission. Optional-with-a-default is how all
   * five production sites shipped inert; a caller that has genuinely decided to trust nothing types
   * `NO_TRUSTED_AUTHSERV_IDS` — the "somebody has to type the empty set" rule.
   */
  trustedAuthservIds: ReadonlySet<string>;
  /**
   * The sender-signature check where {@link trustedAuthservIds} is empty (`PlanDeps.signatures`), with
   * the account's one-click switch resolved per cycle; `null` checks nothing (the phone). REQUIRED on
   * `trustedAuthservIds`'s rule: a root that forgot it would leave a mailbox the row calls confirmable
   * unconfirmed. `sync-role-census.test.ts` names every root. Each cycle plans with a lookup budget
   * of its own (`signaturesForCycle`), never one a root holds.
   */
  signatures: PlanSignatures | null;
  /**
   * The account's managed storage cap, threaded into `commitChange` — REQUIRED, on
   * `trustedAuthservIds`'s exact argument one field up: for a storage cap the absent-config
   * default IS the dangerous branch (a wiring refactor that dropped an optional field would
   * silently unmeter the hosted store), so a caller that has genuinely decided not to meter
   * types `UNMETERED_STORAGE_CAP` — the sidecar's local engine, the self-host worker, and
   * every test that is not about the cap. The hosted worker resolves it per account per cycle
   * (`index.ts`, from the subscription row via `storageCapOf`) — one read, not one per
   * message, on `screeningCutoff`'s resolved-once-per-cycle discipline.
   */
  storageCap: StorageCap;
  /** Withhold incoming bodies at the cap without evicting copies already stored. */
  preserveStoredBodies?: boolean;
  /**
   * Inside a trial's storage floor, the plan's own limit: the storage
   * refill fills only up to it, never past `storageCap`. Absent or null: the cap. Read only by the
   * refill; the trim and ingest meter against `storageCap`.
   */
  storagePlanLimit?: number | null;
  /**
   * The account's Ohbox posture, resolved from `account_settings.ohbox_policy` and threaded into
   * `planChange`. ABSENT ⇒ `planChange` resolves it to the lenient `DEFAULT_OHBOX_POLICY`, so a
   * caller that does not set it (a reconcile/restart pass, a test) routes byte-identically to before
   * this field existed. The main sync loop resolves it per account and passes it; see
   * `index.ts#screeningFor`.
   */
  ohboxPolicy?: OhboxPolicy;
  /** The account's free-text Ohbox bar, resolved from `account_settings.ohbox_bar`, into the
   * classifier's user turn only. Absent ⇒ omitted. */
  ohboxBar?: string;
  /**
   * The screening cutoff, resolved from `account_settings.screening_baseline_at` and
   * `dormancy_days` and threaded into `planChange`. Mail that arrived before it keeps its arrival
   * folder instead of being held at the consent gate — see `core/src/pipeline.ts#PlanDeps`.
   *
   * ABSENT ⇒ no cutoff ⇒ `planChange` routes byte-identically to before mail 0056, which is what a
   * NULL baseline, a failed settings read, a reconcile/restart pass and every test all produce.
   * The main sync loop resolves it per account; see `index.ts#screeningFor`.
   */
  screeningCutoff?: Date;
  /**
   * A found FOREIGN organizer profile's import decision is open for this mailbox, so the consent
   * gate adopts placement for the mail that document admits — see `PlanDeps.importHold`
   * (TAKEOVER-RESCREEN). ABSENT ⇒ closed ⇒ ordinary screening. The hosts evaluate it per cycle
   * (`profile.ts#OrganizerProfileSync.importHoldNow`), the one-reading discipline of
   * `screeningCutoff` above.
   */
  importHold?: ImportHold;
  /**
   * The per-message terminal-failure ledger, one per attached mailbox. ABSENT ⇒ ONE PER CALL, not "no
   * boundary": `apps/sidecar` imports this loop (the desktop engine and the hosted worker run one
   * pipeline) and several tests call `runSyncCycle` directly, so a boundary that only existed when a
   * caller remembered to inject a ledger would leave the wedge in place for every one of them. What a
   * caller-supplied ledger adds is MEMORY ACROSS CYCLES: attempt counts that accumulate, and skipped
   * UIDs that stay out of the known-set so their bodies are not re-fetched every pass (see {@link
   * DeadLetterLedger}).
   */
  deadLetters?: DeadLetterLedger;
  /**
   * The in-memory memo of this mailbox's known-set — one per attached mailbox, beside {@link
   * deadLetters} and for the same reason: per-attachment state whose lifetime is the design. ABSENT ⇒
   * EVERY CYCLE RE-READS `listKnownLocators`, byte-identically to before this field — the direction an
   * omission must fail in, and what the reconcile backstop and every test rely on. Present ⇒ the read
   * is served from memory for as long as nothing this process wrote could have changed it, and it is
   * DROPPED on every leadership-relevant event (a fence refusal, the lock-loss tripwire, a database
   * fault, any throw, detach and stand-down; see `known-set.ts`). Never served across an organizer
   * handover: `index.ts` re-verifies the lease before every cycle and builds a fresh cache per attach.
   */
  knownSet?: KnownSetCache;
  /**
   * WHAT THIS CYCLE DID, counted — see {@link CycleCensus}. ABSENT ⇒ nothing is counted and every
   * path runs as it did before this field; present ⇒ the caller folds the totals into its own
   * drain line. A measurement seam, never a behaviour one: nothing in this file reads it back.
   */
  census?: CycleCensus;
  /**
   * How many message bodies this cycle's `changesSince` may fetch, under the adapter's own cap. The
   * hosted worker steers it by turn length (`nextTurnMessages`); ABSENT ⇒ the adapter's default.
   */
  batchMessages?: number;
  /** Duration target for the managed worker’s Exchange backlog turns. */
  exchangeHistoryTargetMs?: number;
  /** Preserve the Exchange read slice while pacing an otherwise quiet account's import. */
  exchangeHistorySliceMs?: number;
  /** Yield after a stored history prefix so the worker can read arrivals again. */
  shouldYieldExchangeHistory?: () => boolean;
  /** Internal per-turn measurements, created when a log sink is present. */
  imapTurn?: ImapTurnDiagnostics & { commitMs: number; distinctCreates: number };
  /** Only a scheduled reconciliation starts a new historical sweep. */
  startHistorySweep?: boolean;
  /**
   * WHICH BUILD is running — the second arm of the durable ledger's due predicate.
   *
   * Named by the host that composes the cycle, which is the one place that knows: the worker and
   * its backstop pass the label their configuration resolved (the one `/health` publishes), the
   * engines their own. This module reads no environment and no file for it. Absent ⇒ {@link
   * UNLABELLED_BUILD}, the label of a build that has none: such a host never re-reads a write-off
   * for a new build, only by the clock.
   */
  buildVersion?: string;
  /**
   * The leader fence over this mailbox's mail-bearing writes — see {@link SyncWriteFence}.
   *
   * ABSENT ⇒ unfenced, deliberately: the standalone desktop engine and the reconcile cron have
   * no shard leadership to lose, and every unfenced write runs byte-identically to before this
   * seam existed. The hosted worker is the one caller that passes it.
   */
  fence?: SyncWriteFence;
  /**
   * A lower bound of any external move this cycle adopts. Absent ⇒ the adoption reads the
   * mailbox's `last_sync_at` (the previous successful cycle's start) in its own transaction.
   */
  observedSince?: Date | null;
  /**
   * TOLD AFTER THIS CYCLE COMMITS A HOLD — a NEW message this organizer routed to the Screener.
   * The hosted worker passes it to write the suggest-owed mark (cloud 0039), so its cycle serves
   * this account's suggest pass FIRST instead of at the cadence tail. ABSENT ⇒ nothing is noted,
   * right for every other composition: the standalone engine's pass runs at its own drain tail,
   * and the reconcile backstop must not re-mark what ingest marked. Called AFTER the commit
   * settles, never inside the transaction, and it may not throw into the cycle — the worker's
   * callback is fire-and-forget; the 60 s cycle is the backstop for a lost mark. `claim` says the
   * letter held names a company its address is not of, so the visit can file it before it ends.
   */
  onScreenerHold?: (accountId: string, claim?: boolean) => void;
  /**
   * THE ORGANIZER LEASE THIS CYCLE WRITES UNDER — a permit, or the named reason there is none. The
   * fence above answers worker-to-worker; this answers install-to-install, and only this one can
   * stop a process writing to a mailbox its owner has moved to another machine. REQUIRED, on
   * `role`'s exact argument one field down: while it was optional the hosted cycle received none,
   * every boundary inside it read `not_supplied` — which `assertMayWriteToMailbox` ADMITS — and a
   * handover mid-scan left both installs moving one person's mail. A composition that holds no lease
   * types the reason; `lease-write-permit-census.test.ts` refuses a production `runSyncCycle(` call
   * whose own argument list does not name this field.
   */
  writeAuthority: OrganizerWriteAuthority;
  /** Structured log sink. Absent ⇒ a skip is still recorded in `audit_log`, just not logged. */
  log?: Logger;
  /**
   * THE ONE-TIME SWEEP'S COMMAND PORT (FOLDERS-SPEC.md §16.1) — how this cycle learns that
   * the account's user pressed the Quarantine→\Junk offer, runs the sweep, and retires the press.
   * Built where the database handle lives (the hosted worker's composition root, `index.ts`);
   * ABSENT ⇒ no sweep command is ever consumed by this cycle, which is the right answer for every
   * composition that has no such offer (the sidecar's local engine has no folders flag to show it
   * behind; tests). The request and its confirmed IDs live in `pass_progress`.
   */
  junkSweep?: JunkSweepCommandPort;
  /**
   * STORE RUNS OF NEW LETTERS IN ONE TRANSACTION EACH — the hosted and self-hosted worker's
   * import, through the repositories `ingest-run.ts` equips. ABSENT ⇒ every letter commits alone,
   * as on the desktop, the phone and the reconcile backstop.
   */
  ingestRuns?: IngestRunBounds;
}

/** {@link SyncDeps.ingestRuns}: how far one run may grow before it is committed. */
export interface IngestRunBounds {
  maxMembers: number;
  /** Body bytes. */
  maxBodyBytes: number;
  /** A run this old is committed, and the rules and known senders it was planned with are re-read. */
  maxAgeMs: number;
}

/** See {@link SyncDeps.junkSweep}. */
export interface JunkSweepCommandPort {
  /** The queued command's identity, or null when this mailbox has no confirmed sweep. */
  requested(): Promise<string | null>;
  /**
   * Run ONE BOUNDED SLICE of the sweep — `junkSweepPass` with `execute: true` and a per-cycle
   * limit — under the cycle's fences: `writeAuthority` is what every IMAP mutation asks, `write`
   * the fenced group every completion write rides.
   */
  run(hooks: {
    writeAuthority: MailboxWriteAuthority;
    write: <T>(fn: (repo: WorkerRepo) => Promise<T>) => Promise<T>;
    /**
     * The observed press token — the same text `requested()` answered. Passed in because the scan
     * state that crosses cycles (cursor, moved-since-top, the deferral allowance) belongs to ONE press
     * and the implementation had no way to tell one press from the next. Review found the consequence:
     * a command that exhausted its deferral allowance and retired left the counter at its ceiling on a
     * still-live attachment, so the person's NEXT press inherited a spent allowance and its first barren
     * scan retired it immediately — a fresh command that never got the retries it was entitled to. A
     * re-stamp mid-scan inherited the old cursor for the same reason.
     */
    command: string;
  }): Promise<{
    moved: string[];
    skipped: ReadonlyArray<unknown>;
    junkFolder: string | null;
    /**
     * How many of `skipped` were skipped because the SOURCE LOCATOR WAS STALE rather than because
     * the server refused the move — THIS WINDOW's count, straight from
     * `JunkSweepResult.deferred`, which carries the full argument. Reported for the operator, and
     * deliberately NOT what the retirement decision reads: see {@link deferralsHold}.
     */
    deferred: number;
    /**
     * Whether a deferral should still hold the user's press open. A SEPARATE FIELD FROM THE COUNT,
     * and the split is the point — two different things were being asked of one number and it could
     * not answer both honestly: the count is per WINDOW, and the retirement decision needs the whole
     * SCAN (the cursor moves past a deferred row, so a final window truthfully reports zero while the
     * row it deferred is still in the pile — `SweepScanState.deferredSinceTop`); and the exemption is
     * BOUNDED (`SWEEP_MAX_DEFERRED_SCANS`), so after three barren scans a deferral must stop holding
     * the press even though the count is non-zero. Folding both into the count made the number an
     * operator reads and the number the decision reads the same, and then one of them was a lie.
     */
    deferralsHold: boolean;
    /**
     * TRUE only when this run looked at EVERY remaining candidate (a scan from the top that ran
     * off the end, or a mailbox with no Junk folder to move into). A run that moved nothing
     * WITHOUT this is an unfinished scan — the stamp stands and the mailbox is re-kicked.
     */
    examinedAll: boolean;
  }>;
  /** How many movable candidates the pile still holds AFTER the slice — what decides retirement. */
  remaining(): Promise<number>;
  /** Retire ONLY the observed stamp — a press that landed mid-sweep survives for the next cycle. */
  clear(observed: string): Promise<void>;
}

/**
 * Reconstruct the adapter cursor from the DB each cycle (never reuse an in-memory UID across a move).
 * The folder list is the UNION, not `WATCHED_FOLDERS`: the adapter also reads the mailbox's own Sent
 * folder, whose server-specific path cannot be a constant, and `changesSince` persists a cursor row
 * for it — so if this only rebuilt the six frozen names, that row would be written every cycle and
 * read by none, and the Sent branch would fall back to its FIRST-SCAN path every cycle, re-enumerating
 * (and re-FETCHING) the whole history window. The known-set is EPOCH-PURE: a UID means nothing outside
 * the server epoch that issued it, and reducing locators to `{uid, messageId}` discarded that — a
 * reused UID under a new epoch looked already-known and its body was never fetched. So the cursor's `uidValidity` is the epoch its remembered UIDs belong to, and only those entries are handed over.
 */
/**
 * WHAT ONE CYCLE ACTUALLY DID. Measurement, not behaviour: absent ⇒ nothing is counted and every
 * path is unchanged. `cursorBuilds` counts {@link buildCursor} calls, `locatorReads` the ones that
 * went to the store for the whole projection and `locatorRows` the rows those returned — the
 * QUERIES and the ROWS TOUCHED; `cursorFolders` the per-folder arrays rebuilt, the DERIVATIONS;
 * `observed` what the adapter handed over. A tick over a mailbox where nothing changed reads zero,
 * touches zero rows, derives nothing and observes nothing. Anything else is a mailbox that moved,
 * or a gate that stopped working.
 */
export interface CycleCensus {
  cursorBuilds: number;
  locatorReads: number;
  locatorRows: number;
  cursorFolders: number;
  observed: number;
  importProgress?: boolean;
  /** A letter the person wrote was stored: whoever it names is known from now on. */
  wrote?: boolean;
  /** A folder read lost the transport after the cycle durably recorded its continuation. */
  scanFailure?: Error;
}

/** A zeroed {@link CycleCensus} — one per drain, folded into the caller's own log line. */
export function newCycleCensus(): CycleCensus {
  return { cursorBuilds: 0, locatorReads: 0, locatorRows: 0, cursorFolders: 0, observed: 0, importProgress: false };
}

export async function buildCursor(
  repo: WorkerRepo, mailboxId: string, deadLetters?: DeadLetterLedger, census?: CycleCensus,
  memo?: KnownSetCache, persisted?: Map<string, PersistedFolderCursor>, boundedColdRead = false,
  prepared?: SyncDeps["visit"],
): Promise<ImapCursor> {
  const folderRows = prepared?.folders ?? await repo.getMailboxFolders(mailboxId);
  // The rows as stored, for the cycle's cursor write to compare against: an unchanged folder is not rewritten.
  for (const r of folderRows) persisted?.set(r.folder, r);
  const names = new Set<string>(WATCHED_FOLDERS);
  for (const r of folderRows) names.add(r.folder);
  if (census !== undefined) census.cursorBuilds += 1;

  /**
   * THE PROJECTION IS READ ONLY WHEN THE ANSWER IS NOT ALREADY DERIVED. Grouping the whole
   * projection by folder and filtering each group to its folder's epoch is proportional to the
   * MAILBOX, and it ran every cycle to produce, for a settled mailbox, the arrays it produced last
   * time. {@link KnownSetCache} holds them against the generation of the set they came from. The
   * precondition is narrow: every folder's ROW EPOCH must match what it was, because that is the
   * input the resolution was taken from. Anything else takes the read — what this function did on
   * every cycle before there was a memo, and what every caller without one still does.
   */
  const derived = memo?.derivedFolders() ?? null;
  const epochs = new Map<string, string>();
  const rowEpochs = new Map<string, string | null>();
  for (const f of names) {
    const e = epochOf(folderRows.find((r) => r.folder === f)?.uidValidity);
    rowEpochs.set(f, e.known ? e.value : null);
  }
  let readOwed = true;
  if (derived !== null && derived.rowEpochs.size === rowEpochs.size) {
    readOwed = false;
    for (const [f, cur] of rowEpochs) {
      // The row epoch is the INPUT the resolution was taken from — equal inputs over a locator set
      // that has not moved give the same answer, and anything else is a read. A folder whose row
      // names NO epoch is included by this: its answer was derived from the entries, and the same
      // entries derive it again.
      if (derived.rowEpochs.get(f) !== cur) { readOwed = true; break; }
      const was = derived.resolved.get(f);
      if (was === undefined) { readOwed = true; break; }
      epochs.set(f, was);
    }
  }

  let knownWindows: ImapCursor["knownWindows"];
  const knownByFolder = new Map<string, Array<{ uid: number; uidValidity: string; messageId: string | null; seen: boolean | null }>>();
  if (readOwed) {
    epochs.clear();
    /* WARM IS READ BEFORE THE READ, not after it: the read is what makes it warm, so asking
       afterwards answers "yes" every time and the counter says nothing. */
    const servedFromMemory = memo?.warm === true;
    const within = boundedColdRead && memo && repo.listKnownLocatorsWithin && repo.listKnownLocatorRange
      ? memo.paged ? null : await repo.listKnownLocatorsWithin(mailboxId, KNOWN_COLD_PROJECTION_ROWS)
      : undefined;
    if (within === null && memo && repo.listKnownLocatorRange) {
      memo.paged = true;
      knownWindows = {
        rows: KNOWN_WORKING_PAGE_ROWS,
        async read(folder, epoch, from, through, limit = KNOWN_WORKING_PAGE_ROWS, arrivals) {
          const release = await memo.reserveWorking(
            (from <= through ? limit : 0) + (arrivals ? limit : 0),
          );
          try {
            const rows = from <= through
              ? await repo.listKnownLocatorRange!(mailboxId, folder, epoch, from, through, limit) : [];
            if (arrivals) rows.push(...await repo.listKnownLocatorRange!(
              mailboxId, folder, epoch, arrivals.from, arrivals.through, limit,
            ));
            if (census) {
              census.locatorReads += Number(from <= through) + Number(arrivals !== undefined);
              census.locatorRows += rows.length;
            }
            return { rows, release };
          } catch (err) {
            release();
            throw err;
          }
        },
        ...(repo.countKnownLocators ? {
          async held(folder: string, epoch: string) {
            const counts = await memo.heldCounts(async () => new Map((await repo.countKnownLocators!(mailboxId))
              .map((row) => [`${row.folder}\u0000${row.uidValidity}`, row.letters])));
            return counts.get(`${folder}\u0000${epoch}`) ?? 0;
          },
        } : {}),
      };
    }
    const known = within === null ? []
      : within !== undefined && memo ? await memo.list(async () => within, mailboxId)
        : await repo.listKnownLocators(mailboxId);
    if (census !== undefined) {
      if (!servedFromMemory && within !== null) census.locatorReads += 1;
      census.locatorRows += known.length;
    }
    for (const k of known) {
      const arr = knownByFolder.get(k.folder) ?? [];
      arr.push({ uid: k.uid, uidValidity: k.uidValidity, messageId: k.messageId, seen: k.seen });
      knownByFolder.set(k.folder, arr);
    }
    for (const f of names) {
      epochs.set(f, rowEpochs.get(f) ?? soleEpochOf(knownByFolder.get(f) ?? []));
    }
  }

  const fresh = new Map<string, KnownEntry[]>();
  const folders: ImapCursor["folders"] = {};
  for (const f of names) {
    const row = folderRows.find((r) => r.folder === f);
    const epoch = epochs.get(f) ?? "0";
    folders[f] = {
      uidValidity: epoch,
      uidNext: row?.uidNext ?? 0,
      highestModseq: row?.highestModseq ?? "0",
      ...(row?.scanNextUid === undefined ? {} : { scanNextUid: row.scanNextUid }),
      ...(row?.scanResetAfter === undefined ? {} : { scanResetAfter: row.scanResetAfter }),
      known: knownFor(f, epoch, knownByFolder.get(f) ?? [], derived?.byFolder ?? null, fresh, deadLetters, census),
    };
  }
  // A derivation is remembered only when it was built from a READ — a pass that reused the last
  // one has nothing new to say, and rewriting it would stamp old arrays with a new generation. A
  // read the memo did not keep is not remembered either (`rememberFolders`).
  if (readOwed && !knownWindows) memo?.rememberFolders(fresh, rowEpochs, epochs);
  /**
   * WHERE THE LAST PASS'S BUDGET RAN OUT (mail 0115) — read out of the rows this function already
   * has, so the resume costs no query. The adapter keeps its own copy for the life of one
   * attachment; this is the copy that survives a restart, and the adapter prefers it. At most one
   * row carries the pair, which is a property of the writer rather than of this read.
   */
  const stopped = folderRows.find((r) => r.budgetStop !== undefined);
  /* EVERY SET-ASIDE ROW, for every folder: the adapter decides each against the folder's live
     epoch, so a folder with no cursor row, or one just reset, still never fetches it again. */
  const setAside = (deadLetters?.entries() ?? []).filter((e) => e.terminal)
    .map((e) => ({ folder: e.folder, uidValidity: e.uidValidity, uid: e.uid }));
  return {
    folders,
    ...(knownWindows === undefined ? {} : { knownWindows }),
    ...(repo.listPriorKnownLocators ? {
      async readPriorEpoch(folder: string, epoch: string, after: string, limit: number) {
        const release = (await memo?.reserveWorking(limit)) ?? (() => undefined);
        try {
          const rows = await repo.listPriorKnownLocators!(mailboxId, folder, epoch, after, limit);
          return { rows, release };
        } catch (err) {
          release();
          throw err;
        }
      },
    } : {}),
    ...(setAside.length > 0 ? { setAside } : {}),
    ...(stopped?.budgetStop === undefined
      ? {}
      : { budgetStop: { folder: stopped.folder, ...stopped.budgetStop } }),
  };
}

/**
 * Would writing `next` change the stored row? The epoch through `epoch.ts` (an unnamed one is never
 * equal, so it is always written), the two watermarks as the numbers the row holds, and
 * `serverExists` only when this pass observed one. No stored row is a write.
 */
function sameStoredCursor(stored: PersistedFolderCursor | undefined, next: PersistedFolderCursor): boolean {
  if (stored === undefined) return false;
  const n = (v: string | number): string => { try { return BigInt(v).toString(); } catch { return String(v); } };
  return sameEpoch(epochOf(stored.uidValidity), epochOf(next.uidValidity)) && n(stored.uidNext) === n(next.uidNext)
    && n(stored.highestModseq) === n(next.highestModseq)
    && stored.scanNextUid === next.scanNextUid
    && stored.scanResetAfter === next.scanResetAfter
    && (next.serverExists === undefined || next.serverExists === stored.serverExists);
}

/**
 * Do two budget stops name the same place? A cycle that answers YES writes nothing — the stored
 * stop and the one this pass reports are the same fact, and an idle tick may not spend a write on
 * restating it (`idle-cycle-is-a-comparison.test.ts`'s rule). Absent on both sides is equal.
 */
function sameStop(a: BudgetStop | undefined, b: BudgetStop | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.folder === b.folder && a.uid === b.uid && sameEpoch(epochOf(a.uidValidity), epochOf(b.uidValidity));
}

/**
 * One folder's known list: the epoch-matched locators, then the UIDs this process has written off.
 *
 * `seen` rides along as the flag baseline the no-CONDSTORE fallback diffs against
 * (`KnownEntry.seen`). Dead-letter entries carry none, which is correct: nothing was ever ingested
 * for them, so no baseline can be stated and none may be diffed. Leaving them out is what made one
 * poison message cost a full body fetch on every cycle for ever; they are epoch-matched for the
 * same reason the real locators are. See `DeadLetterLedger`.
 */
function knownFor(
  folder: string, epoch: string,
  entries: ReadonlyArray<{ uid: number; uidValidity: string; messageId: string | null; seen: boolean | null }>,
  derived: Map<string, KnownEntry[]> | null,
  fresh: Map<string, KnownEntry[]>,
  deadLetters?: DeadLetterLedger,
  census?: CycleCensus,
): KnownEntry[] {
  // An UNNAMED epoch means nothing remembered may be presented as known — the adapter would read a
  // bare number as belonging to whatever epoch it is looking at. `!== "0"` missed the
  // `String(undefined)` a silent server persists, so those UIDs were handed over as facts.
  if (!epochOf(epoch).known) return [];
  const key = `${folder}\u0000${epoch}`;
  const reused = derived?.get(key);
  if (reused === undefined && census !== undefined) census.cursorFolders += 1;
  const locators = reused
    ?? entries.filter((e) => sameEpoch(epochOf(e.uidValidity), epochOf(epoch)))
      .map((e) => ({ uid: e.uid, messageId: e.messageId, seen: e.seen }));
  fresh.set(key, locators);
  const dead = deadLetters?.knownFor(folder, epoch) ?? [];
  // Handed over AS IT STANDS when there is nothing to append — the adapter treats the cursor as
  // read-only, and a copy per folder per cycle is the very cost this derivation was memoized to
  // stop paying.
  return dead.length === 0 ? locators : [...locators, ...dead];
}

/**
 * The one epoch every remembered locator of a folder agrees on, or `"0"` when there is no such
 * epoch.
 *
 * `"0"` for "none" and for "several" alike, because both mean the same thing to the caller: this
 * folder cannot name an epoch, so no remembered UID may be trusted. "Several" arises in exactly one
 * window — a reset that landed between a truncated drain's per-message commits and its cursor
 * write — and it costs one pass of re-enumeration, because `runSyncCycle` then persists the epoch
 * it observed and the next pass can name it.
 */
function soleEpochOf(entries: ReadonlyArray<{ uidValidity: string }>): string {
  let sole: Epoch = UNKNOWN_EPOCH;
  for (const e of entries) {
    const cur = epochOf(e.uidValidity);
    if (!cur.known) return "0";
    if (!sole.known) sole = cur;
    else if (!sameEpoch(sole, cur)) return "0";
  }
  return sole.known ? sole.value : "0";
}

/**
 * A message this folder held under ANOTHER named epoch, met again under the live one: the server
 * renumbered the folder. The commit repoints it (`duplicate` across epochs), so the next read finds
 * it at its own epoch and this answers yes once per message. Exported for its test.
 */
export function relearnedUnderNewEpoch(plan: ChangePlan): boolean {
  const e = plan.existing;
  if (plan.outcome !== "duplicate" || e === undefined) return false;
  const was = epochOfRef(e.storedLocator.ref);
  const now = epochOfRef(e.arrivalLocator.ref);
  return was.known && now.known && !sameEpoch(was, now);
}

/** The folder + epoch a change was observed at. */
function siteOf(ch: Change): { folder: string; uidValidity: string; uid: number } {
  const { uidValidity, uid } = parseRef(ch.locator.ref);
  return { folder: ch.locator.folder, uidValidity, uid };
}

type FenceScope = Pick<SyncDeps, "visit" | "repo" | "fence" | "knownSet" | "imapTurn"> & {
  /** Folder retirement can change pins and branches. Lock settings before the mailbox. */
  folderAccountId?: string;
};

/** {@link FenceScope} plus the mailbox the removal fence asks about — see {@link fencedLiveGroup}. */
type LiveScope = FenceScope & Pick<SyncDeps, "mailboxId">;

/**
 * `repo.transaction`, fenced: the ingest and flag transactions run INSIDE the fence's own
 * transaction, so the leadership verdict and the writes it authorizes commit or vanish together.
 */
async function fencedIngest<T>(
  deps: FenceScope & Pick<SyncDeps, "accountId">, fn: (repo: DrizzleRepo) => Promise<T>, plan?: ChangePlan,
): Promise<T> {
  const incoming = plan?.new?.normalized.canonical.messageIdHeader;
  const locked = async (repo: DrizzleRepo) => {
    // Copies and restores take both locks as part of the opening mailbox check.
    if (!plan || plan.outcome === "new") await repo.lockAccountThreadStructure?.(deps.accountId, incoming);
    return fn(repo);
  };
  return measureCommit(deps, () => deps.fence ? underFence(deps, locked, deps.accountId, incoming) : deps.repo.transaction(locked));
}

/**
 * A group of writes that must not tear — transactional whether or not there is a fence, and reached only
 * through {@link fencedLiveGroup} now. A second helper beside this one routed a SINGLE write with no
 * transaction when unfenced, and a bare statement cannot carry the removal fence: a status read outside
 * the write's own transaction proves nothing about it. The bookkeeping after an IMAP mutation is not one
 * statement, and unfenced those were separate top-level awaits — a crash between two left a
 * `folder_state` still pending while the locator named the destination, or a move with no audit row. So
 * a group commits or it does not exist. IMAP leads and the database records what was observed; the
 * opposite order shows a message in a folder it is not in, for ever.
 */
async function fencedGroup<T>(deps: FenceScope, fn: (repo: WorkerRepo) => Promise<T>): Promise<T> {
  return measureCommit(deps, () => deps.fence ? underFence(deps, fn) : deps.repo.transaction(fn));
}

async function measureCommit<T>(deps: FenceScope, commit: () => Promise<T>): Promise<T> {
  // A write can enqueue a move or flag. Invalidate the negative hint even
  // when its outcome is uncertain. The visit object is shared by subpasses.
  if (deps.visit) deps.visit.pending = true;
  const turn = deps.imapTurn;
  if (turn === undefined) return commit();
  const start = performance.now();
  try { return await commit(); }
  finally { turn.commitMs += performance.now() - start; }
}

/**
 * And this is where the known-set memo meets the fence. Two things happen here `deps.repo` alone
 * cannot: the repo the FENCE hands its callback is built over the transaction's own connection, so it
 * is not the object `runSyncCycle` wrapped — it is wrapped HERE instead, which puts the ingest and
 * reconcile groups (nearly every write) under the memo's classification. And a refusal DROPS the memo:
 * both refusal arms prove this process may no longer be the organizer, and an in-memory copy of a
 * mailbox's known-set is exactly what must not survive a handover (the successor is free to write those
 * rows). Dropping costs one query on the next cycle this process is allowed to run — and if it never
 * runs one, nothing at all.
 */
async function underFence<T>(deps: FenceScope, fn: (repo: DrizzleRepo) => Promise<T>, ingestAccount?: string, incoming?: string | null): Promise<T> {
  const fence = deps.fence as SyncWriteFence;
  if (fence.lost()) {
    deps.knownSet?.drop("lease-lost");
    throw new LeaderFencedError("the leader lease is gone — this write is refused before it is attempted");
  }
  const cache = deps.knownSet;
  /* THE WRITE GROUP'S BRACKET, HERE TOO. The fence opens the transaction itself, so the memo's own
     `transaction` wrapper never sees this one — and it is the group nearly every ingest write is
     inside. Without the bracket the cursor would believe rows a refused or rolled-back group never
     committed. `removed`/`fenced` below drop the memo anyway; this covers the throw. */
  cache?.enterWrite();
  let out;
  try {
    out = await fence.transaction(
      cache ? (r) => fn(watchKnownSet(r, cache)) : fn, deps.folderAccountId, ingestAccount, incoming,
    );
  } catch (e) {
    cache?.leaveWrite(false);
    throw e;
  }
  cache?.leaveWrite(out.removed === undefined && !out.fenced);
  if (out.removed !== undefined) {
    // The mailbox went, not the lease. The memo goes for the same reason it goes on a handover —
    // an in-memory copy of a mailbox's known-set outliving the mailbox is the thing a successor,
    // or a re-attach of the same address, must never be served from.
    deps.knownSet?.drop("mailbox-removed");
    throw removedMailboxError(out.removed);
  }
  if (out.fenced) {
    deps.knownSet?.drop("fenced");
    throw new LeaderFencedError("the heartbeat no longer names this instance as the shard leader — the write was refused");
  }
  return out.result;
}

/**
 * The LEADERSHIP half — see the fence block at the top of this file for what its admission can and
 * cannot promise, and why the residual it cannot close converges. Reached only through
 * {@link writeAuthorityOf}, so no write site asks leadership without asking the lease.
 */
async function fenceImapMutation(deps: Pick<SyncDeps, "fence">): Promise<void> {
  const { fence } = deps;
  if (!fence) return;
  if (fence.lost() || !(await fence.stillLeader())) {
    throw new LeaderFencedError("this instance no longer leads its shard — the IMAP mutation is not issued");
  }
}

/**
 * THIS CYCLE'S WRITE AUTHORITY — the two halves assembled for {@link assertMayWriteToMailbox}.
 *
 * Built per ask rather than once per cycle: `deps.fence` and `deps.writeAuthority` are read off the
 * deps object every time, so a re-dialled or re-gated cycle is served by what it now holds.
 */
function writeAuthorityOf(deps: Pick<SyncDeps, "fence" | "role" | "writeAuthority">): MailboxWriteAuthority {
  const { fence } = deps;
  return {
    ...(fence ? { fence: (): Promise<void> => fenceImapMutation({ fence }) } : {}),
    // The field is REQUIRED, so this coalesce is reached only by a composition that omitted it —
    // and `not_supplied` is refused at both guards, by name, so such a cycle writes nothing.
    lease: deps.writeAuthority === undefined
      ? { noLease: "not_supplied" }
      : cycleWriteAuthority(deps.role ?? "organizer", deps.writeAuthority),
  };
}

/** The passes a cycle writes in — the vocabulary its stand-down verdict names a place with. */
export type CyclePass =
  | "folder_ops" | "junk_rescue" | "junk_sweep" | "news_fold" | "blank_repair" | "filing" | "flags";

/**
 * WHERE THIS CYCLE WAS WHEN IT LAST ASKED THE LEASE — one mutable cursor per cycle, advanced at the
 * head of every page of writes and read once, by the cycle's own stand-down catch.
 *
 * A PAGE is the unit the permit is re-asked at: for filing one `moveMany` group (or one message of a
 * group that fell back to the per-message path), for flags one `\Seen` STORE. The two user-commanded
 * passes ask inside themselves and report as ONE page each, the slice they run per cycle. That is the
 * whole bound this carries: no write in a cycle is more than one page past a lease that has gone.
 */
export interface CyclePageCursor {
  /** The pass whose page is open, or `null` before the cycle's first page of writes. */
  pass: CyclePass | null;
  /** The 1-based page within that pass; 0 before the first page opens. */
  page: number;
}

/** A cursor for one cycle. A caller that runs `reconcileMailbox` alone gets its own. */
export const freshCyclePages = (): CyclePageCursor => ({ pass: null, page: 0 });

/**
 * Open the next page of a pass. Called IMMEDIATELY BEFORE the write predicate at every boundary and
 * never through a wrapper around it: `lease-write-permit-census.test.ts` asserts the predicate has
 * exactly one spelling and reads its call inside each writing function, so a helper that asked it on
 * their behalf would satisfy that census by proxy. Two lines, in this order, so a refusal names the
 * page it refused rather than the last one it admitted.
 */
function openPage(at: CyclePageCursor, pass: CyclePass): void {
  at.page = at.pass === pass ? at.page + 1 : 1;
  at.pass = pass;
}

/**
 * Rethrow a REFUSAL out of a catch arm that would otherwise read it as a message fault. FIVE
 * classes, none of them evidence about the message: `LeaderFencedError` (this process no longer
 * leads the shard), `MailboxRemovedError` (the mailbox is gone), `MailboxErasedError` (the ingest
 * repository's fence — a second door to the same fact, read as a message fault until it was named
 * here), `OrganizerStandDownError` (another install holds it) and `LeaseUnavailableError`. All five
 * are terminal for the cycle and both callers read them as a skip. ONE PLACE DECIDES: three
 * reconcile groups once logged a removal as bookkeeping and went on writing into a mailbox that had
 * gone. A class added here kills every arm BELOW its call naming one by hand — {@link refusalIsRemoval}.
 */
function rethrowRefusal(err: unknown): void {
  if (
    err instanceof LeaderFencedError || err instanceof MailboxRemovedError
    || err instanceof MailboxErasedError
    || err instanceof OrganizerStandDownError || err instanceof LeaseUnavailableError
    || err instanceof WriteDeclinedError
  ) throw err;
}

/**
 * THE MAILBOX IS NOT THERE — either door. The cycle's own fence raises `MailboxRemovedError` from the
 * status it read; the ingest repository raises `MailboxErasedError` from the erasure stamp it read
 * under the same lock. A caller that names one and not the other has an arm that goes dead the day
 * the other one arrives, which is what this predicate exists to stop.
 */
export function refusalIsRemoval(err: unknown): boolean {
  return err instanceof MailboxRemovedError || err instanceof MailboxErasedError;
}

/**
 * THE MAILBOX IS STILL HERE — asked inside the commit's transaction, never before it. `planChange`
 * reads and classifies outside any transaction, so a removal can land between planning a message
 * and committing it. The row is taken at `share` strength so the two transactions ORDER rather than
 * overlap: this commit holds the row and the removal waits, or the removal holds it and this reads
 * the tombstone. REFUSED on `disabled` (a removal or plan-disable) and on NO ROW (the erasure
 * sweep's answer); admitted on everything else. `error` is admitted deliberately — it means ohmail
 * cannot currently REACH the mailbox, the ordinary state a recovering cycle commits from, and
 * refusing there would turn a transient outage into mail this pass never writes.
 */
async function assertMailboxStillHere(
  repo: WorkerRepo,
  mailboxId: string,
  ingestAccount?: string,
  folderAccountId?: string,
): Promise<void> {
  refuseRemovedMailbox(await repo.mailboxStatusForWrite(mailboxId, ingestAccount, folderAccountId));
}

/**
 * THE ONE RULE ABOUT WHAT A MAILBOX STATUS MEANS FOR A WRITE — `disabled` is a removal or a
 * plan-disable, a missing row is the erasure sweep's answer, and everything else may be written to.
 * `error` is admitted deliberately: it says ohmail cannot currently REACH the mailbox, the ordinary
 * state a recovering cycle commits from. Exported because the lease fence answers it from the row
 * its own opening statement holds — the rule travels, the refusal does not.
 */
export function mailboxIsGoneForWrites(status: string | null): boolean {
  return status === null || status === "disabled";
}

/**
 * THE ONE PLACE THAT DECIDES — the read above, the folded read inside the change-log allocation and
 * the lease fence's `FOR UPDATE` all end here, so the three cannot drift into three answers.
 */
function refuseRemovedMailbox(status: string | null): void {
  if (!mailboxIsGoneForWrites(status)) return;
  throw removedMailboxError(status);
}

/**
 * THE REFUSAL'S ONE SENTENCE, built from the status that earned it. Split out for the fence, which
 * has already applied the rule above to pick its `removed` outcome and would otherwise ask it twice
 * — and where a conditional throw is not a refusal the compiler can see.
 */
function removedMailboxError(status: string | null): MailboxRemovedError {
  return new MailboxRemovedError(
    `this mailbox is ${status === null ? "gone" : status} — the write is refused rather than `
    + "committed into a mailbox that has been removed",
  );
}

/** The new letters one transaction will store — see {@link SyncDeps.ingestRuns}. */
interface OpenRun {
  members: Array<{ ch: Change; plan: ChangePlan; insert: InsertMessageInput }>;
  /** Every dedup key a member answers to, and every Message-ID one carries, lower-cased. */
  keys: Set<string>;
  ids: Set<string>;
  bodyBytes: number;
  openedAt: number;
  /** A member names list addresses: it is the run's last, so the next plan reads them. */
  teaches: boolean;
}

/**
 * A NEW letter `commitChange` writes nothing else for: no AI decision, no contact, no audit row, no
 * away stamp, no invitation (only the per-letter commit writes its row and the answer it records).
 */
function runnable(plan: ChangePlan): boolean {
  const p = plan.outcome === "new" ? plan.new : undefined;
  return p !== undefined && !isFingerprintV2DedupKey(p.dedupKey) && p.ai === undefined && p.correspondentAdmission === undefined
    && p.threadAdmission === undefined && p.ruleAdmission === undefined && p.bounceAdmission === undefined && p.awayBounceOf === undefined && p.learnCorrespondents === undefined
    && p.invitation === undefined;
}

/**
 * COULD PLANNING THIS LETTER READ A ROW THE RUN WILL WRITE? The plan's reads of what a member
 * writes are by dedup key, by its own Message-ID and by the ids it cites (thread parents, the
 * correspondent's reply arm, a delivery report's original): any of them naming a member ends the run first.
 */
function runMeets(run: OpenRun, msg: NormalizedMessage, raw: Uint8Array): boolean {
  const k = dedupKeysOf(msg);
  if (run.keys.has(k.fp) || run.keys.has(k.legacy) || (k.prior !== null && run.keys.has(k.prior))) return true;
  const mid = msg.canonical.messageIdHeader;
  if (mid !== null && run.ids.has(mid.toLowerCase())) return true;
  const cited = [...threadKeyOf(mid, msg.headers, "thread").candidates, ...(dsnVerdict(msg, raw)?.originalMessageIds ?? [])];
  return cited.some((c) => run.ids.has(c.toLowerCase()));
}

function joinRun(run: OpenRun, ch: Change, plan: ChangePlan, msg: NormalizedMessage, insert: InsertMessageInput): void {
  const k = dedupKeysOf(msg);
  for (const key of [k.fp, k.legacy, k.prior, insert.dedupKey]) if (key !== null) run.keys.add(key);
  const mid = msg.canonical.messageIdHeader;
  if (mid !== null) run.ids.add(mid.toLowerCase());
  run.members.push({ ch, plan, insert });
  run.bodyBytes += msg.textBody.length + (msg.htmlBody?.length ?? 0);
  if ((plan.new?.listAddresses.length ?? 0) > 0) run.teaches = true;
}

/**
 * THE RULES AND KNOWN SENDERS A RUN'S LETTERS ARE PLANNED WITH, read once rather than per letter.
 * Nothing in a run writes either; the caller drops them after every commit, so each run reads them
 * afresh, and they are re-read once older than the run's age bound.
 */
function planSnapshot(repo: WorkerRepo, maxAgeMs: number): { repo: WorkerRepo; drop(): void } {
  let memo = new Map<string, { at: number; value: Promise<unknown> }>();
  const wrapped = new Proxy(repo, {
    get(obj, prop): unknown {
      const value = Reflect.get(obj, prop, obj) as unknown;
      if (typeof value !== "function") return value;
      if (prop !== "listRules" && prop !== "knownSenders") return (value as (...a: unknown[]) => unknown).bind(obj);
      return (accountId: string): Promise<unknown> => {
        const key = `${prop}\u0000${accountId}`;
        const hit = memo.get(key);
        if (hit !== undefined && Date.now() - hit.at < maxAgeMs) return hit.value;
        const fresh = (value as (a: string) => Promise<unknown>).call(obj, accountId);
        const entry = { at: Date.now(), value: fresh };
        memo.set(key, entry);
        fresh.catch(() => { if (memo.get(key) === entry) memo.delete(key); });
        return fresh;
      };
    },
  });
  return { repo: wrapped, drop: () => { memo = new Map(); } };
}

/** Where held first-contact senders wait — the queue `screener-auto-suggest.ts` reads. */
const SCREENER_HOLD_FOLDER = "ohmail/Screener";

/**
 * DID THIS PLAN HOLD A SENDER AT THE GATE — a NEW message this ORGANIZER routed to the Screener.
 * `passive !== true` is load-bearing: a reader's adoption of a previous organizer's placement is
 * not a hold this install made, and marking on it would put a mailbox nobody here organizes at
 * the front of the suggest queue. Read AFTER the commit settles, so a refused transaction never
 * marks. One place decides; both ingest sites (the ordinary loop and the written-off retry) ask it.
 */
function planHeldAtGate(plan: ChangePlan): boolean {
  return plan.outcome === "new"
    && plan.new?.desired === SCREENER_HOLD_FOLDER
    && plan.new.passive !== true;
}

/**
 * ONE PLANNED MESSAGE, COMMITTED BEHIND THE FENCE — the only door the ingest commits through. A
 * `new` message FOLDS the fence into the change-log allocation the branch already sends, so it pays
 * no round trip for it. Sound THERE AND ONLY THERE: that branch's first write is the `messages`
 * INSERT, whose foreign key takes the mailbox row before anything else, so asking at the allocation
 * cannot invert the lock order against `MailboxService.delete`. Every other shape asks FIRST — a
 * repair holds a `messages` row well before the allocation, and an erasing removal waiting on it
 * would deadlock (measured: 40P01, the erasure as victim). Exactly once per commit, and where there
 * is a lease fence `alreadyAsked` makes that once its own opening statement, at no cost.
 */
async function commitFenced(
  plan: ChangePlan, txRepo: DrizzleRepo, deps: CommitDeps, alreadyAsked: boolean,
): Promise<ProcessResult> {
  const mailboxId = deps.mailboxId;
  // THE LEASE FENCE ASKED IT, ON A ROW IT STILL HOLDS. Its `FOR UPDATE` is the first statement of
  // this transaction and the lock is held to the commit, so no removal can land between its answer
  // and these writes — a second question here would be a second statement for an answer we have.
  if (alreadyAsked) return commitChange(plan, deps);
  if (plan.outcome !== "new") {
    await assertMailboxStillHere(txRepo, mailboxId, deps.accountId);
    return commitChange(plan, deps);
  }
  let asked: string | null | undefined;
  const result = await commitChange(plan, {
    ...deps,
    mailboxMustBeLive: {
      mailboxId,
      answer: (status) => { asked = status; refuseRemovedMailbox(status); },
    },
  });
  if (asked === undefined) await assertMailboxStillHere(txRepo, mailboxId);
  return result;
}

/** Recheck consent after the admission or provider-observed move commits. */
async function recheckThreadConsent(
  deps: SyncDeps, messageId: string, rule?: NonNullable<ChangePlan["new"]>["ruleAdmission"],
): Promise<void> {
  try {
    const undone = await deps.repo.undoThreadAdmissions?.(deps.accountId, messageId, rule);
    if (undone) deps.onScreenerHold?.(deps.accountId);
  } catch (err) {
    // The ingest or move already committed. The periodic admission pass can retry the repair.
    deps.log?.warn("screener_thread_recheck_failed", { accountId: deps.accountId, mailboxId: deps.mailboxId, err });
  }
}

/**
 * THE SWITCH-OFFS A COMMITTED INGEST OWES — after the commit, one door each, never inside the
 * ingest's transaction (its `rules` write would take the rule row after the counter and the
 * graduation's row). The message is committed either way, so a failed switch-off is logged by name
 * and the cycle goes on: like a crash before this line, it is owed again by the next override.
 */
async function runOwedDemotions(
  repo: WorkerRepo, accountId: string, mailboxId: string, owed: readonly string[], log: Logger | undefined,
): Promise<void> {
  for (const patternKey of owed) {
    try {
      await repo.demoteRoute(accountId, patternKey);
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("sync_route_demotion_failed", { mailboxId, accountId, err });
    }
  }
}

/**
 * EVERY OTHER WRITE THE CYCLE MAKES, BEHIND THE SAME FENCE — {@link commitFenced} is the door for a
 * PLANNED message and this is the door for everything else: junk restores, locators, `folder_state`,
 * `flag_state`, audit rows, delete evidence, cursors, failure records. Two passes used to write without
 * asking, planning from reads taken outside every transaction, so a removal in that gap committed into
 * a mailbox just removed; a check at the head of the cycle would not close it. ASKED FIRST IS THE LOCK
 * ORDER: `MailboxService.delete` takes the mailbox row `FOR UPDATE` first, so a writer holding a
 * message row and then asking would be its deadlock partner (40P01). ONE READ PER TRANSACTION and
 * NONE under a lease fence, whose own opening `FOR UPDATE` is that read, taken first and held longer.
 */
async function fencedLiveGroup<T>(deps: LiveScope, fn: (repo: WorkerRepo) => Promise<T>): Promise<T> {
  return fencedGroup(deps, async (repo) => {
    if (deps.fence === undefined) await assertMailboxStillHere(repo, deps.mailboxId, undefined, deps.folderAccountId);
    return fn(repo);
  });
}

/**
 * One sync pass. Returns whether the adapter still owes a backlog: a first sync is drained in bounded
 * batches (`DEFAULT_SYNC_BATCH_MAX_MESSAGES`) and the caller re-kicks instead of waiting out
 * `pollIntervalMs` — the difference between one opaque multi-hour cycle and a series of short
 * observable ones. TWO backlogs, deliberately not one flag: `hasBacklog` is INBOUND mail the adapter
 * has not handed over; `owesFiling` is OUTBOUND intent not yet on the server (filing that hit {@link
 * RECONCILE_MOVES_PER_CYCLE}). The caller re-kicks on either, turning the filing budget into a rotation
 * rather than a delay. They are separate because ONE also means "the first import is finished":
 * `stampInitialImportComplete` fires on `!hasBacklog`, and a filing queue holding the flag high would read a mid-triage mailbox as permanently partial for a reason that has nothing to do with importing.
 */
export interface SyncCycleOutcome {
  hasBacklog: boolean;
  owesFiling: boolean;
  importIncomplete?: true;
}

export async function runSyncCycle(input: SyncDeps): Promise<SyncCycleOutcome> {
  const at = freshCyclePages();
  const started = performance.now();
  const turn = input.adapter instanceof ImapAdapter && input.log !== undefined && input.seenOnly !== true
    ? { ...newImapTurnDiagnostics(), commitMs: 0, distinctCreates: 0 }
    : undefined;
  let backlog = false;
  try {
    if (input.seenOnly === true) return await seenOnlyCycle(input, at);
    const deps = turn ? { ...input, imapTurn: turn } : input;
    let result = await cycleWithKnownSet(deps, at);
    // {@link LookAgain}: what this pass missed for the first time is looked for at once, and ONCE: a
    // pass that looks never asks for another in the same visit, so nothing can keep a visit going.
    if (input.inboxOnly !== true && lookAgain.get(input.adapter)?.fresh) {
      // It reads the store for itself: the first look has moved the cursors the host read before it.
      result = await cycleWithKnownSet({
        ...deps, visit: undefined, ...(deps.startHistorySweep ? { startHistorySweep: false } : {}),
      }, at);
    }
    backlog = result.hasBacklog;
    return result;
  } catch (err) {
    // ── THE CYCLE'S VERDICT WHEN THE MAILBOX CHANGED HANDS UNDER IT ────────────────────────────
    //
    // Once, here, and then rethrown: both callers already read this class as a stand-down rather
    // than a failing mailbox, and a line per refusing boundary would be one per message. The moves
    // this cycle had already applied stand — each was made under a lease this install held at the
    // page it was made on — and the new organizer's own cycle takes it from there, which is what
    // "leave anytime" promises. Closed-set fields only: no address, and no count of anybody's mail.
    if (err instanceof OrganizerStandDownError) {
      input.log?.info("stood_down_mid_cycle", {
        mailboxId: input.mailboxId, accountId: input.accountId,
        // `phase` and `page` are WHERE, `disabledReason` and `state` are the lease's own verdict as
        // the throw carried it. Not `heldBy`: the winning claim's display name is a name somebody
        // gave their own machine, and this line has no need of it.
        phase: at.pass, page: at.page, disabledReason: err.reason, state: err.state,
        reason: "another install holds this mailbox now — the cycle stopped at this page and "
          + "issued no further move, flag or folder write",
      });
    }
    // The door declined a command mid-page: nothing of it was written, and the next gate decides.
    // `not_supplied` is no lease verdict but a cycle composed with none, which would decline the
    // same way every cycle — so it is said at error, never as the routine decline.
    if (err instanceof WriteDeclinedError) {
      const where = {
        mailboxId: input.mailboxId, accountId: input.accountId,
        phase: at.pass, page: at.page, verdict: err.reason, kind: err.write,
      };
      if (err.reason === "not_supplied") {
        input.log?.error("write_declined_mid_cycle", { ...where,
          reason: "this cycle was composed with no organizer lease, so no mail-server write is "
            + "admitted until its root supplies one" });
      } else {
        input.log?.info("write_declined_mid_cycle", { ...where,
          reason: "the lease was asked immediately before a mail-server write and did not admit "
            + "it — the cycle stopped there and the next cycle's gate re-reads the lease" });
      }
    }
    throw err;
  } finally {
    if (turn && input.adapter instanceof ImapAdapter) {
      await input.adapter.recordSyncTurn(performance.now() - started, turn, backlog, input.exchangeHistoryTargetMs);
      input.log?.info("imap_sync_turn", {
        accountId: input.accountId, mailboxId: input.mailboxId, ...turn, commitMs: Math.round(turn.commitMs),
      });
    }
  }
}

/** {@link SyncDeps.seenOnly}. The memo is watched, not bracketed: no walk reads it here. */
async function seenOnlyCycle(
  input: SyncDeps, at: CyclePageCursor,
): Promise<SyncCycleOutcome> {
  if (input.role !== "reader") throw new Error("a seen-only cycle runs with the reader's entitlement only");
  const cache = input.knownSet;
  try {
    const { owesMore } = await reconcileMailbox(cache ? { ...input, repo: watchKnownSet(input.repo, cache) } : input, at);
    return { hasBacklog: false, owesFiling: owesMore };
  } catch (err) {
    cache?.drop("cycle-threw");
    throw err;
  }
}

/** {@link runSyncCycle}'s body, with the known-set memo's cycle bracket around it. */
async function cycleWithKnownSet(
  input: SyncDeps, at: CyclePageCursor,
): Promise<SyncCycleOutcome> {
  const cache = input.knownSet;
  // NO CACHE ⇒ NOT ONE LINE OF THIS RUNS. The loop below is reached with the caller's own repo and
  // reads `listKnownLocators` exactly as it always did.
  if (!cache) return syncCycleWithin(input, at);
  cache.beginCycle();
  try {
    const out = await syncCycleWithin({ ...input, repo: watchKnownSet(input.repo, cache) }, at);
    const census = cache.census();
    // Logged only on a cycle that actually went to the database, which is the cycle where the memo
    // cost something. An idle cycle is SILENT: a host serving many mailboxes at a short poll
    // interval would otherwise emit one line per mailbox per interval, for ever, to say that
    // nothing happened.
    if (census.dbReads > 0) {
      input.log?.info("known_set_read", {
        mailboxId: input.mailboxId, accountId: input.accountId,
        rows: census.rows, bytes: census.bytes, bytesSaved: census.bytesSaved,
        droppedBy: census.droppedBy,
        retainedBytes: census.retainedBytes,
        processRetainedBytes: census.processRetainedBytes,
        processBudgetBytes: census.processBudgetBytes,
        reason: "the in-memory known-set was cold or had been dropped, so this cycle re-read it " +
          "from the database. `droppedBy` names the repo write (or the leadership event) that " +
          "dropped it, and reads `evicted` when the process's shared locator budget needed the " +
          "room for another mailbox; `bytesSaved` is the estimated wire bytes this attachment has " +
          "not read since it began; `processRetainedBytes` against `processBudgetBytes` is how " +
          "close every memo in this process together is to that budget",
      });
    }
    return out;
  } catch (err) {
    // ANY throw, and deliberately without inspecting it. A cycle that died may have died between a
    // write and its own record of that write — a `DatabaseFaultError` most of all, where the true
    // outcome of the statement is exactly what is unknown. The conservative rule is the whole
    // contract of this object: any ambiguity, drop it and re-read.
    cache.drop("cycle-threw");
    throw err;
  }
}

async function syncCycleWithin(
  deps: SyncDeps, at: CyclePageCursor,
): Promise<SyncCycleOutcome> {
  const { repo, adapter, accountId, mailboxId, classifier, credits, trustedAuthservIds, ohboxPolicy, ohboxBar, screeningCutoff, importHold, storageCap, log } = deps;
  let cycleSpecialFolders: SpecialFolderMap | undefined;
  const specialFoldersForCycle = async (): Promise<SpecialFolderMap> =>
    cycleSpecialFolders ??= await specialFoldersOfCycle(deps);
  // THE CYCLE'S LOOKUP BUDGET, once: every letter this cycle plans, the retry pass's included, spends
  // the same one, so its senders' name servers can hold the cycle that long and no longer.
  const signatures = signaturesForCycle(deps.signatures);
  /**
   * THE ONE DERIVATION. See {@link SyncDeps.role}.
   *
   * `=== "reader"` and not `!== "organizer"`, so a value this build does not recognise reads as
   * ORGANIZER — which is the pre-0083 behaviour of every caller that predates the field, and is
   * what keeps the existing test call sites routing byte-identically. The safety is not this
   * default; it is the census over product source, which is the only place a wrong role could
   * come from.
   */
  let readerMode = deps.role === "reader";
  const deadLetters = deps.deadLetters ?? new DeadLetterLedger();
  const version = deps.buildVersion ?? UNLABELLED_BUILD;
  deadLetters.beginCycle();
  // ── THE DURABLE LEDGER IS READ BEFORE THE CURSOR IS BUILT, AND IT MAY THROW ────────────────
  //
  // `buildCursor` merges the ledger into every folder's known-set, so hydrating after it would
  // publish a cursor computed as though nothing were owed. And the throw is not caught: a cycle that
  // cannot read `message_failures` does not know which UIDs are outstanding, and the failure mode of
  // guessing "none" is advancing a Sent watermark over mail it has no record of — which is the loss
  // this table exists to stop. An unreadable table is an infrastructure fault and is handled like
  // one: no cursor written, the mailbox's ordinary failure counting takes over.
  const failures = deps.visit?.failures ?? await repo.listMessageFailures(mailboxId);
  deadLetters.reconcile(failures);
  // THE LOCAL BACKSTOP'S RUN, as the store has it (see `DeadLetterLedger.holdsAtCap`), so a hold
  // outlives a relaunch under this build's label and a new label starts the count again.
  const heldBefore = deadLetters.writeOffsHeldSince !== null;
  if (deadLetters.holdsAtCap) await deadLetters.hydrateRunFrom(repo, mailboxId, version);

  // ── USER-COMMANDED FOLDER OPERATIONS, FIRST (FOLDERS-SPEC.md stage 2) ──────────────────────
  //
  // Before the cursor is even built, so this same cycle's `changesSince` already observes the
  // result: a created folder is scanned, a renamed subtree's swapped cursors line up with the
  // server's renamed tree, a deleted folder is simply absent from the LIST. The pass runs inside
  // this mailbox's serial cycle (one organizer — nothing else can touch the tree beside it), its
  // consequences ride the fenced group, and only fence refusals leave it: a command that fails
  // for any other reason is deferred or failed ON ITS OWN ROW (`folder_ops.status`), never by
  // wedging the mailbox's mail flow behind it.
  let folderOpsOweMore = false;
  /* Both user-commanded passes are the organizer's, and this gate was missing. `SyncDeps.role`'s own
   * doc says a reader skips the folder-ops pass and the one-time junk sweep — it said so before this
   * line existed, a FALSE CLAIM in a file where a comment is the claim under test, and the gap it
   * described was the more exploitable half of the reader mode. Both passes execute COMMANDS RECORDED
   * EARLIER by an install that was the organizer when the person pressed (a `folder_ops` row, or
   * the sweep request in `pass_progress`), and neither is refused at the API once recorded — so a
   * demotion between the press and the cycle turned a queued command into a real IMAP mutation on a
   * mailbox another install now organizes, with nobody at the screen. They are SKIPPED, not deferred:
   * the rows stand and the organizer's own cycle serves them, like `reconcileFolders`. */
  if (!readerMode && !deps.inboxOnly && deps.visit?.operations !== false) {
  try {
    // ONE SLICE, ONE PAGE. The pass asks the lease before every mutation it issues; what the cursor
    // records is that a refusal inside it belongs to the folder-ops page of this cycle.
    openPage(at, "folder_ops");
    const opsOut = await folderOpsPass({
      repo,
      adapter,
      accountId,
      mailboxId,
      ...(log !== undefined ? { log } : {}),
      write: (fn) => fencedLiveGroup({ ...deps, folderAccountId: accountId }, fn),
      // The check before EVERY IMAP mutation the pass issues — the same fresh leadership read
      // every other mutation site in this file takes (see the fence block up top). The fenced
      // `write` covers only the database half; without this a stale worker could CREATE or
      // sweep a mailbox another worker has taken over.
      writeAuthority: writeAuthorityOf(deps),
    });
    // A folder delete that ran out its per-cycle chunk budget still owes work: report it the
    // way the filing budget does, so the caller re-kicks and the mailbox rotates to the back
    // of the queue instead of monopolizing it or waiting out a poll interval.
    folderOpsOweMore = opsOut.owesMore;
  } catch (err) {
    rethrowRefusal(err);
    log?.warn("folder_ops_pass_failed", { mailboxId, accountId, err });
  }
  }

  // ── AND THE QUEUED "NOT JUNK" PRESSES, IN THE SAME SLOT (FOLDERS-SPEC.md §16.2) ────────────
  //
  // Same place as the folder verbs and for the same reason: a USER-COMMANDED act the organizer
  // executes BEFORE the cursor is built, so this cycle's `changesSince` already observes the
  // rescued message arriving in INBOX with its bytes. Driven from the REPO and not through an
  // optional `SyncDeps` port: `junkSweep` above is wired in one composition alone, so on the
  // desktop and standalone doors that command is never drained and a queued row renders "Will be
  // moved to your inbox" for ever. `!readerMode` on the block above's argument, in full — the
  // press was recorded by an install that was the organizer then, so a demotion since must not
  // turn it into a move on a mailbox somebody else now organizes.
  let junkRescueOwesMore = false;
  if (!readerMode && !deps.inboxOnly && deps.visit?.rescues !== false) {
    try {
      // ONE SLICE, ONE PAGE — the pass asks the lease before every move it issues; what the cursor
      // records is that a refusal inside it belongs to this cycle's junk_rescue page.
      openPage(at, "junk_rescue");
      const out = await junkRescuePass({
        repo, adapter, accountId, mailboxId,
        ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
        writeAuthority: writeAuthorityOf(deps),
      });
      junkRescueOwesMore = out.owesMore;
      if (out.moved + out.voided + out.deferred + out.refused > 0) {
        log?.info("junk_rescue_pass_ran", {
          mailboxId, accountId,
          moved: out.moved, voided: out.voided, deferred: out.deferred, refused: out.refused,
        });
      }
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("junk_rescue_pass_failed", { mailboxId, accountId, err });
    }
  }

  // The one-time sweep, when its press is recorded (FOLDERS-SPEC.md §16.1). Same slot as the folder
  // verbs and for the same reason: a USER-COMMANDED act executed by the organizer inside its serial
  // cycle before the cursor is built, so this cycle's `changesSince` already observes the moves. The
  // pass is `junkSweepPass` — the operator CLI's exact function — with every IMAP mutation behind the
  // same fresh leadership read (`guard`) and every completion write inside the fenced group (`write`).
  // ONE BOUNDED SLICE PER CYCLE, retired only when the pile is drained: the pass takes a per-cycle
  // limit so a large pile rotates through the queue instead of monopolizing it, and the stamp is
  // retired ONLY when nothing is movable — or when a run that EXAMINED EVERY remaining candidate moved
  // NOTHING (a pile the server refuses). The clear compares the OBSERVED token; a pass that throws
  // leaves the stamp standing (the sweep is idempotent). While the pile drains, `owesFiling` re-kicks.
  let sweepOwesMore = false;
  // `!readerMode &&` — see the block above the folder-ops pass; the same argument, the same
  // recorded-earlier command, and the same answer (skip, the stamp stands, the organizer serves it).
  if (!readerMode && !deps.inboxOnly && deps.junkSweep !== undefined && deps.visit?.sweep !== false) {
    try {
      const observed = await deps.junkSweep.requested();
      if (observed !== null) {
        // The sweep's one bounded window is this cycle's junk_sweep page — see the folder-ops note.
        openPage(at, "junk_sweep");
        const res = await deps.junkSweep.run({
          writeAuthority: writeAuthorityOf(deps),
          write: (fn) => fencedLiveGroup(deps, fn),
          // The press this slice belongs to — see the port's own note. The same token the clear
          // below compares, so a press that lands mid-sweep is served by the next cycle with its
          // own fresh scan state rather than inheriting this one's.
          command: observed,
        });
        const left = await deps.junkSweep.remaining();
        const drained = left === 0;
        // `!res.deferralsHold` IS PART OF "STUCK", the difference between retiring a command and
        // consuming it. The other three conjuncts say "a full scan of a non-empty pile moved
        // nothing", read as a server that refuses every member — the one reading that licenses
        // throwing the press away. A member skipped because its SOURCE LOCATOR WAS STALE is not
        // evidence for that and is close to evidence against it: the message is still there under a
        // different UID, the next `changesSince` re-finds it by Message-ID, and the sweep then moves
        // it. A recycled folder makes EVERY member skip at once — the shape of a fully-refused pile
        // and not one — so without this clause the press was retired by a condition that clears on its
        // own. A cycle with any deferral keeps the stamp and re-kicks, terminating as adoption repoints them.
        const stuck = !drained && res.moved.length === 0 && !res.deferralsHold && res.examinedAll;
        if (drained || stuck) {
          await deps.junkSweep.clear(observed);
        } else {
          sweepOwesMore = true;
        }
        log?.info("junk_sweep_command_ran", {
          mailboxId, accountId, moved: res.moved.length, skipped: res.skipped.length,
          deferred: res.deferred,
          junkFolder: res.junkFolder, remaining: left,
          retired: drained || stuck,
          // The retired-while-nonempty line must not name a cause it did not observe. There are TWO
          // ways to reach `stuck` with opposite diagnoses, so one sentence for both is wrong half the
          // time: a pile the server refuses is a provider problem; a pile whose members are not at the
          // locators the mirror holds is our bookkeeping, and the exemption for it has just run out.
          // This line said "the server refused every member" for both — an operator reading it on the
          // second case would go interrogate a mail server that refused nothing. `res.deferred > 0` is
          // the discriminator and the honest one: the per-window count is still reported truthfully
          // even on the scan where the exemption stops holding the press, which is why the count and
          // the gate were split into two fields.
          reason: drained
            ? "the account's user pressed the one-time Quarantine→Junk offer; the pile is drained and the command retired"
            : stuck
              ? res.deferred > 0
                ? "a full scan moved nothing and its members were not at the locators the mirror holds; the deferral allowance is spent, so the command is retired rather than re-kicking for ever; the offer returns with what is left"
                : "a full scan moved nothing — the server refused every member — so the command is retired rather than retried every cycle; the offer returns with what is left"
              : res.deferralsHold
                ? "some members are no longer at the locator the mirror holds; the command stands and the mailbox is re-kicked, so the next window sweeps them if the next scan re-finds them"
                : "one bounded window ran; the command stands and the mailbox is re-kicked for the next window",
        });
      }
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("junk_sweep_command_failed", { mailboxId, accountId, err });
    }
  }

  // ── THE PRE-0.22 NEWS SPELLING, REPAIRED (see `news-repair.ts`) ────────────────────────────
  //
  // Before the filing and the cursor, so this cycle files from the repaired locators and its walk
  // reads the repaired known-set. The organizer's alone, database only, one chunk a visit; a
  // failure other than a refusal leaves it for the next visit.
  let repairOwesMore = false;
  if (!readerMode && !deps.inboxOnly) {
    try {
      const out = await legacyNewsRepairPass({
        repo, adapter, accountId, mailboxId, write: (fn) => fencedLiveGroup(deps, fn),
        ...(log !== undefined ? { log } : {}),
      });
      repairOwesMore = out.owesMore;
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("legacy_news_repair_failed", { mailboxId, accountId, err });
    }
  }

  // ── A PENDING MOVE BEFORE THE WALK (see `SyncDeps.fileBeforeWalk`) ─────────────────────────
  //
  // Before the cursor, so the walk below already reads the moved message at its new locator: the
  // completion writes it, and `buildCursor` reads it as known. A member gone from its source stays
  // pending and the walk adopts it, as after a crash. A refusal ends the cycle; any other failure
  // is the tail pass's to retry, and must not stop new mail coming in.
  if (!deps.inboxOnly && deps.fileBeforeWalk === true && !readerMode) {
    try {
      await reconcileFolders(deps, at, true, specialFoldersForCycle);
    } catch (err) {
      if (organizerFoldersUnavailable(err)) {
        await deps.onOrganizerFoldersUnavailable?.();
        readerMode = true;
        deps = { ...deps, role: "reader" };
      } else {
        rethrowRefusal(err);
        log?.warn("filing_before_walk_failed", {
          mailboxId, accountId, err,
          reason: "the pending moves could not be filed before the folder walk; the walk runs and "
            + "the reconcile pass after it files them",
        });
      }
    }
  }

  // ── A LEGACY ohmail/Reads BESIDE News, FOLDED IN (see `news-fold.ts`) ─────────────────────
  //
  // Before the cursor, so this pass's walk reads the folded letters in News. The organizer's
  // alone; a failure other than a refusal leaves it for the next pass.
  if (!readerMode && !deps.inboxOnly && (adapter.legacyNewsBeside?.() ?? null) !== null) {
    try {
      openPage(at, "news_fold");
      await newsFoldPass({
        adapter, accountId, mailboxId, writeAuthority: writeAuthorityOf(deps), ...(log !== undefined ? { log } : {}),
      });
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("news_fold_failed", { mailboxId, accountId, err });
    }
  }

  const persistedFolders = new Map<string, PersistedFolderCursor>();
  const memo = deps.knownSet;
  const boundedColdRead = adapter instanceof ImapAdapter && memo !== undefined && !memo.warm
    && !!repo.listKnownLocatorsWithin && !!repo.listKnownLocatorRange;
  const releaseProjection = boundedColdRead && !memo.paged ? await memo.reserveWorking(KNOWN_COLD_PROJECTION_ROWS + 1) : undefined;
  const looking = deps.inboxOnly ? undefined : lookAgain.get(adapter);
  let cursor: ImapCursor;
  let batch: Awaited<ReturnType<typeof adapter.changesSince>>;
  try {
    if (adapter instanceof ImapAdapter && repo.imapHistoryStore) {
      await adapter.useHistoryStore(repo.imapHistoryStore(accountId, mailboxId));
    }
    cursor = await buildCursor(repo, mailboxId, deadLetters, deps.census, memo, persistedFolders, boundedColdRead, deps.visit);
    // The bounded whole-projection probe is consumed before opening smaller pages.
    if (cursor.knownWindows) releaseProjection?.();
    batch = !deps.inboxOnly && deps.batchMessages === undefined && deps.startHistorySweep === undefined && deps.imapTurn === undefined
      && deps.exchangeHistoryTargetMs === undefined && deps.exchangeHistorySliceMs === undefined && !deps.preserveStoredBodies
      && looking === undefined
      ? await adapter.changesSince(cursor)
      : await adapter.changesSince(cursor, {
        ...(deps.inboxOnly ? { inboxOnly: true } : {}),
        ...(deps.batchMessages === undefined ? {} : { messages: deps.batchMessages }),
        ...(deps.imapTurn === undefined ? {} : { diagnostics: deps.imapTurn }),
        ...(deps.exchangeHistoryTargetMs === undefined ? {} : { exchangeHistoryTargetMs: deps.exchangeHistoryTargetMs }),
        ...(deps.exchangeHistorySliceMs === undefined ? {} : { exchangeHistorySliceMs: deps.exchangeHistorySliceMs }),
        ...(deps.startHistorySweep === undefined ? {} : { startHistorySweep: deps.startHistorySweep }),
        ...(deps.preserveStoredBodies ? { newestHistoryFirst: true } : {}),
        ...(looking === undefined ? {} : { lookAgain: looking.folders }),
      });
  } finally {
    releaseProjection?.();
  }
  if (!readerMode && adapter.organizerFoldersNeedCheck?.()) {
    // A helper disappeared during the walk. Use the reader's ingest plan for this batch too.
    await deps.onOrganizerFoldersUnavailable?.();
    readerMode = true;
    deps = { ...deps, role: "reader" };
  }
  // A Sent folder made after the attach, written down before this batch's own copies are ingested.
  // Not after an overrun: the breach retired this connection, and the re-dial asks next cycle.
  if (!deps.inboxOnly && !deps.fence?.lost() && batch.overrun === undefined && batch.scanFailure === undefined) {
    try {
      await recordAppearedSentFolder(adapter, repo, accountId, mailboxId);
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("sent_folder_record_failed", { mailboxId, accountId, err });
    }
    // A Trash made after the attach: the organizer's to find, a reader deletes nothing.
    if (!readerMode) {
      try {
        await recordAppearedTrashFolder(adapter, repo, accountId, mailboxId);
      } catch (err) {
        rethrowRefusal(err);
        log?.warn("trash_folder_record_failed", { mailboxId, accountId, err });
      }
    }
  }
  for (const folder of batch.incompleteFolders ?? []) {
    log?.warn("sync_folder_read_incomplete", {
      mailboxId, accountId, folderLabel: folderLabel(folder), kind: batch.incompleteReasons?.[folder] ?? "unstated",
    });
  }
  if (deps.census !== undefined) {
    deps.census.observed += batch.creates.length + batch.moves.length
      + batch.flagChanges.length + batch.deletes.length + (batch.resetGone?.length ?? 0);
  }
  // A folder whose STORED cursor this build could not read was scanned from cold — the adapter has
  // no logger and reports the names instead, and a re-bootstrap that nobody records is the
  // silent state the row is about. One line per folder, labelled: a folder a person made carries
  // their own words.
  for (const folder of batch.rebootstrapped ?? []) {
    log?.warn("folder_cursor_unreadable", {
      mailboxId, accountId, folderLabel: folderLabel(folder),
      reason: "the stored cursor for this folder is not a shape this build can read, so the "
        + "folder was scanned from cold and its cursor rewritten",
    });
  }

  /**
   * Folders holding a change that FAILED and was NOT consumed. Their cursor is not written and
   * the cycle ends by rethrowing, so nothing is acknowledged past work still owed.
   */
  const deferred = new Set<string>();
  let firstDeferredError: unknown = null;

  // ── RUNS (see {@link SyncDeps.ingestRuns}) ─────────────────────────────────────────────────
  const runs = deps.ingestRuns;
  const snapshot = runs === undefined ? null : planSnapshot(repo, runs.maxAgeMs);
  const planRepo = snapshot?.repo ?? repo;
  let open: OpenRun | null = null;

  /**
   * COMMIT THE OPEN RUN — one transaction, in letter order, then each letter's bookkeeping as its
   * own commit would have done it. A refusal or a fault of ours fails the cycle with nothing of the
   * run written (the next cycle fetches it again); any other failure commits each letter alone,
   * the per-letter poison isolation exactly.
   */
  const arrivals = deps.inboxOnly && deps.fileArrivals && !readerMode ? new Set<string>() : undefined;
  async function flushRun(): Promise<void> {
    const run = open;
    if (run === null) return;
    open = null;
    const members = run.members;
    let out: IngestRunResult | null;
    try {
      out = await fencedIngest(deps, async (txRepo) => {
        const persist = (txRepo as WorkerRepo).persistNewRun;
        if (typeof persist !== "function") return null;
        const input = members.map((m) => ({ plan: m.plan.new!, insert: m.insert }));
        const ctx: IngestRunContext = { accountId, mailboxId, storageCap, preserveStoredBodies: deps.preserveStoredBodies, ...(deps.observedSince !== undefined ? { observedSince: deps.observedSince } : {}) };
        /* OLDER SENT HISTORY TEACHES IN THE RUN'S OWN TRANSACTION, as `commitChange` teaches it for a
           letter alone — and FIRST, before the run's rows: `contacts` before the account's change-log
           counter, which `persistNewRun` takes with its last statement and every writer takes LAST
           (`commitChange`'s order). The learn reads none of the run's rows (only own letters stored by
           the review's answer), and rolls back with the run; a member that then falls back to a commit
           of its own learns again there, which writes nothing new. */
        const letters = members
          .flatMap((m) => (m.plan.new!.learnHistoricCorrespondents ? [m.plan.new!.learnHistoricCorrespondents] : []));
        const learn = (txRepo as WorkerRepo).learnHistoricCorrespondents;
        if (letters.length > 0 && typeof learn === "function") await learn.call(txRepo, accountId, mailboxId, letters);
        if (deps.fence !== undefined) return persist.call(txRepo, input, ctx);
        // Unfenced, the change-log allocation asks the mailbox, as {@link commitFenced}'s `new` arm.
        let asked: string | null | undefined;
        const result = await persist.call(txRepo, input, {
          ...ctx, mailboxMustBeLive: { mailboxId, answer: (status) => { asked = status; refuseRemovedMailbox(status); } },
        });
        if (asked === undefined) await assertMailboxStillHere(txRepo, mailboxId);
        return result;
      });
    } catch (err) {
      if (err instanceof LeaseUnavailableError) throw err;
      rethrowRefusal(err);
      if (classifyIngestFault(err).domain === "infrastructure") {
        if (isStoreStatementFault(err)) deadLetters.noteStoreFault();
        throw err;
      }
      log?.warn("sync_ingest_run_fell_back", {
        mailboxId, accountId, letters: members.length, err,
        reason: "the run could not be stored in one transaction and nothing of it was written; "
          + "each letter is committed alone",
      });
      out = null;
    }
    const stored = out?.persisted ?? 0;
    if (arrivals && out) for (const id of out.messageIds) arrivals.add(id);
    if (deps.imapTurn) deps.imapTurn.distinctCreates += stored;
    for (const m of members.slice(0, stored)) noteCommitted(m.ch, m.plan);
    // The next run is planned from fresh reads: a rule made meanwhile applies from it.
    snapshot?.drop();
    for (const m of members.slice(stored)) await attempt(m.ch, () => commitAlone(m.ch, m.plan));
  }

  /**
   * Per-change failure boundary. The three outcomes are the whole fix. `applied` continues. `skip`
   * records the item durably as evidence, declares it consumed, and continues — the batch reaches B.
   * `retry` holds the folder's cursor and remembers the error to rethrow after the batch, leaving the
   * mailbox's existing failure counting and quarantine cadence exactly as it was.
   * `ClassifierFaultError` and `LeaseUnavailableError` are rethrown IMMEDIATELY and by class, as at the
   * caller's own catch arms: a model outage or an unreadable lease is not evidence about the message,
   * and counting attempts against it would eventually write off good mail because somebody else had an incident.
   */
  async function attempt(ch: Change, run: () => Promise<void>): Promise<void> {
    const site = siteOf(ch);
    if (deadLetters.has(site.folder, site.uidValidity, site.uid)) return;
    // The fence's synchronous tripwire, BEFORE the work: `planChange` may spend a classifier
    // call on this message, and a process that has already observed losing its lease must not
    // spend anything on mail it no longer organizes. The commit below would be refused anyway;
    // this line is what makes the refusal cost nothing.
    if (deps.fence?.lost()) {
      throw new LeaderFencedError("the leader lease is gone — this cycle stops before the next message");
    }
    try {
      await run();
    } catch (err) {
      // The letters planned before this one are stored before the cycle stops on it.
      if (err instanceof ClassifierFaultError) { await flushRun(); throw err; }
      if (err instanceof LeaseUnavailableError) throw err;
      // The two REFUSALS leave here too, and `MailboxRemovedError` is one of them: counting an
      // attempt against a lost lease would spend a customer's mail on our own handover, and
      // writing a `message_failures` row for a removed mailbox would leave a record of somebody's
      // mail behind in a mailbox they removed. Through {@link rethrowRefusal} rather than the
      // list above, so the class is decided in ONE place for every arm in this file.
      rethrowRefusal(err);
      const fault = classifyIngestFault(err);
      if (fault.domain === "infrastructure") {
        // Ours, not the message's. Fail the cycle the way a bare throw did before this boundary: no
        // attempt counted, no cursor written for this folder, nothing written off. There was a
        // `deferred.add(site.folder)` here and it was DEAD, which matters because it read as
        // load-bearing: the throw is what holds every cursor (the `await attempt(...)` call sites have
        // no `catch` between them and the `deferred.has(folder)` read in the cursor loop), so this
        // throw leaves the function and that read is never reached this cycle. Deferring one folder was
        // unobservable — and narrower than the truth, since an infrastructure fault must hold ALL
        // folders' cursors. Do not re-add it: it would suggest the cycle continues past this point.
        // The device store's own refusal is the hold's news too: the mail is not arriving, and it is ours.
        if (isStoreStatementFault(err)) deadLetters.noteStoreFault();
        await flushRun();
        throw err;
      }
      await writeOff(ch.locator, fault, err);
    }
  }

  /**
   * THE ONE DOOR A MESSAGE IS WRITTEN OFF BY — the ledger's verdict (its per-cycle cap and the
   * local backstop's hold), then the durable row. The per-change boundary above and a pass that
   * stopped at one message's read-bound overrun both come through here.
   */
  async function writeOff(
    locator: NativeLocator, fault: { code: MessageFailureCode; deterministic: boolean }, err: unknown,
  ): Promise<void> {
    // The run before this letter is stored first, so commits stay in the order the letters came.
    await flushRun();
    const { uidValidity: siteEpoch, uid: siteUid } = parseRef(locator.ref);
    const site = { folder: locator.folder, uidValidity: siteEpoch, uid: siteUid };
    const verdict = deadLetters.record(locator, fault);
    if (verdict === "retry") {
      deferred.add(site.folder);
      if (firstDeferredError === null) firstDeferredError = err;
      log?.warn("sync_message_deferred", {
        mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        code: fault.code, err,
        reason: "this message failed but has not exhausted its attempts — the folder's cursor is " +
          "held and the cycle fails, so nothing is acknowledged past it",
      });
      return;
    }
    // ── THE DURABLE RECORD, AND IT IS *NOT* BEST-EFFORT ──────────────────────────────────
    //
    // This write is the only reason the cursor is allowed to cross this UID. On the Sent folder
    // the cursor IS a UID watermark, so a skip whose row is missing is a message nothing will ever
    // enumerate again — the mail-loss defect, reachable through a database hiccup instead of
    // through a restart. So a failure here REVOKES the terminal decision and takes the `retry`
    // arm: the folder's cursor is held, the cycle fails, and the mailbox's ordinary quarantine
    // cadence makes the problem loud. Content-free, exactly as the audit row below is: folder,
    // epoch, UID, closed-set code, and nothing a sender chose.
    let attempts: number;
    try {
      attempts = await fencedLiveGroup(deps, (r) => r.recordMessageFailure(mailboxId, {
        accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        code: fault.code, version,
        nextAttemptAt: nextAttemptAfter(fault.code, 1, new Date()),
      }));
    } catch (writeErr) {
      deadLetters.revoke(locator);
      // Revoked FIRST, then the fence refusal propagates: the in-memory terminal decision must
      // not outlive a durable record that was refused, whoever refused it.
      rethrowRefusal(writeErr);
      deferred.add(site.folder);
      if (firstDeferredError === null) firstDeferredError = writeErr;
      log?.error("sync_message_skip_unrecordable", {
        mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        code: fault.code, err: writeErr,
        reason: "this message could not be processed AND the durable record of that could not be " +
          "written — the folder's cursor is held rather than advanced past mail nothing would " +
          "ever enumerate again",
      });
      return;
    }
    deadLetters.noteProgressIn(site.folder);
    log?.error("sync_message_skipped", {
      mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
      code: fault.code, skipped: deadLetters.skipped, attempts, err,
      reason: "this message cannot be processed and has been declared consumed — the rest of the " +
        "batch and all later mail continue, which is what one poison message used to prevent. It " +
        "is recorded durably and re-read by UID on a schedule; the cursor may cross it",
    });
    // The USER-FACING evidence, best-effort and content-free: their own tooling reads `audit_log`,
    // and unlike the row above this one carries no recovery, so a bookkeeping failure here must not
    // resurrect the wedge the skip decision exists to end.
    try {
      await fencedLiveGroup(deps, (r) => r.recordAudit(
        accountId, "sync.message_skipped",
        {
          mailboxId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
          code: fault.code,
        },
        null,
      ));
    } catch (auditErr) {
      rethrowRefusal(auditErr);
      log?.warn("sync_message_skip_audit_failed", {
        mailboxId, accountId, folder: site.folder, uid: site.uid, err: auditErr,
      });
    }
  }

  // Disappearances first, and that order is the point. `batch.deletes` was consumed by NOTHING —
  // described as a cursor-only signal, which left `classifyDedup` unable to tell a user's move from a
  // stranger's delivery: a sender can make a locator APPEAR, only the user can make a stored locator
  // DISAPPEAR, and the disappearance was thrown away. Recorded BEFORE the ingest loop, so this cycle's
  // deletes are evidence for this cycle's creates (covering the two shapes `correlateMoves` cannot
  // pair — a message with no Message-ID, and a delete and create in different batches). THE EPOCH
  // GUARD: the adapter emits every prior UID as a delete when a folder's epoch changes, but those UIDs
  // were renumbered, not lost, so a delete is only believed when its epoch is the one the server
  // reports NOW (`epochsObserved`, read off the locators minted this pass; neither available ⇒ skip).
  const observedEpochs = epochsObserved(batch);
  // THE SERVER'S OWN STATEMENTS go per folder in ONE transaction and outside the cap: a folder it
  // says does not exist, and the prior-epoch deletes a reset's whole re-read proved gone. The
  // reset's proof is made once, on the pass that sees the reset, so a cap would strand the rest.
  const goneFolders = new Set(batch.foldersGone ?? []);
  const proved = new Map<string, { kind: "folder_gone" | "reset_reread"; changes: Change[] }>();
  const prove = (kind: "folder_gone" | "reset_reread", ch: Change): void => {
    const f = ch.locator.folder;
    const group = proved.get(f) ?? { kind, changes: [] };
    group.changes.push(ch);
    proved.set(f, group);
  };
  for (const ch of batch.resetGone ?? []) prove("reset_reread", ch);
  const believed: Change[] = [];
  for (const ch of batch.deletes) {
    const site = siteOf(ch);
    const live = observedEpochs.get(site.folder) ?? batch.newCursor.folders[site.folder]?.uidValidity;
    if (live === undefined || !sameEpoch(epochOf(live), epochOf(site.uidValidity))) continue;
    // The legacy News name stated gone is News under its old spelling: its letters are not deletes.
    // The organizer's repair re-points them (`news-repair.ts`), and the row retires once it has.
    if (goneFolders.has(site.folder) && site.folder === LEGACY_NEWS_FOLDER) continue;
    if (goneFolders.has(site.folder)) { prove("folder_gone", ch); continue; }
    believed.push(ch);
  }
  // Every copy this pass reports gone, past the cap too: a promoted copy among them is a deletion.
  const goneKey = (l: NativeLocator): string | null => {
    const { uidValidity, uid } = parseRef(l.ref);
    const e = epochOf(uidValidity);
    return e.known ? `${l.folder}\u0000${e.value}\u0000${uid}` : null;
  };
  const vanishing = new Set<string | null>([...believed, ...[...proved.values()].flatMap((g) => g.changes)]
    .map((ch) => goneKey(ch.locator)));
  vanishing.delete(null);
  // {@link LookAgain}: a letter missed for the first time is only looked for.
  const notSeen = batch.notSeen ?? 0;
  const look: LookAgain = { missing: new Set(), folders: new Map(), again: false, fresh: false, kicked: false };
  const lookFor = (ch: Change): void => {
    const key = goneKey(ch.locator);
    if (key === null) return;
    look.missing.add(key);
    const uids = look.folders.get(ch.locator.folder) ?? [];
    uids.push(parseRef(ch.locator.ref).uid);
    look.folders.set(ch.locator.folder, uids);
  };
  if (batch.notSeen !== undefined) {
    for (const ch of believed.splice(0)) {
      const key = goneKey(ch.locator);
      if (notSeen === 0 && key !== null && looking?.missing.has(key)) believed.push(ch);
      else lookFor(ch);
    }
    if (notSeen > 0) {
      // A folder's end is stated again by every pass, so it can wait; a reset's proof is made ONCE.
      look.again = goneFolders.size > 0;
      for (const folder of goneFolders) { look.folders.set(folder, []); proved.delete(folder); }
      goneFolders.clear();
    }
  }
  // What a proof takes away was first missed by this very pass, which may have opened its new place
  // before: the reaper waits for the next one.
  const provedNow = batch.notSeen !== undefined && [...proved.keys()].some((folder) => !looking?.folders.has(folder));
  if (provedNow) look.again = true;
  // A copy the expunge promoted is where the letter now is: a settled, live row follows it, as the
  // arrival would have had the expunge come first. In the forget's own group: once that commits the
  // vanished UID leaves the known-set and is never reported again. No IMAP command here.
  const sentPath = batch.deletes.length > 0 || proved.size > 0 ? (await sentFolderOf(deps)).sentFolder ?? null : null;
  const junkPath = batch.deletes.length > 0 || proved.size > 0 ? (await specialFoldersForCycle()).junkFolder : null;
  const owedDemotions: string[] = [];
  const withdrawnConsent: string[] = [];
  const settleOwed = async (): Promise<void> => {
    for (const id of withdrawnConsent.splice(0)) await recheckThreadConsent(deps, id);
    await runOwedDemotions(repo, accountId, mailboxId, owedDemotions.splice(0), log);
  };
  /** Answers the copy that is the letter's place from now on, or null where that did not change. */
  const forgetAndSettle = async (r: WorkerRepo, gone: NativeLocator): Promise<NativeLocator | null> => {
    const copy = await r.forgetInstanceAt(mailboxId, gone);
    if (copy == null) return null;
    const place = { folder: copy.folder, ref: copy.ref };
    if (copy.tombstoned || copy.folder === sentPath || vanishing.has(goneKey(copy))) return place;
    const state = await r.getFolderState(copy.messageId);
    if (state === null) return place;
    // The witness is where the letter is SHOWN, not the place just lost: of several copies that went, an
    // earlier one may have been its folder. SETTLED is the stored reconciliation state's answer, not the
    // pair — the Spam shape settles with its folders apart. A row that waits, was deferred or refused is
    // a press still owed, and wins.
    const from = canonicalDestination(state.desiredFolder);
    const settled =
      state.reconcileStatus !== undefined
        ? state.reconcileStatus === "reconciled"
        : canonicalDestination(state.observedFolder) === from;
    if (!settled || canonicalDestination(copy.folder) === from) return place;
    // The person's OWN settled Spam is never adopted elsewhere: the decision stands and the place
    // is answered as today. A letter the server or another program put in Spam keeps following
    // its remaining copy.
    if (state.lastSetBy === "us" && from === SPAM_PILE) return place;
    const adopted = await adoptPromotedCopy({
      repo: r, routing: r, accountId, mailboxId,
      ...(deps.observedSince !== undefined ? { observedSince: deps.observedSince } : {}),
    }, copy.messageId, state, copy.folder, junkPath);
    if (adopted.owedDemotion !== null) owedDemotions.push(adopted.owedDemotion);
    if (from === "INBOX") withdrawnConsent.push(copy.messageId);
    return place;
  };
  // Junk's and Trash's own checks answer for letters without a place: they ask again where one of theirs
  // loses it now. NOT at every loss: a check walks every letter filed there.
  const losing = [...believed.slice(0, DELETE_EVIDENCE_PER_CYCLE), ...[...proved.values()].flatMap((g) => g.changes)]
    .map((ch) => ch.locator);
  if (losing.length > 0) {
    forgetJunkProof(adapter, new Set(losing.map((at) => at.folder)));
    if (await repo.anyDeletedAt?.(accountId, mailboxId, losing) ?? true) forgetTrashProof(adapter);
  }
  let deletesCapped = false;
  let deletesRecorded = 0;
  for (const ch of believed) {
    // BOUNDED — see {@link DELETE_EVIDENCE_PER_CYCLE}. The cap is counted over the deletes this
    // cycle BELIEVES, not over everything the adapter reported: a UIDVALIDITY reset's prior-epoch
    // refs are skipped above and must not spend a budget meant for real disappearances.
    if (deletesRecorded >= DELETE_EVIDENCE_PER_CYCLE) {
      deletesCapped = true;
      if (batch.notSeen !== undefined) believed.slice(deletesRecorded).forEach(lookFor);
      break;
    }
    await fencedLiveGroup(deps, (r) => forgetAndSettle(r, ch.locator));
    deletesRecorded++;
  }
  if (deletesCapped) {
    log?.info("sync_delete_evidence_capped", {
      mailboxId, accountId, considered: deletesRecorded,
      reason: "this cycle recorded its budget of disappearances and stopped; the rest are still "
        + "in the known-set, are reported again next cycle, and the cycle re-kicks rather than "
        + "waiting for the poll",
    });
  }
  for (const [folder, { kind, changes }] of proved) {
    await fencedLiveGroup(deps, async (r) => {
      for (const ch of changes) await forgetAndSettle(r, ch.locator);
    });
    log?.info("sync_folder_instances_forgotten", {
      mailboxId, accountId, folderLabel: folderLabel(folder), kind, count: changes.length,
      reason: kind === "folder_gone"
        ? "the server stated this remembered folder does not exist, so its letters left with it"
        : "a UIDVALIDITY reset's whole re-read holds none of these letters, so they are gone",
    });
  }
  await settleOwed();

  // The reaper (mail 0065): a message whose every watched instance is gone leaves the mirror.
  // `forgetInstanceAt` above removes instances and promotes survivors, and until this pass that was
  // the END of the story — the `messages` row stayed live in every view for ever, describing mail the
  // server no longer holds. The bounded reaper stamps `deleted_at`, husks the body, and emits
  // the client delete. A moved letter can still be present in a destination we have yet to read.
  // Keep its body and let the complete retry match arrivals before reaping. Junk-parked rows
  // are excluded in the query.
  // Only a removed instance makes a victim, and its candidate read is the whole mailbox: it runs on
  // a new connection, after a reap that took its limit, when this batch removed an instance, when a
  // write that may remove one went through the memo's repo since the last reap, and hourly. Without
  // a memo to count those writes, any batch the adapter did not prove `unchanged` reaps.
  const mark = reaperMarks.get(adapter);
  const removals = deps.knownSet?.removals;
  const reapOwed = batch.deletes.length > 0 || proved.size > 0
    || reapDue(adapter, removals, Date.now(), batch.unchanged === true);
  const hasScan = (fc: PersistedFolderCursor | undefined): boolean =>
    (fc?.scanNextUid ?? 0) !== 0 || fc?.scanResetAfter !== undefined;
  const unreadFolders = new Set(batch.incompleteFolders);
  const scansOpen = [...new Set([...Object.keys(batch.newCursor.folders), ...persistedFolders.keys()])]
    .some((folder) => !unreadFolders.has(folder) && hasScan(
      batch.newCursor.folders[folder] ?? persistedFolders.get(folder),
    ));
  const scanInterrupted = batch.organizerFoldersUnread || scansOpen || batch.hasBacklog === true || batch.budgetStop !== undefined
    || batch.overrun !== undefined || batch.scanFailure !== undefined
    || !!batch.unanswered?.length || !!batch.oversize?.length;
  let reapAfterId = mark?.afterId;
  const reapAfterScan = async (confirmed?: readonly string[]): Promise<void> => {
    if (typeof repo.tombstoneInstanceless !== "function" || !reapOwed) return;
    const reaped = await fencedLiveGroup(deps, (r) =>
      typeof r.tombstoneInstanceless === "function"
        ? r.tombstoneInstanceless(accountId, mailboxId, TOMBSTONE_MAX_PER_CYCLE, confirmed)
        : Promise.resolve(0));
    reaperMarks.set(adapter, {
      drained: confirmed === undefined && reaped < TOMBSTONE_MAX_PER_CYCLE, at: Date.now(), removals,
      ...(reapAfterId === undefined ? {} : { afterId: reapAfterId }),
    });
    if (reaped > 0) {
      log?.info("sync_tombstoned_expunged", {
        mailboxId, accountId, reaped,
        reason: "every watched instance of these messages is gone from the server — the mirror " +
          "rows are tombstoned so clients stop presenting mail the mailbox no longer holds",
      });
    }
  };
  /* A letter with no place left, whoever took the last one away, may lie in a folder this pass left
     closed: the reaper waits for a pass that opened them all. One that could not settle it (a folder
     nobody can read) is not asked for again before a while, or every pass would open every folder. */
  const lookForPlaceless = async (): Promise<void> => {
    if (!reapOwed) return;
    if (repo.hasPlacelessLetters !== undefined && !await repo.hasPlacelessLetters(accountId, mailboxId)) {
      reaperMarks.set(adapter, { drained: true, at: Date.now(), removals });
      return;
    }
    oweReap(adapter);
    const last = placelessLookAt.get(adapter);
    if (last !== undefined && Date.now() - last < PLACELESS_LOOK_MS) return;
    placelessLookAt.set(adapter, Date.now());
    look.again = true;
  };
  // Two-phase, transaction-safe ingest. PLAN performs the reads +
  // optional classifier network call OUTSIDE any transaction; COMMIT persists the
  // entity rows + change_log inside ONE short transaction (tx-scoped repo, no
  // network). The physical IMAP move runs afterwards in reconcileMailbox, outside
  // the transaction. Only content-bearing changes (create/move carrying RFC822) are
  // ingested; a FLAG is a cursor-only signal, and a DELETE is the move evidence recorded above.
  // Read only when this page holds one of the account's own Sent copies — the one plan that
  // uses it — so an idle cycle and an inbound-only page pay no statement for it.
  const correspondenceSince = await consentPointFor(deps, readerMode, batch.creates);
  const ownAddresses = await ownAddressesFor(deps, readerMode, batch.creates);
  // Asked only when the page holds a letter of the provider's Junk: from when on a rule may bring one out.
  const junkLift = await junkLiftFor(deps, readerMode, batch.creates);
  /** After a letter's commit settled: the ledger's progress and the Screener's mark. */
  const noteCommitted = (ch: Change, plan: ChangePlan): void => {
    if (deps.census && (plan.outcome !== "duplicate" || relearnedUnderNewEpoch(plan))) {
      deps.census.importProgress = true;
    }
    if (deps.census && (plan.new?.learnCorrespondents ?? plan.new?.learnHistoricCorrespondents) !== undefined) deps.census.wrote = true;
    // A message STORED: the backstop's run of write-offs ends here, and a hold with it.
    if (plan.outcome === "new") { deadLetters.noteStored(); deadLetters.noteProgressIn(ch.locator.folder); }
    // A message RE-LEARNED, which a renumbered folder's re-read does once per message: progress
    // for a breach in its folder, as a store is.
    else if (relearnedUnderNewEpoch(plan)) deadLetters.noteProgressIn(ch.locator.folder);
    // AFTER the commit settles, outside the transaction — a hold that committed owes the
    // account a suggest visit ({@link SyncDeps.onScreenerHold}); a refused commit threw above.
    if (planHeldAtGate(plan)) deps.onScreenerHold?.(accountId, plan.new?.senderCheck != null);
  };
  const commitAlone = async (ch: Change, plan: ChangePlan): Promise<void> => {
    const committed = await fencedIngest(deps, async (txRepo) =>
      // The mailbox is asked about INSIDE this transaction, never before it: `planChange` above
      // ran outside any transaction and may have spent a classifier call there, which is exactly
      // the gap a removal lands in. See {@link commitFenced} for which statement carries the
      // question and {@link assertMailboxStillHere} for what it is.
      commitFenced(plan, txRepo, {
        repo: txRepo, routing: txRepo, accountId, mailboxId, storageCap, preserveStoredBodies: deps.preserveStoredBodies,
        ...(deps.observedSince !== undefined ? { observedSince: deps.observedSince } : {}),
        ...(log !== undefined ? { log } : {}),
      }, deps.fence !== undefined), plan);
    if (committed.outcome === "new") arrivals?.add(committed.messageId);
    if (deps.imapTurn && committed.outcome === "new") deps.imapTurn.distinctCreates++;
    if ((committed.outcome === "new" && (plan.new?.threadAdmission !== undefined || plan.new?.ruleAdmission !== undefined))
      || (committed.action.type === "adopt_external" && plan.existing?.state.desiredFolder === "INBOX")) {
      await recheckThreadConsent(deps, committed.messageId, plan.new?.ruleAdmission);
    }
    await runOwedDemotions(repo, accountId, mailboxId, committed.owedDemotions ?? [], log);
    noteCommitted(ch, plan);
    // A letter committed alone may have taught a sender: the next plan reads them afresh.
    snapshot?.drop();
  };
  const identityReader = imapIdentityProof(adapter);
  // A letter that this pass misses at one place and brings from another is not looked for ({@link
  // LookAgain}): it is here. Held back, the loss would make its arrival a second copy, and the letter
  // would stay shown where it no longer is.
  const forgetEmptyPlaces = async (messageId: string): Promise<NativeLocator | null> => {
    if (look.missing.size === 0) return null;
    const empty = (await repo.placesOf?.(messageId) ?? []).filter((at) => look.missing.has(goneKey(at) ?? ""));
    if (empty.length === 0) return null;
    const left = await fencedLiveGroup(deps, async (r) => {
      let copy: NativeLocator | null = null;
      for (const at of empty) copy = await forgetAndSettle(r, at) ?? copy;
      return copy;
    });
    await settleOwed();
    return left;
  };
  let triedExchangeHistory = false;
  const yieldedHistoryFolders = new Set<string>();
  for (const ch of [...batch.creates, ...batch.moves]) {
    if (ch.exchangeHistory) {
      if (triedExchangeHistory && (yieldedHistoryFolders.size > 0 || deps.shouldYieldExchangeHistory?.())) {
        // Keep the cursor behind the unprocessed UIDs. The next read can prioritize arrivals,
        // and the known-set excludes the prefix that already committed.
        yieldedHistoryFolders.add(ch.locator.folder);
        continue;
      }
      triedExchangeHistory = true;
    }
    await attempt(ch, async () => {
      // With runs on, the letter is parsed first: its keys say whether the open run must commit before it is planned.
      const raw = ch.raw;
      const parsed = runs !== undefined && raw !== undefined && raw.length > 0 ? await normalizeMime(raw, { log }) : undefined;
      // A plan reads what the letters before it stored: a run they are in is committed first.
      if (open !== null && (ch.fingerprintV2 !== undefined || parsed === undefined || runMeets(open, parsed, raw!))) await flushRun();
      const plan = await planChange(ch, { repo: planRepo, accountId, mailboxId, classifier, credits, readModelConsent: deps.readModelConsent, consentRefunds: deps.consentRefunds, routing: repo, trustedAuthservIds, signatures, ohboxPolicy, ohboxBar, screeningCutoff, correspondenceSince, importHold, readerMode, log, specialFolders: await specialFoldersForCycle(), ...junkLift, ...(ownAddresses !== undefined ? { ownAddresses } : {}),
        forgetEmptyPlaces, ...identityReader }, parsed);
      if (runs !== undefined && parsed !== undefined && runnable(plan)) {
        const run = open ??= { members: [], keys: new Set(), ids: new Set(), bodyBytes: 0, openedAt: Date.now(), teaches: false };
        joinRun(run, ch, plan, parsed, newMessageInsertOf(plan.new!, accountId, mailboxId));
        // A letter naming list addresses ends its run: the next plan reads them as known.
        if (run.teaches || run.members.length >= runs.maxMembers || run.bodyBytes >= runs.maxBodyBytes
          || Date.now() - run.openedAt >= runs.maxAgeMs) await flushRun();
        return;
      }
      await flushRun();
      await commitAlone(ch, plan);
    });
  }
  await flushRun();

  // Inbound read-state — the inbound half of read-state mirroring. `flagChanges` was produced by the
  // adapter and consumed by nothing, so a message read in another client stayed bold in ohmail for
  // ever. Each is its own short transaction — the entity write and its `change_log` row commit
  // together, and one unresolvable locator cannot roll back the whole batch. `applyExternalFlag` owns
  // the user-wins decision: it declines while OUR write is still pending, so the value the server is
  // about to be told is never overwritten by the value it is still reporting. A locator with no message
  // behind it (a create this batch truncated) is skipped — the next cycle sees the flag again. Behind
  // the SAME boundary as ingest, for the same reason: one throwing flag exited this loop too, so every
  // later flag in the slice went unapplied and the mailbox retried the same one for ever.
  for (const ch of batch.flagChanges) {
    await attempt(ch, async () => {
      await fencedGroup(deps, async (txRepo) => {
        // THE SAME QUESTION AS THE INGEST ABOVE, for the same reason, and asked in the same one
        // place. A flag write updates a row rather than creating one, so a removed mailbox's sweep
        // has usually taken the row out from under it already — but "usually" is the wrong word for
        // a write, and the two transactions may not be ordered differently just because one of them
        // is smaller. Unfenced only: with a lease fence this transaction opened on the answer.
        if (deps.fence === undefined) await assertMailboxStillHere(txRepo, mailboxId);
        const outcome = await txRepo.applyExternalFlag(mailboxId, ch.locator, ch.seen ?? false);
        if (!outcome?.changed) return;
        batch.flagApplied?.(ch.locator.folder);
        await txRepo.recordChange({
          accountId, entityType: "message", entityId: outcome.messageId, op: "update", meta: null,
        });
      });
    });
  }

  // ── A RESET VOIDS A SET-ASIDE ROW; A PASS THAT STOPPED AT ONE MESSAGE SETS IT ASIDE ─────────
  //
  // Closed first, so a reset whose first page breaches again counts one message, not two.
  for (const site of batch.setAsideStale ?? []) {
    await fencedLiveGroup(deps, (r) => r.resolveMessageFailure(mailboxId, site));
    deadLetters.forget(site.folder, site.uidValidity, site.uid);
    log?.info("sync_set_aside_epoch_closed", {
      mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
      reason: "the folder's UIDVALIDITY changed, so this set-aside row names no message any more",
    });
  }
  const overrun = batch.overrun;
  if (overrun !== undefined) {
    if (!isImapBoundExceeded(overrun.breach) || overrun.breach.bound !== "body_overrun") throw overrun.breach;
    // A batch total over several asked UIDs names no message: nothing is written off.
    if (overrun.uid !== undefined) {
      await writeOff(
        { folder: overrun.folder, ref: makeRef(overrun.uidValidity, overrun.uid) },
        { code: "mime_too_large", deterministic: true }, overrun.breach,
      );
    }
  }

  // UIDs the server withheld — recorded here, before any cursor moves. `batch.unanswered` is the set
  // the adapter asked for and did not receive; no `Change` was ever produced for them, so the
  // `attempt` boundary never saw them and their dead-letter path was unreachable — they were crossed in
  // SILENCE, the one thing the cursor rule forbids (a folder's cursor may advance over a UID only once
  // a durable row for it is committed, so that row is written here). `unclassified` is the honest code:
  // the closed set names failures we can attribute to the MESSAGE, and this is not one — the bytes were
  // never seen — and it is also the right RETRY behaviour (a doubling clock capped at a day, re-read
  // once per deploy), so a server that starts answering recovers on its own. Same failure semantics as
  // ingest: a row that cannot be written DEFERS the folder, or losing the write while advancing the watermark is mail loss.
  for (const site of batch.unanswered ?? []) {
    try {
      const attempts = await fencedLiveGroup(deps, (r) => r.recordMessageFailure(mailboxId, {
        accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        code: "unclassified", version,
        nextAttemptAt: nextAttemptAfter("unclassified", 1, new Date()),
      }));
      log?.warn("sync_uid_unanswered", {
        mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        attempts, kind: site.failure ?? "withheld",
        reason: "the server listed this UID and returned nothing for it, twice — once for the " +
          "batch fetch and once for the envelope-free retry. Recorded as owed so the cursor may " +
          "cross it and the targeted retry keeps re-reading it",
      });
    } catch (writeErr) {
      rethrowRefusal(writeErr);
      deferred.add(site.folder);
      if (firstDeferredError === null) firstDeferredError = writeErr;
      log?.error("sync_uid_unanswered_unrecordable", {
        mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        err: writeErr,
        reason: "the server withheld this UID AND the durable record of that could not be written " +
          "— the folder's cursor is held rather than advanced past mail nothing would ever " +
          "enumerate again",
      });
    }
  }

  // ── UIDS REFUSED ON SIZE, PRE-FETCH — THE SAME OBLIGATION, WITH THE HONEST CODE ─────────────
  //
  // `batch.oversize` is a message over the hard MIME ceiling whose header block did not arrive
  // either (with one, it was a header-only create above, stored as the `too_large` husk). Its row
  // is the one `normalizeMime`'s rejection would have written — `mime_too_large`, deterministic,
  // next look a new build's probe — and it MUST land before the cursor writes below: the cursor
  // advances over the UID, and only this row keeps it enumerable (the targeted retry) at all.
  for (const site of batch.oversize ?? []) {
    try {
      const attempts = await fencedLiveGroup(deps, (r) => r.recordMessageFailure(mailboxId, {
        accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        code: "mime_too_large", version,
        nextAttemptAt: nextAttemptAfter("mime_too_large", 1, new Date()),
      }));
      log?.warn("sync_uid_oversize_skipped", {
        mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        size: site.size, attempts,
        reason: "RFC822.SIZE exceeds the hard MIME ceiling, so the body was never fetched — " +
          "recorded as mime_too_large so the cursor may cross it; a build with a bigger ceiling " +
          "recovers it via the targeted retry",
      });
    } catch (writeErr) {
      rethrowRefusal(writeErr);
      deferred.add(site.folder);
      if (firstDeferredError === null) firstDeferredError = writeErr;
      log?.error("sync_uid_oversize_unrecordable", {
        mailboxId, accountId, folder: site.folder, uidValidity: site.uidValidity, uid: site.uid,
        err: writeErr,
        reason: "the oversize refusal could not be recorded — the folder's cursor is held rather " +
          "than advanced past mail nothing would ever enumerate again",
      });
    }
  }

  if (deps.inboxOnly) {
    // The partial view cannot retire mail, advance a flag cursor or spend a history stop.
    if (overrun !== undefined) throw overrun.breach;
    if (batch.scanFailure !== undefined) throw batch.scanFailure;
    if (firstDeferredError !== null) throw firstDeferredError;
    // The bounded read proves nothing about other folders. Use the normal
    // pre-walk filing rules and lease checks, restricted to these commits.
    const owesFiling = arrivals?.size
      ? await reconcileFolders(deps, at, true, specialFoldersForCycle, [...arrivals])
      : false;
    return { hasBacklog: batch.hasBacklog === true || deferred.size > 0, owesFiling };
  }
  const yieldedExchangeHistory = yieldedHistoryFolders.size > 0;
  const ingestIncomplete = deferred.size > 0 || yieldedExchangeHistory;
  if (scanInterrupted || unreadFolders.size > 0 || ingestIncomplete) {
    if (reapOwed) oweReap(adapter);
    // Folder enumeration can be incomplete while an exact Message-ID search still answers.
    // Keep the body until each unread destination has independently ruled out a moved copy.
    // Allow a proof across the whole built-in folder set, with a fixed cap on additional reads.
    if (!scanInterrupted && !ingestIncomplete && notSeen > 0) await lookForPlaceless();
    if (!scanInterrupted && !ingestIncomplete && notSeen === 0 && reapOwed && unreadFolders.size > 0 && unreadFolders.size <= WATCHED_FOLDERS.length
      && repo.listInstanceless && adapter.messageIdsGone && adapter.folderKeys) {
      const limit = 32;
      const rows = await repo.listInstanceless(accountId, mailboxId, limit, reapAfterId);
      reapAfterId = rows.length === limit ? rows.at(-1)?.id : undefined;
      let remaining = rows.filter((row): row is { id: string; messageIdHeader: string } => row.messageIdHeader !== null);
      const fresh = unreadFolders.size > 1 ? { fresh: true } : undefined;
      const snapshots = new Map<string, FolderKeys>();
      let missing: string | undefined;
      try {
        for (const folder of unreadFolders) {
          if (remaining.length === 0) break;
          const keys = await adapter.folderKeys(folder, fresh);
          if (keys.k === "absent") {
            // Two missing folders provide no common point of absence if both can be recreated.
            if (missing !== undefined) { remaining = []; break; }
            if (fresh) missing = folder;
            continue;
          }
          if (keys.k !== "keys") { remaining = []; break; }
          if (fresh) snapshots.set(folder, keys.keys);
          const answer = await adapter.messageIdsGone(folder, keys.keys.uidValidity, remaining.map((row) => row.messageIdHeader));
          if (!fresh && answer.k === "absent") continue;
          remaining = answer.k === "read" && sameEpoch(epochOf(answer.uidValidity), epochOf(keys.keys.uidValidity))
            ? remaining.filter((row) => answer.gone.has(row.messageIdHeader)) : [];
        }
        // Recheck the missing folder first. The other folders' stable UID ranges must cover
        // that instant as well as the searches, even if the missing folder was briefly recreated.
        if (remaining.length > 0 && missing !== undefined
          && (await adapter.folderKeys(missing, fresh)).k !== "absent") remaining = [];
        for (const [folder, before] of snapshots) {
          if (remaining.length === 0) break;
          const after = await adapter.folderKeys(folder, fresh);
          if (after.k !== "keys" || !sameEpoch(epochOf(after.keys.uidValidity), epochOf(before.uidValidity))
            || after.keys.uidNext !== before.uidNext) {
            remaining = [];
            break;
          }
        }
      } catch (err) {
        rethrowRefusal(err);
        remaining = [];
      }
      await reapAfterScan(remaining.map((row) => row.id));
    }
  } else if (provedNow) {
    oweReap(adapter);
  } else if (notSeen > 0) {
    await lookForPlaceless();
  } else {
    reapAfterId = undefined;
    await reapAfterScan();
    // The reap took its limit: the next pass opens every folder again and takes the rest.
    if (looking && reaperMarks.get(adapter)?.drained === false) look.again = true;
  }
  look.fresh = looking === undefined && (look.missing.size > 0 || look.again);
  // Missed first by the pass that looks: one more visit comes at once, and that one asks for none.
  look.kicked = looking !== undefined && !looking.kicked
    && (provedNow || [...look.missing].some((key) => !looking.missing.has(key)));
  if (look.missing.size > 0 || look.again) lookAgain.set(adapter, look);
  else lookAgain.delete(adapter);

  // AFTER the commit loop, deliberately. The adapter holds a truncated folder's cursor at its
  // previous value, so this writes the ADVANCED cursor only for folders that genuinely drained;
  // advancing mid-loop would put `highestModseq` past mail not committed yet, and a crash there
  // loses it. The per-message `commitChange` transactions are the checkpoint `buildCursor`
  // rebuilds the known-set from. A failed change or a history yield can also hold a folder's cursor.
  // Only the folders whose cursor MOVED are written, in one fenced
  // group, so an idle cycle writes no cursor row.
  const cursorWrites: Array<{ folder: string; cursor: PersistedFolderCursor }> = [];
  for (const [folder, fc] of Object.entries(batch.newCursor.folders)) {
    if (deferred.has(folder) || yieldedHistoryFolders.has(folder)) continue;
    // Past the cap, a folder read by the page must meet the rest again on the same page. NOT where the
    // next pass asks for them by UID ({@link LookAgain}): a position held for a missing letter would hold
    // back the new letters read under it.
    if (deletesCapped && batch.notSeen === undefined
      && (fc.scanNextUid !== undefined || persistedFolders.get(folder)?.scanNextUid !== undefined)) continue;
    const next = epochAware(fc, observedEpochs.get(folder));
    if (sameStoredCursor(persistedFolders.get(folder), next)) continue;
    cursorWrites.push({ folder, cursor: next });
  }
  if (cursorWrites.length > 0) {
    await fencedLiveGroup(deps, (r) => r.upsertMailboxFolders(mailboxId, cursorWrites));
    if (deps.census && cursorWrites.some(({ folder, cursor: next }) => {
      const before = persistedFolders.get(folder);
      return (before?.scanNextUid ?? 1) !== (next.scanNextUid ?? 1) || before?.scanResetAfter !== next.scanResetAfter
        || (before?.uidNext ?? 0) !== next.uidNext;
    })) deps.census.importProgress = true;
  }

  // A FOLDER THE SERVER STATED GONE LEAVES THE FOLDER LIST: its row is what every client draws.
  // AFTER the ingest, so a folder renamed elsewhere has had its letters moved out first; and only
  // on a pass that kept nothing back, or a letter still owed here would be forgotten and brought
  // back. A skipped pass costs nothing: the next one asks the server again.
  let retirementOwesMore = false;
  if (goneFolders.size > 0 && !ingestIncomplete && overrun === undefined && batch.scanFailure === undefined
    && typeof repo.retireGoneFolder === "function") {
    for (const folder of goneFolders) {
      const outcome = await fencedLiveGroup({ ...deps, folderAccountId: accountId }, (r) =>
        typeof r.retireGoneFolder === "function"
          ? r.retireGoneFolder(accountId, mailboxId, folder)
          : Promise.resolve(null),
      );
      if (outcome === "more") {
        retirementOwesMore = true;
        if (deps.census) deps.census.importProgress = true;
        break;
      }
      // `repair_owed`: the organizer's repair logs its own progress, and a reader's row waits quietly.
      if (outcome === null || outcome === "absent" || outcome === "repair_owed") continue;
      log?.info("sync_folder_retired", {
        mailboxId, accountId, folderLabel: folderLabel(folder), outcome,
        reason: outcome === "held"
          ? "the server stated this folder does not exist, and a command of the user's owns its row"
          : "the server stated this folder does not exist, so it leaves the folder list",
      });
      if (outcome === "retired") {
        oweReap(adapter);
        retirementOwesMore = goneFolders.size > 1;
        break;
      }
    }
  }

  // WHERE THE BUDGET STOPPED — written once, HERE, at pass end (mail 0115). Not per page and not
  // inside the commit loop: a stop written while the pass is still walking names a folder the
  // pass then goes past, and a crash would leave that wrong place behind. Written for a DEFERRED
  // folder too, because a stop acknowledges nothing — it is where the next pass should lead, and
  // every folder from it kept its stored cursor either way. A pass that reached the end reports
  // none and the stored one is CLEARED, so a finished first sync stops leading with a folder that
  // owes nothing.
  if (!sameStop(cursor.budgetStop, batch.budgetStop)) {
    await fencedLiveGroup(deps, (r) => r.setMailboxBudgetStop(mailboxId, batch.budgetStop ?? null));
  }

  // The pass stopped at an overrun: its work is committed and the connection is retired, so the
  // cycle ends with the breach and the caller re-dials. The caller reads the ledger
  // (`breachSetAside`) to tell a breach whose message was set aside, which is progress, from a failure.
  if (overrun !== undefined) throw overrun.breach;
  if (batch.scanFailure !== undefined) {
    if (deps.census) deps.census.scanFailure = batch.scanFailure;
    throw batch.scanFailure;
  }

  // Recovery works by UID after the cursor writes. Give it one claim on a turn that yielded for
  // live mail, so repeated history yields still make progress on due messages.
  // An empty durable ledger needs no fenced claim on an empty walk.
  const owedAgain = ingestIncomplete || looking !== undefined ? 0 : await releaseWronglyGone(deps, version);
  if (deferred.size === 0 && (!deps.visit || failures.length || batch.creates.length || batch.moves.length || owedAgain > 0)) {
    await retryFailedMessages(deps, deadLetters, version, signatures, specialFoldersForCycle,
      yieldedExchangeHistory ? 1 : MAX_MESSAGE_RETRIES_PER_CYCLE);
  }
  // Nothing else waits: more of them come back in this visit, never more letters in memory at a time.
  if (batch.hasBacklog !== true && batch.creates.length === 0 && batch.moves.length === 0) {
    const until = performance.now() + WRONGLY_GONE_MS;
    // A press of the person's, or a new letter in INBOX, ends it between two steps.
    const inbox = batch.newCursor.folders.INBOX?.uidNext;
    const waited = async (): Promise<boolean> => {
      if ((await repo.listPendingFolderStates(mailboxId, 1)).length > 0) return true;
      if ((await repo.listPendingFlagStates(mailboxId, 1)).length > 0) return true;
      const now = await adapter.folderKeys?.("INBOX", { fresh: true });
      return now?.k === "keys" && inbox !== undefined && now.keys.uidNext > inbox;
    };
    for (let owed = owedAgain; owed === WRONGLY_GONE_AT_A_TIME && performance.now() < until && !(await waited());) {
      owed = await releaseWronglyGone(deps, version);
      if (owed > 0) {
        await retryFailedMessages(deps, deadLetters, version, signatures, specialFoldersForCycle, MAX_MESSAGE_RETRIES_PER_CYCLE);
      }
    }
  }

  // THE SECOND DOOR OUT OF JUNK — refill `junk_filed` husks whose message this scan can see
  // alive in a watched folder (the user moved it back in another client, or the provider
  // un-junked it, and the adoption-time refill did not close it). Same placement rules as the
  // targeted retry above, same verify/rewrite as the API's rescue (`core/husk-restore.ts`);
  // the module header carries the whole argument. Never throws except a fence refusal, which
  // must stop the cycle unreclassified.
  if (!ingestIncomplete) {
    try {
      await junkRestorePass({
        repo, adapter, accountId, mailboxId, storageCap,
        ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
      });
    } catch (err) {
      // NAMED BEFORE IT IS RETHROWN. The pass's `write` is the fenced live group, so a removal
      // landing between `listJunkFiledHusks` and a rewrite refuses here — and reported as
      // `junk_restore_pass_failed` it would read as a pass that broke, on a mailbox that is
      // simply gone. Once per pass: the first refusal leaves the pass, so there is no second.
      if (refusalIsRemoval(err)) {
        log?.info("junk_restore_mailbox_removed", {
          mailboxId, accountId,
          reason: "the mailbox was removed while this pass was reading it, so the husk rewrite "
            + "was refused rather than committed into a mailbox that is gone",
        });
        throw err;
      }
      rethrowRefusal(err);
      log?.warn("junk_restore_pass_failed", { mailboxId, accountId, err });
    }
  }

  // THE JUNK CHECK: letters ohmail filed into Junk and another client deleted there leave the
  // copy (`junk-gone.ts`). Same placement and error handling as the restore above.
  if (!ingestIncomplete && deps.visit?.junkFolder !== null) {
    try {
      await junkGonePass({
        repo, adapter, accountId, mailboxId,
        ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
      });
    } catch (err) {
      if (refusalIsRemoval(err)) {
        log?.info("junk_gone_mailbox_removed", {
          mailboxId, accountId,
          reason: "the mailbox was removed while this pass was reading it, so nothing was tombstoned",
        });
        throw err;
      }
      rethrowRefusal(err);
      log?.warn("junk_gone_pass_failed", { mailboxId, accountId, err });
    }
  }

  // THE TRASH CHECK: letters a landed delete parked in Trash and another client removed there leave
  // ohmail's Trash (`trash-gone.ts`). Same placement and error handling as the Junk check.
  if (!ingestIncomplete && deps.visit?.trashFolder !== null) {
    try {
      await trashGonePass({
        repo, adapter, accountId, mailboxId,
        ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
      });
    } catch (err) {
      if (refusalIsRemoval(err)) {
        log?.info("trash_gone_mailbox_removed", {
          mailboxId, accountId,
          reason: "the mailbox was removed while this pass was reading it, so nothing was dropped",
        });
        throw err;
      }
      rethrowRefusal(err);
      log?.warn("trash_gone_pass_failed", { mailboxId, accountId, err });
    }
  }

  // THE STORAGE REFILL: letters whose text the trim emptied for space get it back from the mail
  // server once the account has room (`storage-refill.ts`). Same placement and error handling.
  if (!ingestIncomplete) {
    try {
      await storageRefillPass({
        repo, adapter, accountId, mailboxId, storageCap, planLimitBytes: deps.storagePlanLimit ?? null,
        ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
      });
    } catch (err) {
      if (refusalIsRemoval(err)) {
        log?.info("storage_refill_mailbox_removed", {
          mailboxId, accountId,
          reason: "the mailbox was removed while this pass was reading it, so no text was written back",
        });
        throw err;
      }
      rethrowRefusal(err);
      log?.warn("storage_refill_pass_failed", { mailboxId, accountId, err });
    }
  }

  // THE INVITATION PASS: letters stored before ingest kept invitations get their row, read again
  // from the mail server (`invitation-backfill.ts`). Same placement and error handling.
  if (!ingestIncomplete) {
    try {
      await invitationBackfillPass({
        repo, adapter, accountId, mailboxId,
        ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
      });
    } catch (err) {
      if (refusalIsRemoval(err)) {
        log?.info("invitation_backfill_mailbox_removed", {
          mailboxId, accountId,
          reason: "the mailbox was removed while this pass was reading it, so no invitation was written",
        });
        throw err;
      }
      rethrowRefusal(err);
      log?.warn("invitation_backfill_pass_failed", { mailboxId, accountId, err });
    }
  }

  /* THE BLANK REPAIR (IMAP-STREAMING-FETCH-TAKES-UNSOLICITED-FLAGS): the junk restore's place and
     rule, the visit's tail and only when nothing was deferred. A blank an older build stored in a
     letter's place gives the place back, and a letter its move filed away goes back to INBOX; the
     reconcile below sees no desire left for it. See `blank-repair.ts`. */
  const blankMode = deps.blankRepair ?? "apply";
  if (!ingestIncomplete && blankMode !== "off") {
    try {
      openPage(at, "blank_repair");
      await blankRepairPass({
        repo, adapter, accountId, mailboxId, role: readerMode ? "reader" : "organizer", mode: blankMode,
        write: (fn) => fencedLiveGroup(deps, fn), writeAuthority: writeAuthorityOf(deps), version,
        ...(log !== undefined ? { log } : {}),
      });
    } catch (err) {
      if (refusalIsRemoval(err)) {
        log?.info("blank_repair_mailbox_removed", {
          mailboxId, accountId,
          reason: "the mailbox was removed while this pass was reading it, so nothing more was written",
        });
        throw err;
      }
      rethrowRefusal(err);
      log?.warn("blank_repair_pass_failed", { mailboxId, accountId, err });
    }
  }

  /* THE ONE-TIME RELEASE OF OWN MAIL THE GATE HELD (`@trafficflow/db#releaseOwnMailAtGate`): the
     router no longer holds it, and what it filed there before goes back to INBOX. Desired-state
     only, organizer only, one bounded page per visit; the reconcile below makes the moves. A
     refusal stops the cycle; any other failure waits for the next visit — the selection is its
     own resume point. */
  if (!readerMode && !ownMailReleaseDone.has(mailboxId)) {
    try {
      const released = await fencedLiveGroup(deps,
        (r) => r.releaseOwnMailAtGate(accountId, mailboxId, OWN_MAIL_RELEASE_BATCH));
      if (released < OWN_MAIL_RELEASE_BATCH) ownMailReleaseDone.add(mailboxId);
      if (released > 0) log?.info("own_mail_released", { mailboxId, accountId, released });
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("own_mail_release_failed", { mailboxId, accountId, err });
    }
  }

  // Letters lying in Junk against the person's own rule (`junk-allowed.ts`): the own-mail release's place and rules.
  if (!readerMode && importHold === undefined) {
    try {
      await junkAllowedPass({
        repo, adapter, accountId, mailboxId, signatures, trustedAuthservIds,
        junkFolder: (await specialFoldersForCycle()).junkFolder,
        ...(ohboxPolicy !== undefined ? { ohboxPolicy } : {}), ...(log !== undefined ? { log } : {}),
        write: (fn) => fencedLiveGroup(deps, fn),
      });
    } catch (err) {
      rethrowRefusal(err);
      log?.warn("junk_allowed_failed", { mailboxId, accountId, err });
    }
  }

  // The reconciler's own refusal gets the pass's name for the junk restore's reason — its arms
  // otherwise report a removal as bookkeeping that "did not commit", which is a sentence about
  // our database when the fact is that the mailbox has gone. Rethrown: terminal for the cycle,
  // like every other refusal, and both production callers read it as a skip.
  let owesMore: boolean;
  try {
    if (deps.visit?.pending === false) owesMore = false;
    else ({ owesMore } = await reconcileMailbox(deps, at, specialFoldersForCycle));
  } catch (err) {
    if (refusalIsRemoval(err)) {
      log?.info("reconcile_mailbox_removed", {
        mailboxId, accountId,
        reason: "the mailbox was removed while the reconcile pass was reading it, so its moves, "
          + "folder_state, flag_state and audit writes were refused rather than committed into a "
          + "mailbox that is gone; the mail is wherever the server put it",
      });
    }
    throw err;
  }
  if (!heldBefore && deadLetters.writeOffsHeldSince !== null) {
    log?.error("sync_write_offs_held", {
      mailboxId, accountId, skipped: deadLetters.skipped,
      reason: "five messages in a row were written off with none stored between them, so nothing " +
        "more is written off until a message is stored or a new build arrives: the folder's cursor " +
        "is held, and every message stays on the server",
    });
  }
  if (firstDeferredError !== null) throw firstDeferredError;
  return {
    hasBacklog: (batch.hasBacklog === true) || yieldedExchangeHistory || deletesCapped || retirementOwesMore || look.kicked,
    ...(batch.incompleteFolders?.length || batch.historyRetryAt !== undefined ? { importIncomplete: true as const } : {}),
    owesFiling: owesMore || folderOpsOweMore || junkRescueOwesMore || sweepOwesMore || repairOwesMore,
  };
}

/**
 * The targeted retry — re-read written-off UIDs BY UID, never by rescanning a folder. Such a UID is
 * behind the Sent watermark and inside every folder's known-set, so nothing in the ordinary batch
 * offers it again and this asks by name. Inside the cycle, not on a cron (a cron needs its own IMAP
 * connection, colliding with the one-organizer lease). After the cursor writes, since a retry must
 * never hold a watermark, and skipped after an unresolved ingest error. Every failure ABOUT THE MESSAGE is
 * recorded and swallowed — this is mail already declared consumed — and exactly two refusals leave
 * it unreclassified, neither about the message: a lost lease, and a mailbox removed under the
 * re-read, both meaning every later write in the cycle would be illegitimate.
 */
/**
 * `PlanDeps.correspondenceSince` for one page: absent for a reader (it teaches nothing — the
 * organizer decides who is known), for a page holding none of the account's own Sent copies, and
 * for a repo that cannot say, which is the direction that grants no consent.
 */
/**
 * Mailboxes whose own-mail release came back short in THIS process. A one-time repair reading the
 * account's own mail is asked once per mailbox per process start (again after a full page), never
 * on every visit.
 */
const ownMailReleaseDone = new Set<string>();

/** `PlanDeps.junkLiftSince` for a page: absent for a reader, an open import decision and a page without Junk. */
async function junkLiftFor(
  deps: SyncDeps, readerMode: boolean, creates: readonly { junk?: boolean }[],
): Promise<Pick<PlanDeps, "junkLiftSince">> {
  if (readerMode || deps.importHold !== undefined || !creates.some((c) => c.junk === true)) return {};
  const since = await junkLiftSince(deps.repo, deps.mailboxId, new Date());
  return since === undefined ? {} : { junkLiftSince: since };
}

/**
 * LETTERS AN OLDER VERSION MARKED DELETED THOUGH THEY LIE ON THE SERVER. One moved into Sent (or Junk)
 * while a pass ran was marked, and its copy there was then only noted as a second place. Such a row
 * tells itself apart: the reaper marks no letter that has a place, so a place on a marked letter was
 * found afterwards. Each place is given back with a re-read owed, a few at a time, and the ordinary
 * re-read does the rest: the letter comes back with its text if the server still holds it there, and
 * stays deleted if not. A letter the person deleted is never among them. Asked on a new connection,
 * until a page comes back short. Answers how many re-reads are owed now.
 */
const WRONGLY_GONE_AT_A_TIME = MAX_MESSAGE_RETRIES_PER_CYCLE;
/** How long a visit with nothing else to do goes on with them. */
const WRONGLY_GONE_MS = 5_000;
const wronglyGoneDone = new WeakSet<object>();
async function releaseWronglyGone(deps: SyncDeps, version: string): Promise<number> {
  const { repo, adapter, accountId, mailboxId, log } = deps;
  if (wronglyGoneDone.has(adapter) || typeof repo.listWronglyGone !== "function" || !adapter.fetchByUid) return 0;
  try {
    const places = await repo.listWronglyGone(accountId, mailboxId, WRONGLY_GONE_AT_A_TIME);
    for (const place of places) {
      await fencedLiveGroup(deps, async (r) => {
        const { uidValidity, uid } = parseRef(place.ref);
        await r.forgetInstanceAt(mailboxId, place);
        await r.recordMessageFailure(mailboxId, {
          accountId, folder: place.folder, uidValidity, uid, code: "unclassified", version, nextAttemptAt: new Date(),
        });
      });
    }
    if (places.length < WRONGLY_GONE_AT_A_TIME) wronglyGoneDone.add(adapter);
    if (places.length > 0) log?.info("sync_wrongly_gone_released", { mailboxId, accountId, released: places.length });
    return places.length;
  } catch (err) {
    rethrowRefusal(err);
    log?.warn("sync_wrongly_gone_failed", { mailboxId, accountId, err });
    return 0;
  }
}

/**
 * WHEN A LETTER MAY BE CALLED GONE: only by a pass that BEGAN after the letter was first missed and
 * that saw every folder to the end (`ChangeBatch.notSeen`). A letter moved while a pass runs is missed
 * where it was and was not yet where it went; one moved into a folder the LIST calls unchanged is not
 * looked for there; one moved once more under the pass that looks leaves a UID with no letter behind.
 * Until then nothing about it is written down: its place stays in the store, so the next pass, a
 * reconnect and a restart all meet the same disappearance again, and a move is still read as one
 * move. NO POSITION WAITS FOR IT EITHER: every folder's cursor goes on as read, or new letters under
 * it would never arrive. This only says what the NEXT pass on the connection must look for: the
 * places missed, by folder and UID, and whether a letter without any place, or a folder's end, waits. `fresh`: nobody
 * has looked yet. `kicked`: this pass was the looking one, missed more, and asked for one visit more.
 */
interface LookAgain { missing: Set<string>; folders: Map<string, number[]>; again: boolean; fresh: boolean; kicked: boolean }
const lookAgain = new WeakMap<object, LookAgain>();
/** Adapter → when a pass was last asked to look for letters without a place. */
const placelessLookAt = new WeakMap<object, number>();
const PLACELESS_LOOK_MS = 15 * 60 * 1000;

/** Adapter → its last reap: under its limit, when, and the memo's removal count then. Per
    connection, so a new one reaps first. */
const reaperMarks = new WeakMap<object, { drained: boolean; at: number; removals: number | undefined; afterId?: string }>();
/** The reaper's belt: a removal no cue reported (another process's, say) waits at most this long. */
export const REAP_BELT_MS = 60 * 60 * 1000;

/** A light turn has no change batch. It needs the local removal count as well as the deadline. */
export function reapDue(adapter: MailboxAdapter, removals: number | undefined, now: number, unchanged = false) {
  const mark = reaperMarks.get(adapter);
  return mark === undefined || !mark.drained || lookAgain.has(adapter)
    || (removals === undefined ? !unchanged : removals !== mark.removals)
    || now - mark.at >= REAP_BELT_MS;
}

/** A reap is owed on this connection's next pass. */
function oweReap(adapter: object): void {
  const mark = reaperMarks.get(adapter);
  if (mark !== undefined) mark.drained = false;
}

/**
 * `PlanDeps.ownAddresses` for one page — read once, and only when the page holds mail the gate
 * decides (not the account's own Sent copies, not a passive folder, never for a reader).
 */
async function ownAddressesFor(
  deps: SyncDeps, readerMode: boolean, creates: readonly { ownAuthored?: boolean; passive?: boolean }[],
): Promise<ReadonlySet<string> | undefined> {
  if (readerMode || !creates.some((c) => c.ownAuthored !== true && c.passive !== true)) return undefined;
  return deps.repo.ownAddresses(deps.accountId);
}

async function consentPointFor(
  deps: SyncDeps, readerMode: boolean, creates: readonly { ownAuthored?: boolean }[],
): Promise<Date | undefined> {
  if (readerMode || !creates.some((c) => c.ownAuthored === true)) return undefined;
  if (typeof deps.repo.correspondenceSince !== "function") return undefined;
  return (await deps.repo.correspondenceSince(deps.accountId, deps.mailboxId)) ?? undefined;
}

function imapIdentityProof(adapter: MailboxAdapter): Pick<PlanDeps, "readIdentitySource" | "proveServerMessageIdentity"> {
  if (!(adapter instanceof ImapAdapter)) return {};
  const withLiveIdentity = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      // A SELECT lock can report its failed lookup through imapflow's mailboxMissing marker.
      const missing = (error as { mailboxMissing?: unknown } | null)?.mailboxMissing === true;
      if (error instanceof MessageGoneError || error instanceof EpochUnknownError || statesMailboxNonexistent(error)
        || (missing && !isProviderRefusal(error))) return null;
      throw error;
    }
  };
  return {
    readIdentitySource: (locator) => withLiveIdentity(() => adapter.readIdentitySource(locator)),
    proveServerMessageIdentity: (previous, current) =>
      withLiveIdentity(() => adapter.proveServerMessageIdentity(previous, current)),
  };
}

async function retryFailedMessages(
  deps: SyncDeps, deadLetters: DeadLetterLedger, version: string, signatures: CycleSignatures | null,
  specialFoldersForCycle: () => Promise<SpecialFolderMap>, limit: number,
): Promise<void> {
  const { repo, adapter, accountId, mailboxId, classifier, credits, trustedAuthservIds, ohboxPolicy, ohboxBar, screeningCutoff, importHold, storageCap, log } = deps;
  // The retry runs THE SAME two-phase ingest as the ordinary path, so it derives the mode the
  // same way — see {@link SyncDeps.role}. A reader's owed message is re-ingested as a reader.
  const readerMode = deps.role === "reader";
  // A backend that cannot re-read one message degrades to the pre-0041 behaviour rather than
  // erroring: the rows stay owed and a later deploy (or a real adapter) picks them up.
  if (!adapter.fetchByUid) return;

  const now = new Date();
  let claimed: Awaited<ReturnType<WorkerRepo["claimMessageFailures"]>>;
  try {
    claimed = await fencedLiveGroup(deps, (r) => r.claimMessageFailures(mailboxId, {
      version, now, limit,
      // The NEXT clock instant is written by the claim, so a process that dies mid-fetch does not
      // leave the row due on every subsequent cycle. `null` for the deterministic codes: their next
      // look is a new build, not a later hour — and the claim itself enforces that per code via
      // `holdScheduleForCodes`. This sentence used to be a promise the call did not keep: the
      // hourly instant below was stamped onto EVERY claimed row regardless of code, so a
      // `mime_too_large` message was size-probed once an hour for ever (a production row reached
      // 297 attempts before the 2026-08-26 review caught it).
      nextAttemptAt: nextAttemptAfter("unclassified", 1, now),
      holdScheduleForCodes: DETERMINISTIC_MESSAGE_FAILURE_CODES,
    }));
  } catch (err) {
    rethrowRefusal(err);
    log?.warn("message_retry_claim_failed", { mailboxId, accountId, err });
    return;
  }
  if (claimed.length === 0) return;
  const specialFolders = await specialFoldersForCycle();
  const identityReader = imapIdentityProof(adapter);
  // Fold the claim's POST-INCREMENT attempt counts back into the ledger. Without this the
  // in-memory view lags the table by exactly one claim, so `escalated` — which is what `/health`
  // publishes — would report a message as fine on the very cycle that exhausted its third attempt.
  // `hydrate` takes the max, so this can only ever move the count forward.
  deadLetters.hydrate(claimed);

  const byFolder = new Map<string, typeof claimed>();
  for (const row of claimed) {
    const arr = byFolder.get(row.folder) ?? [];
    arr.push(row);
    byFolder.set(row.folder, arr);
  }

  for (const [folder, rows] of byFolder) {
    type Found = Awaited<ReturnType<NonNullable<MailboxAdapter["fetchByUid"]>>>;
    // `oversizeHeads`: a message over the ceiling comes back as its header block and is ingested
    // as the `too_large` husk below, so every row an older build wrote off heals on this build.
    const reread = (uids: number[]): Promise<Found> =>
      adapter.fetchByUid!(folder, uids, { maxBytes: MAX_RAW_MESSAGE_BYTES, oversizeHeads: true });
    const answers = new Map<number, Found>();
    try {
      const found = await reread(rows.map((r) => r.uid));
      for (const row of rows) answers.set(row.uid, found);
    } catch (err) {
      // The folder is unselectable, or the connection died. The rows keep their claim's schedule.
      if (organizerFoldersUnavailable(err)) continue;
      log?.warn("message_retry_fetch_failed", { mailboxId, accountId, folder, err });
      // One letter the server refuses fails the whole command: ask each row alone, so the others
      // are still read. A row that fails alone keeps its claim's schedule.
      if (rows.length < 2) continue;
      for (const row of rows) {
        try { answers.set(row.uid, await reread([row.uid])); }
        catch (alone) {
          if (organizerFoldersUnavailable(alone)) break;
          log?.warn("message_retry_fetch_failed", { mailboxId, accountId, folder, err: alone });
        }
      }
    }

    const close = async (row: { uidValidity: string; uid: number }, why: string): Promise<void> => {
      await fencedLiveGroup(deps, (r) => r.resolveMessageFailure(mailboxId, { folder, uidValidity: row.uidValidity, uid: row.uid }));
      deadLetters.forget(folder, row.uidValidity, row.uid);
      log?.info("message_retry_closed", {
        mailboxId, accountId, folder, uidValidity: row.uidValidity, uid: row.uid, reason: why,
      });
    };

    for (const row of rows) {
      const found = answers.get(row.uid);
      if (found === undefined) continue;
      // ── THE EPOCH GUARD. A UID NUMBER MEANS NOTHING OUTSIDE THE EPOCH THAT ISSUED IT ──────
      //
      // Three answers, not two. A CONTRADICTION voids the record: re-ingesting `uid` would take
      // whatever the server RENUMBERED onto that number and then resolve the record as though the
      // original had arrived. Closing loses nothing — a reset re-enumerates the folder and offers
      // the message again as an unknown UID. An epoch NOBODY NAMED proves neither, so the record
      // is held and re-read. Read as strings, `"0"` skipped the guard and re-ingested under an
      // unnamed epoch, and `"undefined"` contradicted every epoch and closed a record whose
      // message is still on the server.
      const verdict = epochVerdict(epochOf(row.uidValidity), epochOf(found.uidValidity));
      if (verdict === "unknown") {
        log?.warn("message_retry_epoch_unknown", {
          mailboxId, folder, uid: row.uid,
          reason: "the server named no UIDVALIDITY for this folder, so the record is held and re-read",
        });
        continue;
      }
      if (verdict === "stale") {
        try { await close(row, "uidvalidity_changed"); }
        catch (err) { rethrowRefusal(err); log?.warn("message_retry_close_failed", { mailboxId, folder, uid: row.uid, err }); }
        continue;
      }

      if (found.absent.includes(row.uid)) {
        // Expunged, or moved by the user out of this folder. There is no message here to lose, and
        // a move surfaces through the ordinary enumeration of wherever it went.
        try { await close(row, "gone_from_server"); }
        catch (err) { rethrowRefusal(err); log?.warn("message_retry_close_failed", { mailboxId, folder, uid: row.uid, err }); }
        continue;
      }

      if (found.oversize.includes(row.uid)) {
        // Refused from `RFC822.SIZE` and its header block did not come back whole either, so the
        // record keeps its place and waits for the next build's probe.
        log?.warn("message_retry_still_oversize", {
          mailboxId, accountId, folder, uid: row.uid, attempts: row.attempts,
          escalated: deadLetters.escalated,
        });
        continue;
      }

      const change = found.creates.find((c) => parseRef(c.locator.ref).uid === row.uid);
      if (!change) {
        log?.warn("message_retry_no_answer", { mailboxId, accountId, folder, uid: row.uid });
        continue;
      }

      // THE SAME TWO-PHASE INGEST the ordinary path runs, byte for byte, which is what makes a
      // retry idempotent rather than a second ingest with its own dedup story: `planChange`'s
      // dual-key lookup answers `duplicate` for a message a previous attempt already committed, and
      // `own_copy` for a Sent twin of mail we hold.
      try {
        const correspondenceSince = await consentPointFor(deps, readerMode, [change]);
        const plan = await planChange(change, { repo, accountId, mailboxId, classifier, credits, readModelConsent: deps.readModelConsent, consentRefunds: deps.consentRefunds, routing: repo, trustedAuthservIds, signatures, ohboxPolicy, ohboxBar, screeningCutoff, correspondenceSince, importHold, readerMode, log, specialFolders, ...await junkLiftFor(deps, readerMode, [{ junk: change.junk === true || change.locator.folder === specialFolders.junkFolder }]), ...identityReader });
        // THROUGH THE INGEST'S OWN COMMIT DOOR, and never a second fence. `planChange` above ran
        // outside every transaction exactly as the ordinary path's does, so a removal lands in the
        // same gap and this commit needs the same question asked inside the same transaction —
        // {@link commitFenced} puts it on whichever statement this plan's shape already sends.
        const committed = await fencedIngest(deps, (txRepo) =>
          commitFenced(
            plan, txRepo,
            {
              repo: txRepo, routing: txRepo, accountId, mailboxId, storageCap, preserveStoredBodies: deps.preserveStoredBodies,
              ...(deps.observedSince !== undefined ? { observedSince: deps.observedSince } : {}),
              ...(log !== undefined ? { log } : {}),
            },
            deps.fence !== undefined,
          ), plan,
        );
        if ((committed.outcome === "new" && (plan.new?.threadAdmission !== undefined || plan.new?.ruleAdmission !== undefined))
          || (committed.action.type === "adopt_external" && plan.existing?.state.desiredFolder === "INBOX")) {
          await recheckThreadConsent(deps, committed.messageId, plan.new?.ruleAdmission);
        }
        await runOwedDemotions(repo, accountId, mailboxId, committed.owedDemotions ?? [], log);
        // The retry is the SAME two-phase ingest, so a held sender it commits owes the same
        // visit — the path beside the one above, fixed together ({@link SyncDeps.onScreenerHold}).
        if (planHeldAtGate(plan)) deps.onScreenerHold?.(accountId, plan.new?.senderCheck != null);
      } catch (err) {
        // BOTH REFUSALS STOP THE CYCLE where the two arms below return, and the removal is NAMED
        // before it leaves — which is why it is read here rather than left to `rethrowRefusal`,
        // whose job is the arms that have nothing to say about the class.
        if (refusalIsRemoval(err)) {
          /* THE MAILBOX WENT WHILE THIS MESSAGE WAS BEING RE-READ — terminal for the cycle, as it
             is where the ingest raises it, and NOT the outage arm below. Two passes still to come
             in this cycle write to the mailbox and neither asks this question (the junk restore's
             rewrites, `reconcileMailbox`'s moves and flag writes), so swallowing the refusal would
             shut one door and leave two open on a mailbox that is gone. Nothing is recorded
             against the message either: it is fine, and a `message_failures` row rewritten now is
             somebody's mail left behind one table along. Both callers already read this class as a
             benign skip rather than a failing mailbox. */
          log?.info("message_retry_mailbox_removed", {
            mailboxId, accountId, folder, uidValidity: row.uidValidity, uid: row.uid,
            reason: "this mailbox was removed while a written-off message was being re-read, so " +
              "the commit was refused rather than written into a mailbox that is gone — the " +
              "record stays owed and the cycle stops here",
          });
          throw err;
        }
        // And the other refusal, which has no sentence of its own to add here: lost leadership is
        // not evidence about the message and not an outage to wait out — the whole cycle stops.
        rethrowRefusal(err);
        if (err instanceof ClassifierFaultError || err instanceof LeaseUnavailableError) {
          // Not evidence about the message. Leave the row exactly as the claim left it and stop —
          // continuing would spend the rest of this cycle's retries against the same outage.
          log?.warn("message_retry_deferred", { mailboxId, accountId, folder, uid: row.uid, err });
          return;
        }
        const fault = classifyIngestFault(err);
        if (fault.domain === "infrastructure") {
          log?.warn("message_retry_infrastructure", { mailboxId, accountId, folder, uid: row.uid, err });
          return;
        }
        // Still failing, and possibly for a NEW reason (a bigger ceiling turned `mime_too_large`
        // into `mime_unparseable`), so the code is re-recorded. `recordMessageFailure` does not
        // touch `attempts` — the claim already counted this one.
        try {
          await fencedLiveGroup(deps, (r) => r.recordMessageFailure(mailboxId, {
            accountId, folder, uidValidity: row.uidValidity, uid: row.uid,
            code: fault.code, version,
            nextAttemptAt: nextAttemptAfter(fault.code, row.attempts, new Date()),
          }));
        } catch (writeErr) {
          rethrowRefusal(writeErr);
          log?.warn("message_retry_rerecord_failed", { mailboxId, folder, uid: row.uid, err: writeErr });
        }
        log?.error("message_retry_failed", {
          mailboxId, accountId, folder, uidValidity: row.uidValidity, uid: row.uid,
          code: fault.code, attempts: row.attempts, escalated: deadLetters.escalated, err,
          reason: row.attempts >= 3
            ? "this message has now failed on three separate attempts — it is reported on /health " +
              "as an escalated failure and is still probed once per deployed build"
            : "this message failed again; it stays recorded and will be re-read by UID",
        });
        continue;
      }

      try { await close(row, "ingested"); }
      catch (err) {
        rethrowRefusal(err);
        // The message IS committed. A failed resolve leaves the row owed, the next cycle re-reads
        // the same UID, and `planChange` answers `duplicate` — so the replay converges rather than
        // writing a second message.
        log?.warn("message_retry_close_failed", { mailboxId, folder, uid: row.uid, err });
      }
    }
  }
}

/**
 * The epoch the SERVER reported for each folder in this batch.
 *
 * Read off the locators the adapter minted — `makeRef(currentUidValidity, uid)` for every create,
 * move and flag change — so it is the server's live answer and not a remembered one. Deletes are
 * excluded deliberately: their refs carry the PRIOR epoch by design.
 */
function epochsObserved(batch: { creates: Change[]; moves: Change[]; flagChanges: Change[] }): Map<string, string> {
  const out = new Map<string, string>();
  for (const ch of [...batch.creates, ...batch.moves, ...batch.flagChanges]) {
    const { folder, uidValidity } = siteOf(ch);
    // Only a NAMED epoch is an observation. `!== "0"` let a silent server's `String(undefined)`
    // through and it was persisted as the folder's epoch, which then matched nothing for ever.
    if (epochOf(uidValidity).known) out.set(folder, uidValidity);
  }
  return out;
}

/**
 * Record the observed epoch even while the watermarks are held. A truncated batch holds its folder's
 * cursor at the PREVIOUS value — right for `uidNext`/`highestModseq`, wrong for `uidValidity`, which is
 * an identity, not a watermark. With the old epoch persisted, the next pass hands the adapter a stale
 * cursor, the adapter treats every old-epoch UID as meaningless, and returns the same newest slice —
 * for ever. So the epoch advances and the watermarks do not (`uidNext: 0`/`highestModseq: "0"` loses
 * nothing under the new epoch, and is the cursor the adapter itself computes for an unseen folder). A
 * `"0" → V` PROMOTION is NOT a reset: on it the watermarks were computed under `V` this pass, so
 * zeroing them discards work that was never wrong (and pinned a permanently-truncating folder at `"0"`, killing flags and inbound read-state per folder). Only a genuine `V → V′` reset zeroes; the kept values are the ADAPTER's, and no shape can raise a Sent watermark past mail nobody fetched.
 */
function epochAware(fc: PersistedFolderCursor, observed: string | undefined): PersistedFolderCursor {
  if (observed === undefined || sameEpoch(epochOf(observed), epochOf(fc.uidValidity))) return fc;
  // A PROMOTION, not a reset — see above. Record the epoch, keep the watermarks. An UNNAMED
  // stored epoch is promoted, never reset: there was no epoch to contradict.
  if (!epochOf(fc.uidValidity).known) return { ...fc, uidValidity: observed };
  return { uidValidity: observed, uidNext: 0, highestModseq: "0" };
}

/**
 * Execute OUR intended moves (desired != observed, lastSetBy === 'us') and OUR intended `\Seen`
 * writes. External divergences are left untouched (user always wins). Idempotent + crash-safe:
 * if the message already left its expected source (a prior run moved it before crashing), we
 * defer to the next changesSince, which adopts the completed move.
 */
export async function reconcileMailbox(
  deps: SyncDeps, at: CyclePageCursor = freshCyclePages(),
  specialFoldersForCycle: () => Promise<SpecialFolderMap> = () => specialFoldersOfCycle(deps),
): Promise<{ owesMore: boolean }> {
  /* A reader reconciles flags and nothing else. See {@link SyncDeps.role}. The two halves of this
   * function are the two halves of the reader's entitlement: `reconcileFolders` carries OUR intended
   * MOVES to the server, and a reader has none — `planChange`'s reader arm writes every row
   * `last_set_by: 'external'`, so the pending-moves query returns nothing even if this ran. It is
   * skipped anyway rather than left to return empty, because a demoted organizer's rows SURVIVE
   * demotion (the mirror is kept), so `desired ≠ observed` with `last_set_by: 'us'` IS reachable on a
   * reader — moves it decided while still the organizer — and running the pass would execute them on
   * somebody else's mailbox after the handover, the seize-back the lease forbids. Those rows are not
   * lost: the ORGANIZER's own cycle adopts. `reconcileFlags` DOES run — `\Seen` is the one verb that
   * keeps a reader's mirror honest in both directions. */
  const owesMore = deps.role === "reader" ? false : await reconcileFolders(deps, at, false, specialFoldersForCycle);
  /* The flag queue reports its own backlog, and a READER's counts: this pass runs for a reader by
   * design (`\Seen` is the one verb that keeps its mirror honest), so a reader that has just been
   * handed ten thousand read marks owes outbound intent exactly as an organizer does. The `false`
   * above is about MOVES, which a reader may not make. */
  const owesFlags = await reconcileFlags(deps, at);
  return { owesMore: owesMore || owesFlags };
}

/**
 * Pending moves ONE CYCLE MAY FILE, and the reason this queue finally has a bound.
 * `listPendingFolderStates` had no limit for its whole life. Measured on a production mailbox: one
 * screening session left 1 137 rows pending, and draining them took 583 seconds inside the worker's
 * SERIAL cycle, during which twelve other mailboxes received no mail. The per-message IMAP cost is
 * what made it expensive and batching fixes it; the bound is what stops it being a monopoly again the
 * day somebody triages ten thousand messages. A budget rotates the queue without touching the
 * one-organizer-per-mailbox invariant: the cycle files what it can, reports it still owes work, and the
 * caller re-kicks. 500 is the batched path's ten chunks — a few seconds of IMAP, short enough that no other mailbox waits, large enough that an ordinary day's filing finishes in one pass.
 */
export const RECONCILE_MOVES_PER_CYCLE = 500;

/**
 * Pending `\Seen` writes ONE CYCLE MAY PUSH. `listPendingFlagStates` had no limit at all, and each
 * row is one IMAP STORE — the same per-message round trip that made the folder queue a 583-second
 * monopoly on a serial cycle — so the queue that fills fastest (a select-all-and-mark-read in
 * another client, a retro pass) handed the worker unbounded work. 500, the filing budget's number
 * for its reason (the delete-evidence cap took the same): a few seconds of IMAP, short enough that
 * no other mailbox waits, large enough that an ordinary day finishes in one pass. Nothing is
 * dropped — the rows stay `pending`, the pass reports it still owes work, and the caller re-kicks
 * rather than waiting out `pollIntervalMs`.
 */
export const RECONCILE_FLAGS_PER_CYCLE = 500;

/**
 * How many DISAPPEARANCES one cycle may record. Each is its own fenced write, and a bulk expunge in
 * the live epoch produces one per previously known UID — thousands of sequential writes ahead of the
 * ingest loop, so a mailbox stops receiving new mail until the backlog drains. Nothing is lost by
 * capping: an instance this cycle did not forget is still in the next cursor's known-set and is
 * reported again, and the cap raises `hasBacklog` so the caller re-kicks instead of waiting out the
 * poll. 500, the filing budget's number for the filing budget's reason: a few seconds of database
 * work, short enough that no other mailbox waits on it.
 */
export const DELETE_EVIDENCE_PER_CYCLE = 500;

/**
 * A folder name for a LOG LINE: ours as written, anyone else's as `"other"`.
 *
 * A folder a person made carries their own words, and the structured logger's field census exists
 * to keep those out of a log. The six ohmail organizes are names this codebase chose, so they are
 * the whole admissible set; a provider's special folder and a customer folder are both `"other"`,
 * which is what a layer trace needs to distinguish a filing that happened from one that did not.
 */
const folderLabel = (folder: string): string => (isOrganizedFolder(folder) ? folder : "other");

/**
 * Do two canonical folder names address ONE folder on the server? The adapter's own resolver when it
 * has one (both News spellings land on the folder the mailbox has), else the News alias table.
 */
function oneServerFolder(adapter: MailboxAdapter, a: string, b: string): boolean {
  if (a === b) return true;
  if (typeof adapter.toServerPath === "function") {
    try { return adapter.toServerPath(a) === adapter.toServerPath(b); } catch { /* not connected: the table answers */ }
  }
  return canonicalDestination(a) === canonicalDestination(b);
}

/**
 * A filing whose source and destination are one folder on the server is already where it was asked to
 * be: a status repair and one audit row, never an IMAP command. A move there finds the letter itself at
 * the destination and expunges the only copy. `physical` is where the letter is; under the junk mapping
 * it is not the desire, so the completion is the satisfied shape the junk filing writes.
 */
async function settleSameFolder(deps: SyncDeps, p: PendingFolderState, physical: string): Promise<void> {
  await fencedLiveGroup(deps, async (r) => {
    const matched = await r.completeFolderState(p.messageId, {
      expectDesiredFolder: p.desiredFolder, observedFolder: physical, lastSetBy: "us",
      ...(physical === p.desiredFolder ? {} : { satisfiedBy: physical }),
    });
    if (!matched) return;
    await r.recordAudit(deps.accountId, "reconcile.move.same_folder", {
      messageId: p.messageId, from: p.nativeLocator, observed: p.observedFolder, to: physical,
    }, null);
  });
}

/**
 * Execute our intended moves, grouped by (source folder → destination) and filed in batches. Returns
 * whether the budget was reached with rows still pending, which the caller turns into a re-kick (see
 * {@link RECONCILE_MOVES_PER_CYCLE} and {@link MailboxAdapter.moveMany}). THE FALLBACK IS THE DESIGN,
 * not a safety net: `moveMany` answers `declined` — before writing anything — for every group it
 * cannot prove equivalent, and that group goes through the untouched per-message path. Its third
 * answer, `moved_unmapped`, is the one shape the fallback must NOT take: the mail moved and the
 * server did not say where, so nothing is recorded and nothing is re-issued. Never a half-filed
 * group either way. A throw takes the per-message path, where a message earns its own verdict.
 */
async function reconcileFolders(
  deps: SyncDeps, at: CyclePageCursor, beforeWalk = false,
  specialFoldersForCycle: () => Promise<SpecialFolderMap> = () => specialFoldersOfCycle(deps),
  only?: readonly string[],
): Promise<boolean> {
  const { repo, accountId, mailboxId } = deps;
  // One row over the budget, so "there is more" is a fact about the queue rather than a guess
  // from a full page.
  const page = await repo.listPendingFolderStates(mailboxId, RECONCILE_MOVES_PER_CYCLE + 1, only);
  // The repository can use the filter to reach new rows behind a backlog.
  // A port that ignores the optional argument still cannot move older mail.
  const pending = only ? page.filter((row) => only.includes(row.messageId)) : page;
  const owesMore = pending.length > RECONCILE_MOVES_PER_CYCLE;
  const work = owesMore ? pending.slice(0, RECONCILE_MOVES_PER_CYCLE) : pending;
  // Nothing to file before the walk: return before the folder names and the adapter are asked, so
  // an idle local drain reads them as often as the hosted order does.
  if (beforeWalk && work.length === 0) return false;

  // Mail 0065 — where a spam verdict physically files. Read once per pass; a repo without the
  // discovery answers "neither exists", which keeps the pre-0065 behaviour byte-for-byte.
  // The adapter's resolved \Sent path is overlaid where it has one: the delete completion's
  // survivor branch must never re-open a move onto a Sent instance (the watermark folder's
  // deletes are never reported, so a recorded Sent row is the one kind the enumeration cannot
  // keep honest — see `completeFiling`). A capabilities() that is absent or throws reads as
  // "unknown", which merely disables that exclusion.
  const special = await specialFoldersForCycle();
  // The letters this pass may look for in Trash ({@link trashCopiesFound}).
  const refind = refindBudget();
  // ── ONLY USER-COMMANDED VERDICTS MAY FILE INTO THE PROVIDER'S JUNK ─────────────────────────
  //
  // `desired_folder = 'ohmail/Quarantine'` has three authors: a press, a rule (promoted by a
  // press, or written by the user — both standing verdicts), and an AI AUTO-APPLY, which is a
  // graduated pattern acting per message with no hand on it. The amended product rule
  // (imap-types.ts) licenses user-commanded writes only, so the auto-applied placements are
  // excluded from the mapping — they keep the pre-0065 behaviour (the pile itself), which is
  // the conservative direction: excluding too much files into our own folder; excluding too
  // little trains a provider's filter and husks a mirror body on the organizer's own initiative.
  // One indexed read for the whole pass, only when a junk folder exists to map to.
  const spamCandidates = special.junkFolder === null ? [] : work.filter(
    (p) => p.lastSetBy === "us" && p.desiredFolder === SPAM_PILE
      && p.desiredFolder !== p.observedFolder && p.nativeLocator,
  );
  const aiAuthored: ReadonlySet<string> =
    spamCandidates.length > 0 && typeof repo.listAiAutoAppliedQuarantine === "function"
      ? new Set(await repo.listAiAutoAppliedQuarantine(accountId, spamCandidates.map((p) => p.messageId)))
      : new Set<string>();

  /**
   * Rows that need an IMAP move, keyed by the (source folder → PHYSICAL destination) they
   * share — physical, not desired, because one desire can map to two destinations under the
   * exclusion above, and a chunk issues ONE `UID MOVE` for its whole membership.
   */
  const groups = new Map<string, PendingPhysical[]>();
  // The copies of the Undos' status repairs, read first: a move landed with its answer lost may
  // have taken one to Trash ({@link repairStatus}). Every other repair settles without asking.
  const repairs = work.filter((p) => undoneDelete(p) && p.nativeLocator != null);
  const asked = await copiesHeld(deps, repairs);
  // An Undo's copy counts as present only where the Undo wants the letter: a copy held elsewhere
  // is asked for in Trash exactly as a missing one, so the row cannot settle over a letter whose
  // original may still lie there.
  const held = new Map(asked);
  const elsewhere = new Set<string>();
  for (const p of repairs) {
    if (asked.get(p.messageId) !== "present") continue;
    const physical = physicalDestination(p.desiredFolder, special, {
      aiAuthored: aiAuthored.has(p.messageId),
    });
    if (!oneServerFolder(deps.adapter, p.nativeLocator!.folder, physical)) {
      held.set(p.messageId, "missing");
      elsewhere.add(p.messageId);
    }
  }
  const undone = await trashCopiesFound(deps, special, repairs.filter((p) => held.get(p.messageId) === "missing"), refind);
  let repaired = false;
  for (const p of work) {
    if (p.lastSetBy !== "us") continue;                       // user-wins: never revert an external move
    if (p.desiredFolder === p.observedFolder) {
      const fixed = await repairStatus(
        deps, p, held.get(p.messageId), undone.get(p.messageId), elsewhere.has(p.messageId),
        special.sentFolder ?? null,
      );
      repaired = fixed || repaired;
      continue;
    }
    if (oneServerFolder(deps.adapter, p.observedFolder, p.desiredFolder)) {
      await settleSameFolder(deps, p, p.desiredFolder);
      continue;
    }
    if (!p.nativeLocator) continue;
    const physical = physicalDestination(p.desiredFolder, special, {
      aiAuthored: aiAuthored.has(p.messageId),
    });
    if (oneServerFolder(deps.adapter, p.nativeLocator.folder, physical)) {
      // A Restore of a letter kept in Trash at a copy that was gone when it was parked there: settled
      // in place it would leave Trash with no copy anywhere, so it goes back as a gone Restore does.
      if (special.trashFolder !== null && p.observedFolder === special.trashFolder && p.nativeLocator.folder !== special.trashFolder
        && await fencedLiveGroup(deps, (r) => voidGoneFiling(r, accountId, mailboxId, p, special, true, false))) {
        recheckTrashAfter(deps, p, special);
        continue;
      }
      await settleSameFolder(deps, p, physical);
      continue;
    }
    // `JSON.stringify` of the PAIR, not the two names joined by a separator. A folder name comes
    // from the mail server and may contain any character a delimiter could be chosen from, so a
    // joined key can collide across two different pairs — and the obvious unambiguous separator is
    // a NUL, which cannot be written here: a single raw NUL anywhere in a source file makes every
    // grep-family tool skip the WHOLE file silently, which this repository has already paid for
    // once. The array form is unambiguous and printable.
    const key = JSON.stringify([p.nativeLocator.folder, physical]);
    const row: PendingPhysical = { ...p, physical };
    const bucket = groups.get(key);
    if (bucket) bucket.push(row); else groups.set(key, [row]);
  }

  // A completion that RE-OPENED its row (the delete-survivor branch) has just created more due
  // filing work inside this very pass. It has to reach the return value: `owesMore` was computed
  // from the queue length BEFORE the pass, so without this a two-copy delete answers "nothing
  // owed" and the surviving copy waits for the next poll — or, in a drain that stops on backlog
  // alone, is never reached at all.
  let reopened = false;
  // ohmail's own folders this pass made again, or could not: one CREATE per folder per pass.
  const remade = new Map<string, boolean>();
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i += FILING_BATCH_MAX) {
      const chunk = group.slice(i, i + FILING_BATCH_MAX);
      const batched = await fileChunk(deps, chunk, special, at, beforeWalk, remade, refind);
      if (batched !== null) { reopened = reopened || batched.reopened; continue; }
      for (const p of chunk) reopened = (await fileOne(deps, p, special, at, beforeWalk, remade, refind)) || reopened;
    }
  }
  await refillLeftJunk(deps, groups, special);
  return owesMore || reopened || repaired || refind.owed;
}

/**
 * The row an Undo of a delete leaves (`MessageService.restore`'s cancel): ours, pending, its folders
 * agreeing on the origin the delete recorded. A move and a reader's request write no origin, so a
 * move, its undo or a press into the letter's own folder settles without asking Trash.
 */
function undoneDelete(p: PendingFolderState): boolean {
  return p.lastSetBy === "us" && p.desiredFolder === p.observedFolder && p.trashedFrom === p.desiredFolder;
}

/** Where a row's copy stands, read at its locator ({@link copiesHeld}). */
type CopyHeld = "present" | "missing" | "unanswered" | "renumbered" | "no_folder";

/**
 * Whether each row's copy is still at its locator: one `uidsHeld` per folder and epoch, outside
 * every write group. A row no read could ask about (no such method, an unnamed epoch) is left out;
 * a refusal is rethrown and any other failure is `unanswered`.
 */
async function copiesHeld(
  deps: SyncDeps, rows: readonly PendingFolderState[],
): Promise<ReadonlyMap<string, CopyHeld>> {
  const out = new Map<string, CopyHeld>();
  if (rows.length === 0 || typeof deps.adapter.uidsHeld !== "function") return out;
  const groups = new Map<string, { folder: string; epoch: string; rows: PendingFolderState[] }>();
  for (const p of rows) {
    const e = epochOfRef(p.nativeLocator!.ref);
    if (!e.known) continue;
    const key = JSON.stringify([p.nativeLocator!.folder, e.value]);
    const g = groups.get(key) ?? { folder: p.nativeLocator!.folder, epoch: e.value, rows: [] };
    g.rows.push(p);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const read = await deps.adapter.uidsHeld(g.folder, g.epoch, g.rows.map((p) => parseRef(p.nativeLocator!.ref).uid))
      .catch((err: unknown) => { rethrowRefusal(err); return { k: "unanswered" as const }; });
    for (const p of g.rows) {
      out.set(p.messageId, read.k === "renumbered" ? "renumbered" : read.k === "absent" ? "no_folder"
        : read.k !== "held" ? "unanswered"
        : read.present.has(parseRef(p.nativeLocator!.ref).uid) ? "present" : "missing");
    }
  }
  return out;
}

/**
 * A status repair: desired and observed agree and only `reconcile_status` is stale. On an Undo of a
 * delete ({@link undoneDelete}) the delete's move may have landed with its answer lost: so a copy gone
 * from its locator — or held where the Undo does not want the letter — is looked for in Trash before
 * the row settles, which hands the letter to the reaper. Found, the letter is recorded there and the
 * next filing moves it back; absent with a copy lying elsewhere, that copy is the letter and is filed
 * where the person wants it; absent with the copy where the Undo wants it, it settles and the next
 * reap runs; undecided, it stays, deferred on the ladder; unanswered, nothing is written.
 * Settled or found, the Undo's mark is spent. `completeFolderState` for the method's own reason: this
 * row was read before the pass's network work, so it may not put `p.desiredFolder` back over a
 * decision committed since. Answers whether filing work is now owed.
 */
async function repairStatus(
  deps: SyncDeps, p: PendingFolderState, held: CopyHeld | undefined, again: Refound | undefined,
  elsewhere = false, sentFolder: string | null = null,
): Promise<boolean> {
  const spent = undoneDelete(p) ? { clearTrashedFrom: true } : {};
  const settle = () => fencedLiveGroup(deps, (r) => r.completeFolderState(p.messageId, {
    expectDesiredFolder: p.desiredFolder, observedFolder: p.desiredFolder, lastSetBy: "us", ...spent,
  }));
  if (held === "unanswered" || again?.k === "unanswered") return false;
  const at = p.nativeLocator?.folder;
  if (elsewhere && again?.k === "absent" && at !== undefined && at !== sentFolder) {
    // Nothing in Trash brings the original back: the copy that is left is the letter, seen where it lies, and the
    // next filing takes it where the person wants it, this Undo or a press made since. A copy in Sent never moves.
    await fencedLiveGroup(deps, (r) => r.completeFolderState(p.messageId, {
      expectDesiredFolder: p.desiredFolder, observedFolder: at, lastSetBy: "us", physicalObservation: true, ...spent,
    }));
    return true;
  }
  if (held !== "missing" || again === undefined || again.k === "absent") {
    await settle();
    if (held === "missing") oweReap(deps.adapter);
    return false;
  }
  if (again.k === "found") {
    const trash = again.locator.folder;
    await fencedLiveGroup(deps, async (r) => {
      await r.updateLocator(p.messageId, again.locator, p.nativeLocator ?? undefined);
      // The copy read at its own place a moment ago is still there: it stays on record beside the one in Trash.
      if (elsewhere) await r.recordInstance(p.messageId, p.nativeLocator!);
      await r.completeFolderState(p.messageId, {
        expectDesiredFolder: p.desiredFolder, observedFolder: trash, lastSetBy: "us", physicalObservation: true, ...spent,
      });
    });
    return true;
  }
  await fencedLiveGroup(deps, (r) => recordFilingFailure(r, deps.accountId, p, p.desiredFolder, "unconfirmed",
    "the letter left its folder and no copy in Trash was proved to be it; it stays, and the check is retried"));
  return false;
}

/**
 * LEAVING JUNK BY A PRESS REFILLS AT THE PRESS. A move this pass made out of the provider's Junk —
 * a triage verb, a folder move, a rule — re-reads its body through the rescue's own verify and
 * rewrite now, in the cycle that moved it, rather than leaving a husk the reader would describe
 * as still filed until the next pass. Only moves that landed are found: the husk read needs the
 * primary instance the completion just wrote. A fence refusal leaves unreclassified.
 */
async function refillLeftJunk(
  deps: SyncDeps, groups: ReadonlyMap<string, PendingPhysical[]>, special: SpecialFolderMap,
): Promise<void> {
  if (special.junkFolder === null) return;
  const ids = [...groups.values()].flat()
    .filter((p) => p.nativeLocator?.folder === special.junkFolder && p.physical !== special.junkFolder)
    .map((p) => p.messageId);
  if (ids.length === 0) return;
  const { repo, adapter, accountId, mailboxId, storageCap, log } = deps;
  try {
    await junkRestorePass({
      repo, adapter, accountId, mailboxId, storageCap, messageIds: ids,
      ...(log !== undefined ? { log } : {}),
      write: (fn) => fencedLiveGroup(deps, fn),
    });
  } catch (err) {
    oweJunkWalk(mailboxId);
    rethrowRefusal(err);
    log?.warn("junk_refill_at_move_failed", {
      mailboxId, accountId, err,
      reason: "the moves out of Junk landed and their bodies could not be re-read now; the "
        + "junk restore pass refills them on a later cycle",
    });
  }
}

/** A pending row plus the physical destination its group was keyed on (mail 0065). */
type PendingPhysical = PendingFolderState & { physical: string };

/**
 * The adapter's resolved \Sent path as a one-field overlay for {@link SpecialFolderMap} —
 * `{}` when the adapter does not answer (a fake, a pre-capabilities adapter, a throw), so the
 * cycle retains the repository's stored `sentFolder`.
 */
async function sentFolderOf(deps: SyncDeps): Promise<{ sentFolder?: string | null }> {
  const { adapter } = deps;
  if (typeof adapter.capabilities !== "function") return {};
  try {
    const caps = await adapter.capabilities();
    // `watchedSentFolder` first: on a no-SPECIAL-USE server the Sent path the scan watches is
    // resolved by NAME (`findSentForScan`) and lives only there — reading `sentFolder` alone
    // would leave exactly those providers open to the stale-Sent-row wedge the exclusion
    // closes. The fallback is warm by the time this runs: `changesSince` resolves it, and the
    // reconcile pass runs after ingest in every cycle.
    return { sentFolder: caps.watchedSentFolder ?? caps.sentFolder ?? null };
  } catch {
    return {};
  }
}

async function specialFoldersOfCycle(deps: SyncDeps): Promise<SpecialFolderMap> {
  const discovered = deps.visit
    ? { junkFolder: deps.visit.junkFolder, trashFolder: deps.visit.trashFolder, sentFolder: deps.visit.sentFolder }
    : await specialFoldersOf(deps.repo, deps.mailboxId);
  const adapter = await sentFolderOf(deps);
  return {
    ...discovered,
    sentFolder: adapter.sentFolder ?? discovered.sentFolder ?? null,
  };
}

/**
 * File one chunk in a batch, or report that it was not filed at all. `null` means NOTHING WAS WRITTEN
 * TO THE DATABASE for this chunk and the caller owes every member to {@link fileOne} — true even when
 * the adapter threw after moving some of them: the per-message retry finds those gone from the source,
 * raises {@link MessageGoneError}, and leaves the row pending for `changesSince` to adopt, the same
 * convergence the per-message path relies on for a crash between the move and the write. A non-null
 * answer carries `reopened` — whether any member's completion re-opened its row (the delete-survivor
 * branch), which the caller owes to the scheduler.
 */
async function fileChunk(
  deps: SyncDeps, chunk: PendingPhysical[], special: SpecialFolderMap, at: CyclePageCursor,
  beforeWalk = false, remade: Map<string, boolean> = new Map(), refind: RefindBudget = refindBudget(),
): Promise<{ reopened: boolean } | null> {
  const { adapter, accountId, mailboxId, log } = deps;
  if (typeof adapter.moveMany !== "function") return null;
  const first = chunk[0]!;
  const srcFolder = first.nativeLocator!.folder;
  // Mail 0065: the group was KEYED on its physical destination (a spam-pile desire maps to the
  // provider's Junk unless the placement was AI-authored), so its members share this by
  // construction.
  const toFolder = first.physical;
  // A locator already sitting at its destination is the per-message path's problem to reason
  // about, not a batch's: `moveMany` refuses a same-folder group outright.
  if (oneServerFolder(adapter, srcFolder, toFolder)) return null;
  // Two rows naming ONE locator would collapse to a single UID in the batch and both would be
  // told they landed at the same place. It cannot arise from one mailbox's data, and if it ever
  // does, the per-message path gives each row its own answer.
  const refs = new Set(chunk.map((p) => p.nativeLocator!.ref));
  if (refs.size !== chunk.length) return null;

  // BEFORE the IMAP command — the whole batch is one mutation, and one filing page. Outside the
  // `try` below deliberately: its refusal must abort the cycle, never degrade to the per-message path.
  openPage(at, "filing");
  await assertMayWriteToMailbox(writeAuthorityOf(deps), "move");
  let result: MoveManyResult | "missing";
  try {
    result = await adapter.moveMany(
      chunk.map((p) => p.nativeLocator!), toFolder, writeDoorOf(writeAuthorityOf(deps)),
    );
  } catch (err) {
    // A decline at the door is about the writer: it ends the cycle, never the per-message path.
    rethrowRefusal(err);
    if (!isDestinationMissing(err)) return null;
    result = "missing";
  }
  if (result === "missing") {
    let again: boolean;
    try {
      again = await remakeOwnFolder(deps, toFolder, at, remade);
    } catch (err) {
      rethrowRefusal(err);
      return null;
    }
    if (again) {
      openPage(at, "filing");
      await assertMayWriteToMailbox(writeAuthorityOf(deps), "move");
      try {
        result = await adapter.moveMany(
          chunk.map((p) => p.nativeLocator!), toFolder, writeDoorOf(writeAuthorityOf(deps)),
        );
      } catch (err) {
        rethrowRefusal(err);
        if (!isDestinationMissing(err)) return null;
      }
    }
  }
  if (result === "missing") {
    // Never one by one into a folder that is not there: every letter is still at its source.
    await fencedLiveGroup(deps, async (r) => {
      for (const p of chunk) {
        await recordFilingFailure(r, accountId, p, toFolder, "no_such_folder",
          "the destination folder is not on the mail server; every letter is still at its source");
      }
    });
    log?.warn("reconcile_move_batch_folder_missing", {
      mailboxId, accountId, size: chunk.length, toFolder: folderLabel(toFolder),
      reason: "the folder these letters file into is not on the mail server and could not be made "
        + "again; each letter's filing waits on the ladder",
    });
    return { reopened: false };
  }
  // THE THREE ANSWERS, and the third is the one this used to get wrong. `declined` is a refusal
  // taken BEFORE any command, so the group is owed to the per-message path. `moved_unmapped` says
  // the mail HAS moved and the server would not name where — sending those members to `fileOne`
  // spends a round trip each rediscovering the source is gone, so the chunk answers HANDLED with
  // nothing written: every row stays pending and due, and the next `changesSince` adopts what the
  // server shows, exactly as the uncommitted-bookkeeping path below already does.
  if (result.outcome === "declined") return null;
  if (result.outcome === "refused") {
    // The server refused the `UID MOVE` and every member is still at its source (the adapter
    // re-probed): each row earns the refusal the per-message path would record, in one group.
    await fencedLiveGroup(deps, async (r) => {
      for (const p of chunk) {
        await recordFilingFailure(r, accountId, p, toFolder, "refused",
          "the mail server refused the batched UID MOVE; every letter is still at its source");
      }
    });
    log?.warn("reconcile_move_batch_refused", {
      mailboxId, accountId, size: chunk.length, toFolder: folderLabel(toFolder),
      reason: "the mail server refused the batched move and nothing moved; each letter's refusal is "
        + "recorded and retried on the ladder",
    });
    return { reopened: false };
  }
  if (result.outcome === "moved_unmapped") {
    // Trash is never walked, so a delete whose move landed without a locator is looked for here,
    // by its own bytes. Other unmapped filings stay due for the next folder walk.
    const trash = special.trashFolder;
    const into = trash !== null && oneServerFolder(adapter, toFolder, trash)
      ? await trashCopiesFound(deps, special, chunk.filter((p) => p.desiredFolder === trash && p.observedFolder !== trash), refind)
      : new Map<string, Refound>();
    const found = chunk.flatMap((p) => {
      const v = into.get(p.messageId);
      return v?.k === "found" ? [{ p, at: v.locator }] : [];
    });
    const repaired = new Set(found.map(({ p }) => p.messageId));
    let reopened = false;
    if (found.length > 0) {
      try {
        await fencedLiveGroup(deps, async (r) => {
          for (const { p, at } of found) {
            reopened = (await completeFiling(r, accountId, mailboxId, p, at, special)) || reopened;
          }
          await recordAudits(r, accountId, found.map(({ p, at }) => refoundAudit(p, at)));
        });
      } catch (err) {
        rethrowRefusal(err);
        reopened = false;
        log?.error("reconcile_refound_uncommitted", {
          mailboxId, accountId, size: found.length, err,
          reason: "letters a move took to Trash were found there and their bookkeeping did not commit; they stay pending and due",
        });
      }
    }
    // The old Trash search is the only bounded proof for a multi-message unmapped batch. A
    // singleton ordinary filing has no Trash answer to consult, so it may use the Message-ID
    // re-find. Larger non-Trash batches stay due for the next walk rather than opening one search
    // per row after the server has already declined to map them.
    if (found.length === 0 && chunk.length === 1 && canRefindFiling(chunk[0]!, special)) {
      const p = chunk[0]!;
      const repair = await repairRefoundFiling(deps, p, special, await refindFilingWithinBudget(deps, p, refind));
      if (repair !== "unhandled") {
        repaired.add(p.messageId);
        reopened = repair === "reopened";
      }
    }
    log?.warn("reconcile_move_batch_unmapped", {
      mailboxId, accountId, size: chunk.length, to: folderLabel(toFolder), resolved: repaired.size,
      reason: "the mail server moved this group and did not say where each message landed; " +
        "what was found in Trash by its own bytes is recorded, every other row stays pending, and the next pass decides it",
    });
    return { reopened };
  }

  // ONE WRITE GROUP for the whole chunk's bookkeeping — a transaction whether or not there is a fence
  // (see {@link fencedGroup}). It has to be: a chunk's locator/state/audit writes that half-commit
  // leave some members claiming a destination their `folder_state` disagrees with, and the batched
  // path has no per-member retry to notice. A failure of the group is contained rather than rethrown,
  // and the chunk still answers HANDLED (non-null): the moves LANDED (`moveMany` reports `batched`
  // only for a group it performed whole and mapped), so sending the members to `fileOne` would spend one round
  // trip each rediscovering the source is gone. Nothing was written, every row is still pending and
  // due, and the next `changesSince` adopts what the server shows — the same convergence a crash takes.
  let reopened = false;
  let landed = 0;
  // Read before the write group: which gone restores Trash, read whole, also lacks, and where in
  // Trash a gone delete's letter is.
  const gone = chunk.filter((p) => !result.moved.has(p.nativeLocator!.ref));
  const repaired = new Set<string>();
  for (const p of gone) {
    if (!canRefindFiling(p, special)) continue;
    const repair = await repairRefoundFiling(deps, p, special, await refindFilingWithinBudget(deps, p, refind));
    if (repair !== "unhandled") {
      repaired.add(p.messageId);
      reopened = reopened || repair === "reopened";
    }
  }
  const unresolvedGone = gone.filter((p) => !repaired.has(p.messageId));
  const proved = await trashCopiesGone(deps, special, unresolvedGone);
  const refound = await trashCopiesFound(deps, special, unresolvedGone.filter((p) => deleteFromItsOrigin(p, special)), refind);
  const kept = await heldAtOrigin(deps, unresolvedGone.filter((p) => deleteFromItsOrigin(p, special) && notFoundInTrash(refound.get(p.messageId))));
  try {
    await fencedLiveGroup(deps, async (r) => {
      const audits: Array<{ action: string; payload: unknown; inverse: unknown }> = [];
      for (const p of chunk) {
        if (repaired.has(p.messageId)) continue;
        const ref = p.nativeLocator!.ref;
        const again = refound.get(p.messageId);
        // A gone delete's letter found in Trash is the landed move it was.
        const newLoc = result.moved.get(ref) ?? (again?.k === "found" ? again.locator : undefined);
        // NOT NAMED IN `moved` ⇒ the member was gone from the source, the batch's form of
        // `MessageGoneError` — and the response is the per-message path's, exactly: leave the row
        // pending for `changesSince` to adopt, unless the disappearance is on record or the member
        // was the message's only copy, in which case there is nothing left to adopt and the
        // filing is voided. See {@link voidGoneFiling}. Cross-checking
        // `result.gone` as well would be a second reading of one fact, with a branch no test can
        // redden.
        if (!newLoc) {
          if (again?.k === "unanswered" || kept.has(p.messageId)) continue;
          if (await voidGoneFiling(r, accountId, mailboxId, p, special, !beforeWalk, proved.has(p.messageId), again?.k === "undecided")) {
            recheckTrashAfter(deps, p, special);
          }
          continue;
        }
        // Mail 0065: ONE completion writer for every path that lands a move — the ordinary
        // converge, the junk filing's satisfied/parked/husked shape, and the delete's park.
        // Written ONLY here, after `moveMany` reported the batch whole: the claim follows the
        // move (see junk-filing.ts's header, and the guard that reddens the other ordering).
        landed++;
        reopened = (await completeFiling(r, accountId, mailboxId, p, newLoc, special)) || reopened;
        // The audit rows are written together, AFTER the state they describe. One INSERT instead of
        // fifty, and the same rows a per-message pass would have written — the admin surface and the
        // inverse both read this table and neither can tell which path filed the mail.
        const junk = junkAuditCode(p.desiredFolder, newLoc.folder, special);
        audits.push(again?.k === "found" ? refoundAudit(p, newLoc) : {
          action: "reconcile.move",
          payload: {
            messageId: p.messageId, from: p.nativeLocator, to: newLoc.folder, newLocator: newLoc,
            ...(junk ? { junk } : {}),
          },
          inverse: { action: "move", locator: newLoc, toFolder: p.nativeLocator!.folder },
        });
      }
      if (audits.length > 0) await recordAudits(r, accountId, audits);
    });
  } catch (err) {
    rethrowRefusal(err);
    log?.error("reconcile_move_batch_uncommitted", {
      mailboxId, accountId, size: chunk.length, to: toFolder, err,
      reason: "the batched IMAP move succeeded and its bookkeeping did not commit; every row " +
        "stays pending and due, and the next cycle adopts the completed moves",
    });
  }
  // THE RECEIPT FOR AN APPLIED FILING — one line per IMAP command, not per message. A whole layer
  // trace of a live move used to produce no apply-side event at all, so "never dispatched" and
  // "moved silently" read identically. Folder names go through {@link folderLabel}; no address,
  // subject or recipient exists on this path to leak.
  if (landed > 0) {
    log?.info("reconcile_move_batched", {
      mailboxId, accountId, moved: landed,
      fromFolder: folderLabel(srcFolder), toFolder: folderLabel(toFolder),
    });
  }
  if (kept.size > 0) {
    log?.warn("reconcile_move_gone_unconfirmed", {
      mailboxId, accountId, size: kept.size, fromFolder: folderLabel(srcFolder),
      reason: "the batched move read these deleted letters as gone and a search of their folder still holds them, "
        + "or could not say; nothing was written and the move is retried",
    });
  }
  return { reopened };
}

/**
 * A FILING FOUND OHMAIL'S OWN FOLDER GONE — another client deleted it, or the provider pruned it
 * empty. Make it again, under the lease, at most once per pass (`remade`), and audit it. Only
 * {@link OHMAIL_FOLDERS}: a folder of the person's is theirs to make. `true` when the folder is
 * there to file into again; a server NO on the CREATE is `false`. Refusals and transport failures
 * propagate.
 */
async function remakeOwnFolder(
  deps: SyncDeps, physical: string, at: CyclePageCursor, remade: Map<string, boolean>,
): Promise<boolean> {
  const { adapter, accountId, mailboxId, log } = deps;
  const canonical = isNewsFolder(physical) ? NEWS_FOLDER : physical;
  const known = remade.get(canonical);
  if (known !== undefined) return known;
  if (!(OHMAIL_FOLDERS as readonly string[]).includes(canonical) || typeof adapter.ensureOwnFolder !== "function") {
    remade.set(canonical, false);
    return false;
  }
  let made: "made" | "exists";
  try {
    openPage(at, "filing");
    await assertMayWriteToMailbox(writeAuthorityOf(deps), "folder_create");
    made = await adapter.ensureOwnFolder(canonical, writeDoorOf(writeAuthorityOf(deps)));
  } catch (err) {
    rethrowRefusal(err);
    if (isTransportFailure(err) || !isRefusedCommand(err)) throw err;
    remade.set(canonical, false);
    log?.warn("reconcile_folder_not_remade", {
      mailboxId, accountId, toFolder: folderLabel(canonical),
      reason: "the mail server refused to make ohmail's folder again; the filings into it wait on the ladder",
    });
    return false;
  }
  remade.set(canonical, true);
  if (made === "made") {
    try {
      await fencedLiveGroup(deps, (r) => r.recordAudit(accountId, "reconcile.folder.remade", { mailboxId, folder: canonical }, null));
    } catch (err) {
      rethrowRefusal(err);
    }
    log?.info("reconcile_folder_remade", {
      mailboxId, accountId, toFolder: folderLabel(canonical),
      reason: "a filing found ohmail's folder gone from the mail server; it was made again",
    });
  }
  return true;
}

/** Fan an audit batch out to whichever of the two repo shapes this deployment has. */
async function recordAudits(
  repo: SyncDeps["repo"], accountId: string,
  rows: Array<{ action: string; payload: unknown; inverse: unknown }>,
): Promise<void> {
  if (typeof repo.recordAuditMany === "function") {
    await repo.recordAuditMany(accountId, rows);
    return;
  }
  for (const r of rows) await repo.recordAudit(accountId, r.action, r.payload, r.inverse);
}

/**
 * The gone restores out of Trash that a whole read of Trash also finds gone. The move's own reading
 * is not proof enough to empty a letter: imapflow answers a FETCH throttled four times in a row as no
 * message. One bounded `UID SEARCH` under the locators' UIDVALIDITY, outside the write group; any
 * other answer, or a failed read, proves none.
 */
async function trashCopiesGone(
  deps: SyncDeps, special: SpecialFolderMap, rows: readonly PendingFolderState[],
): Promise<ReadonlySet<string>> {
  const trash = special.trashFolder;
  const restores = rows.filter((p) => trash !== null && p.observedFolder === trash && p.desiredFolder !== trash
    && p.nativeLocator?.folder === trash);
  if (trash === null || restores.length === 0 || typeof deps.adapter.uidsHeld !== "function") return new Set();
  // One epoch per read: a batch shares one, a single move has one.
  const epoch = epochOfRef(restores[0]!.nativeLocator!.ref);
  if (!epoch.known) return new Set();
  const asked = restores.filter((p) => sameEpoch(epochOfRef(p.nativeLocator!.ref), epoch));
  const held = await deps.adapter.uidsHeld(trash, epoch.value, asked.map((p) => parseRef(p.nativeLocator!.ref).uid))
    .catch((err: unknown) => { rethrowRefusal(err); return null; });
  if (held === null || held.k !== "held") return new Set();
  return new Set(asked.filter((p) => !held.present.has(parseRef(p.nativeLocator!.ref).uid)).map((p) => p.messageId));
}

/** The letters one reconcile pass may look for in Trash, and whether one was left for the next pass. */
interface RefindBudget { left: number; owed: boolean }
const refindBudget = (): RefindBudget => ({ left: TRASH_GONE_PAGE, owed: false });

/** Where a gone delete's letter is in Trash; `unanswered` writes nothing. */
type Refound = LetterVerdict | { k: "unanswered" };

/**
 * The delete {@link voidGoneFiling} empties when its source is gone: filed to Trash from the folder it
 * was pressed in and still observed there. Its move may have landed with the answer lost.
 */
function deleteFromItsOrigin(p: PendingFolderState, special: SpecialFolderMap): boolean {
  const trash = special.trashFolder;
  return trash !== null && p.desiredFolder === trash && p.observedFolder !== trash && p.serverMissing === false
    && p.trashedFrom != null && p.observedFolder === p.trashedFrom;
}

/** A Restore moves a copy out of Trash and keeps the Trash-specific gone checks below. */
function restoreFromTrash(p: PendingFolderState, special: SpecialFolderMap): boolean {
  const trash = special.trashFolder;
  return trash !== null && p.observedFolder === trash && p.desiredFolder !== trash;
}

/** Ordinary organizer moves can use the Message-ID recovery path. Delete and Restore keep their Trash proof flow. */
function canRefindFiling(p: PendingFolderState, special: SpecialFolderMap): boolean {
  return (
    !restoreFromTrash(p, special) && (special.trashFolder === null || p.desiredFolder !== special.trashFolder)
  );
}

/**
 * Where in Trash these rows' letters are, proved by their own bytes ({@link MailboxAdapter.findLetters};
 * a Message-ID only nominates). One read outside every write group, at most {@link TRASH_GONE_PAGE}
 * letters a pass: the rest are `unanswered` and owed to the next. A refusal is rethrown and any other
 * failure is `unanswered`; a Trash the server calls missing proves nothing (`undecided`). An adapter
 * or repo that cannot ask answers `absent`, the path taken before.
 */
async function trashCopiesFound(
  deps: SyncDeps, special: SpecialFolderMap, rows: readonly PendingFolderState[], budget: RefindBudget,
): Promise<ReadonlyMap<string, Refound>> {
  const out = new Map<string, Refound>();
  const trash = special.trashFolder;
  const { adapter, repo, accountId } = deps;
  if (rows.length === 0 || trash === null) return out;
  if (typeof adapter.findLetters !== "function" || typeof repo.letterIdentities !== "function") {
    for (const p of rows) out.set(p.messageId, { k: "absent" });
    return out;
  }
  const asked = rows.slice(0, Math.max(0, budget.left));
  budget.left -= asked.length;
  for (const p of rows.slice(asked.length)) { out.set(p.messageId, { k: "unanswered" }); budget.owed = true; }
  if (asked.length === 0) return out;
  let read: FindLettersAnswer;
  try {
    const identities = await repo.letterIdentities(accountId, asked.map((p) => p.messageId));
    read = await adapter.findLetters(trash, asked.flatMap((p) => {
      const id = identities.get(p.messageId);
      return id === undefined ? [] : [{ key: p.messageId, ...id }];
    }));
  } catch (err) {
    rethrowRefusal(err);
    read = { k: "unanswered" };
  }
  for (const p of asked) {
    out.set(p.messageId, read.k === "read" ? read.verdicts.get(p.messageId) ?? { k: "undecided" }
      : read.k === "absent" ? { k: "undecided" } : { k: "unanswered" });
  }
  return out;
}

/** A gone delete's re-find that leaves the letter where its move read it gone. */
const notFoundInTrash = (v: Refound | undefined): boolean => v?.k === "absent" || v?.k === "undecided";

/**
 * Which of these gone deletes their folder still holds, or could not be read for: the move's own
 * reading is no proof (imapflow answers a FETCH throttled four times in a row as no message), so
 * nothing is written for them and the move is retried. A folder gone from the server, or no read to
 * ask, takes the path taken before.
 */
async function heldAtOrigin(deps: SyncDeps, rows: readonly PendingFolderState[]): Promise<ReadonlySet<string>> {
  const held = await copiesHeld(deps, rows);
  return new Set(rows.filter((p) => {
    const h = held.get(p.messageId);
    return h === "present" || h === "unanswered" || h === "renumbered";
  }).map((p) => p.messageId));
}

/** The audit row of a delete's letter found in Trash: the move that landed, said so. */
function refoundAudit(p: PendingFolderState, at: NativeLocator): { action: string; payload: unknown; inverse: unknown } {
  return {
    action: "reconcile.move",
    payload: { messageId: p.messageId, from: p.nativeLocator, to: at.folder, newLocator: at, refound: true },
    inverse: { action: "move", locator: at, toFolder: p.nativeLocator!.folder },
  };
}

/** A gone delete's letter found in Trash, completed as the landed move it was: the park and its audit, one group. */
async function completeRefound(deps: SyncDeps, p: PendingFolderState, at: NativeLocator, special: SpecialFolderMap): Promise<boolean> {
  const { accountId, mailboxId, log } = deps;
  let reopened = false;
  try {
    await fencedLiveGroup(deps, async (r) => {
      reopened = await completeFiling(r, accountId, mailboxId, p, at, special);
      const a = refoundAudit(p, at);
      await r.recordAudit(accountId, a.action, a.payload, a.inverse);
    });
  } catch (err) {
    rethrowRefusal(err);
    log?.error("reconcile_refound_uncommitted", {
      mailboxId, accountId, messageId: p.messageId, err,
      reason: "the deleted letter was found in Trash and its bookkeeping did not commit; the row stays pending and due",
    });
    return false;
  }
  return reopened;
}

/** A closed void of a delete or a Restore can leave a letter parked in Trash after this visit's check. */
function recheckTrashAfter(deps: SyncDeps, p: PendingFolderState, special: SpecialFolderMap): void {
  const trash = special.trashFolder;
  if (trash !== null && (p.desiredFolder === trash || p.observedFolder === trash)) forgetTrashProof(deps.adapter);
}

/**
 * The terminal check for a GONE member: void the filing if the message no longer exists anywhere this
 * mailbox's record knows of. "Gone from the source" has two readings needing opposite treatment. A
 * message MID-MOVE (a prior run's crash before the DB write, or an external move whose create is a
 * batch behind its delete) must stay pending — `changesSince` adopts, and writing here would race it. A
 * message EXPUNGED OUTRIGHT has no adoption event coming, and before this branch such a row stayed
 * `pending` for good, holding the "Filing N messages…" count up indefinitely with no audit row.
 * `primaryInstanceVanished` tells them apart — the SAME predicate ingest treats as adoption evidence,
 * true only once the DELETE is durably observed under a matching epoch. The write is the COMPLETION write (`observed := desired`), and `native_locator` is left alone deliberately (clearing it would erase the adoption evidence). Takes the repo it must write through, because one caller is already fenced.
 */
async function voidGoneFiling(
  repo: WorkerRepo, accountId: string, mailboxId: string, p: PendingFolderState, special: SpecialFolderMap,
  absentAtSource: boolean,
  /** The locator is a Trash UID that a whole read of Trash under its UIDVALIDITY lacks ({@link trashCopiesGone}). */
  trashCopyGone: boolean,
  /** Trash may hold the deleted letter ({@link trashCopiesFound} undecided): never empty it. */
  maybeInTrash = false,
): Promise<boolean> {
  /* `absentAtSource` is FALSE from the pass before the walk: there an absent UID is most often an
     external move the walk has not read yet, and the walk adopts it by Message-ID. Only a delete
     already on record voids there. */
  /* THE MOVE'S OWN READING CLOSES IT TOO. Waiting for ingest was unbounded wherever ingest cannot
     see the delete (0.25.2's Sent scan): the row stayed due with no attempt and no audit. When the
     server answered for the locator's epoch and holds no such UID, and that locator is the only
     copy on record, the message has no server instance. The instance row stays for ingest. */
  const vanished = await repo.primaryInstanceVanished(p.messageId);
  const absentOnly = !vanished && absentAtSource && p.nativeLocator !== null
    && typeof repo.onlyInstanceAt === "function" && await repo.onlyInstanceAt(p.messageId, p.nativeLocator);
  // `false`: the row is kept for ingest to adopt — the caller owes a stale epoch its own answer.
  if (!vanished && !absentOnly) return false;
  /* A RESTORE OUT OF TRASH WHOSE COPY IS GONE NEVER COMPLETES: `observed := desired` would say the
   * letter is back with the server holding nothing anywhere. The tombstone stands either way (only a
   * LANDED move clears `deleted_at`). */
  const trash = special.trashFolder;
  if (trash !== null && p.observedFolder === trash && p.desiredFolder !== trash) {
    // Its Trash copy proved gone: no server holds the letter, so it leaves Trash rather than going
    // back there, and the restore verb answers `not_in_trash`. Not gated on the walk, which never
    // reads Trash.
    if (trashCopyGone && p.nativeLocator !== null && typeof repo.dropGoneFromTrash === "function"
      && (await repo.dropGoneFromTrash(accountId, mailboxId, trash, [
        { messageId: p.messageId, locator: p.nativeLocator, expectDesired: p.desiredFolder },
      ])).length > 0) {
      await repo.recordAudit(accountId, "reconcile.move.voided", {
        messageId: p.messageId, from: p.nativeLocator, to: p.desiredFolder, outcome: "gone", evidence: "absent_at_move",
      }, null);
      return true;
    }
    // Nothing else proves it gone (a stale epoch, an unanswered Trash, a copy outside Trash, a drop
    // the row no longer matched): the letter goes back to Trash as it was, or the newer desire stands.
    const adopted = await repo.adoptFolderState(
      p.messageId,
      { desiredFolder: p.observedFolder, observedFolder: p.observedFolder, lastSetBy: p.lastSetBy },
      p.desiredFolder,
      null, // a voided restore is an observation, not a decision
    );
    /* `reconcile.move.voided` and not a word of its own: `audit_log.action` is a CLOSED SET
       (`auditAction` refuses anything outside it, which is how this arm was caught writing one),
       and a purged restore IS a voided move. What makes it this kind of void is the reason below,
       which is where the fact belongs. */
    await repo.recordAudit(
      accountId,
      adopted ? "reconcile.move.voided" : "reconcile.move.superseded",
      {
        messageId: p.messageId, from: p.nativeLocator, to: p.desiredFolder,
        reason: adopted
          ? "the copy this restore would have carried was not found, and Trash was not read whole without it — "
            + "the message stays deleted and in Trash, and the next Trash check decides"
          : "the gone-restore void was computed against a desired folder that has since changed; "
            + "nothing was written and the newer intent stands",
      },
      null,
    );
    return true;
  }
  /* A DELETE OF A LETTER ALREADY GONE stays where it was observed, body emptied, never listed in
     Trash: no server holds it there. Only while it is still where the press found it: a delete
     park that promoted a survivor moved it off that origin, and its first copy is in Trash.
     Mail 0164 rows keep today's path. A letter Trash may hold takes the completion below instead:
     in Trash with its text. */
  if (!maybeInTrash && deleteFromItsOrigin(p, special)) {
    const adopted = await repo.adoptFolderState(
      p.messageId,
      { desiredFolder: p.observedFolder, observedFolder: p.observedFolder, lastSetBy: p.lastSetBy },
      p.desiredFolder,
      null,
    );
    if (adopted && typeof repo.huskBody === "function") await repo.huskBody(accountId, p.messageId, "expunged");
    await repo.recordAudit(
      accountId,
      adopted ? "reconcile.move.voided" : "reconcile.move.superseded",
      adopted
        ? {
            messageId: p.messageId, from: p.nativeLocator, to: p.desiredFolder, outcome: "gone",
            evidence: vanished ? "delete_observed" : "absent_at_move",
          }
        : {
            messageId: p.messageId, filedAgainst: p.desiredFolder, to: p.desiredFolder,
            reason: "the gone-message void was computed against a desired folder that has since " +
              "changed (or the row was erased); nothing was written and the newer intent stands",
          },
      null,
    );
    return true;
  }
  // CONDITIONAL, for `completeFolderState`'s stated reason: `p` was read before this pass's IMAP
  // work, so voiding through `upsertFolderState` would write a superseded desire back over a
  // decision committed since — and a VOID is the worst place to do it, because the row leaves the
  // reconciler's queue and the newer intent would never be attempted at all. A declined void
  // leaves the new intent pending; the next cycle raises `MessageGoneError` against it and voids
  // that one, so the convergence still terminates, one cycle later and against the right value.
  if (!await repo.completeFolderState(p.messageId, {
    expectDesiredFolder: p.desiredFolder, observedFolder: p.desiredFolder, lastSetBy: "us",
  })) {
    await repo.recordAudit(
      accountId, "reconcile.move.superseded",
      {
        messageId: p.messageId, filedAgainst: p.desiredFolder, to: p.desiredFolder,
        reason: "the gone-message void was computed against a desired folder that has since " +
          "changed (or the row was erased); nothing was written and the newer intent stands",
      },
      null,
    );
    return true;
  }
  await repo.recordAudit(
    accountId, "reconcile.move.voided",
    {
      messageId: p.messageId, from: p.nativeLocator, to: p.desiredFolder, outcome: "gone",
      evidence: vanished ? "delete_observed" : "absent_at_move",
    },
    null,
  );
  return true;
}

/**
 * The spellings of ONE physical folder a stored instance may carry: News and its pre-0.22 name are
 * one server folder, every other folder is its own name.
 */
const physicalSpellings = (folder: string): string[] =>
  isNewsFolder(folder) ? [NEWS_FOLDER, LEGACY_NEWS_FOLDER] : [folder];

/**
 * A locator under an epoch its folder has left (`MessageGoneError`, not absent): the instance this
 * message has in the same physical folder under the epoch the folder states NOW, when the store
 * holds one — a re-read recorded it by content. Re-pointed in the fenced group and left due, so the
 * next turn files from it; `false` when the store holds none.
 */
async function relocateToLiveEpoch(
  deps: SyncDeps, p: { messageId: string; nativeLocator: NativeLocator | null }, err: MessageGoneError,
): Promise<boolean> {
  const { accountId, mailboxId, log } = deps;
  const from = p.nativeLocator;
  const live = err.liveEpoch;
  if (from === null || live === null) return false;
  const found = await fencedLiveGroup(deps, async (r) => {
    const at = typeof r.instanceAtEpoch === "function"
      ? await r.instanceAtEpoch(p.messageId, physicalSpellings(from.folder), live)
      : null;
    if (at === null || (at.folder === from.folder && at.ref === from.ref)) return null;
    // No `from`: the primary moves onto a row the known-set memo already holds, which the memo
    // cannot follow in place, so it is dropped and re-read rather than left holding it twice.
    await r.updateLocator(p.messageId, at);
    return at;
  });
  if (found === null) return false;
  log?.info("reconcile_locator_relocated", {
    mailboxId, accountId, messageId: p.messageId,
    fromFolder: folderLabel(from.folder), toFolder: folderLabel(found.folder),
    reason: "the folder was renumbered; the letter's copy under the new number is on record, so the "
      + "locator moved onto it and the write is retried from there",
  });
  return true;
}

type RefoundFiling =
  | { k: "found"; place: "source" | "destination"; locator: NativeLocator }
  | { k: "duplicate" }
  | { k: "absent" }
  | { k: "unanswered" };

type RefoundRepair = "done" | "reopened" | "deferred" | "unhandled";

/**
 * Re-find a stale filing by the stored identity, before putting it on the refusal ladder. A UID
 * is only a coordinate inside one UIDVALIDITY epoch. The source may have been renumbered, and a
 * provider or another client may already have completed the move into the destination before the
 * walk sees either event. The adapter proves a Message-ID with the stored body identity, so a
 * similarly-labelled message cannot be adopted.
 */
async function refindFiling(deps: SyncDeps, p: PendingPhysical): Promise<RefoundFiling> {
  const { adapter, repo, accountId } = deps;
  if (
    p.nativeLocator === null ||
    typeof adapter.findLetters !== "function" ||
    typeof repo.letterIdentities !== "function"
  ) {
    return { k: "unanswered" };
  }
  const identity = (await repo.letterIdentities(accountId, [p.messageId])).get(p.messageId);
  if (identity === undefined) return { k: "unanswered" };
  // Search the intended destination, the folder state observed, and the stale locator's folder.
  // The observed folder can outlive a deleted or renamed locator folder, and an absent folder is
  // a local answer for that one path, not a reason to skip the other proof locations.
  const folders = [...new Set([p.physical, p.observedFolder, p.nativeLocator.folder])];
  let found: { place: "source" | "destination"; locator: NativeLocator } | null = null;
  for (const folder of folders) {
    let answer: FindLettersAnswer;
    try {
      answer = await adapter.findLetters(folder, [{ key: p.messageId, ...identity }]);
    } catch (err) {
      rethrowRefusal(err);
      return { k: "unanswered" };
    }
    if (answer.k === "absent") continue;
    if (answer.k !== "read") return { k: "unanswered" };
    const verdict = answer.verdicts.get(p.messageId);
    if (verdict?.k === "found") {
      const next = {
        place: folder === p.physical ? ("destination" as const) : ("source" as const),
        locator: verdict.locator,
      };
      if (found !== null) return { k: "duplicate" };
      found = next;
      continue;
    }
    if (verdict?.k === "undecided") return { k: "unanswered" };
  }
  return found === null ? { k: "absent" } : { k: "found", ...found };
}

/** Spend the same bounded re-find budget used by the Trash proof path. */
async function refindFilingWithinBudget(
  deps: SyncDeps,
  p: PendingPhysical,
  budget: RefindBudget,
): Promise<RefoundFiling> {
  if (budget.left <= 0) {
    budget.owed = true;
    return { k: "unanswered" };
  }
  budget.left--;
  return refindFiling(deps, p);
}

/** Apply a Message-ID re-find to one filing after the provider did not map its move. */
async function repairRefoundFiling(
  deps: SyncDeps,
  p: PendingPhysical,
  special: SpecialFolderMap,
  refound: RefoundFiling,
): Promise<RefoundRepair> {
  const { accountId, mailboxId, log, repo } = deps;
  if (refound.k === "duplicate") {
    await fencedLiveGroup(deps, (r) =>
      recordFilingFailure(
        r,
        accountId,
        p,
        p.physical,
        "unconfirmed",
        "the Message-ID was found in both the source and destination folders; the filing stays pending",
      ),
    );
    return "deferred";
  }
  if (refound.k === "found" && refound.place === "destination") {
    const reopened = await completeRefound(deps, p, refound.locator, special);
    return reopened ? "reopened" : "done";
  }
  if (refound.k === "found" && refound.place === "source") {
    let matched = false;
    await fencedLiveGroup(deps, async (r) => {
      await r.updateLocator(p.messageId, refound.locator);
      matched = await r.completeFolderState(p.messageId, {
        expectDesiredFolder: p.desiredFolder,
        observedFolder: refound.locator.folder,
        lastSetBy: "us",
        physicalObservation: true,
      });
      if (matched) {
        await recordFilingFailure(
          r,
          accountId,
          p,
          p.physical,
          "stale_locator",
          "the letter was re-found at its source, but the move still needs another attempt",
        );
      }
    });
    if (!matched) return "unhandled";
    log?.info("reconcile_locator_refound", {
      mailboxId,
      accountId,
      messageId: p.messageId,
      fromFolder: folderLabel(p.nativeLocator!.folder),
      toFolder: folderLabel(refound.locator.folder),
      reason:
        "the filing was found by Message-ID under the source folder's live UIDVALIDITY; " +
        "its locator was repaired and the move is deferred with backoff",
    });
    return "deferred";
  }
  if (
    refound.k === "absent" &&
    (p.serverMissing === true || (await repo.primaryInstanceVanished(p.messageId)))
  ) {
    const closed = await fencedLiveGroup(deps, (r) =>
      voidGoneFiling(r, accountId, mailboxId, p, special, true, false),
    );
    if (closed) return "done";
  }
  return "unhandled";
}

/**
 * One failed filing, recorded in the repo it is handed (every caller is already fenced): the audit
 * row with the error and the attempt, and the schedule on the ladder with its class. The row stays
 * pending and listed; a class without its schedule is a reason for nothing. Answers the attempt.
 */
async function recordFilingFailure(
  r: WorkerRepo, accountId: string, p: PendingFolderState, physical: string,
  errorClass: FilingRefusalClass, error: string,
): Promise<number> {
  const attempts = (p.attempts ?? 0) + 1;
  const nextAttemptAt = nextReconcileAttemptAfter(attempts, new Date());
  await r.recordAudit(
    accountId,
    "reconcile.move.failed",
    {
      messageId: p.messageId, from: p.nativeLocator,
      // The PHYSICAL destination the server refused — under the junk mapping that is the native
      // Junk path, and recording the pile instead would blame a folder the command never named.
      to: physical, error, attempts, nextAttemptAt: nextAttemptAt.toISOString(), errorClass,
    },
    null,
  );
  await r.deferFolderReconcile(p.messageId, { attempts, nextAttemptAt, errorClass });
  return attempts;
}

/**
 * The per-message path: one move, its own verdict, its own audit row, its own deferral. THE TWO SEAMS
 * ARE HANDLED SEPARATELY: a refused MUTATION and a failed COMPLETION look the same from one `try` and
 * mean opposite things. `adapter.move` threw ⇒ the server did not move it, nothing changed, we still
 * owe it, and asking again immediately eats the filing budget — this earns a DEFERRAL. The write group
 * threw ⇒ the server ALREADY MOVED THE MAIL and only our record failed, so the database and mailbox
 * disagree, and deferring would hold that open for the backoff (the client showing a message in a
 * folder it is not in) — so this is never deferred, the row is left pending and DUE, and the next cycle
 * converges the documented way. Folding them together produced a `reconcile.move.failed` row asserting a move that HAD succeeded was refused, and put the correction to sleep behind it.
 */
async function fileOne(
  deps: SyncDeps, p: PendingPhysical, special: SpecialFolderMap, at: CyclePageCursor,
  beforeWalk = false, remade: Map<string, boolean> = new Map(), refind: RefindBudget = refindBudget(),
): Promise<boolean> {
  const { adapter, accountId, mailboxId, log } = deps;
  // Mail 0065: the physical destination was decided when the row was grouped — a spam verdict
  // files into the provider's native Junk when the mailbox has one and the placement was not
  // AI-authored; everything else is already physical.
  const physical = p.physical;
  // Typed off the adapter's own signature rather than by importing `NativeLocator`: this module
  // reaches core through `/mail` and `/adapters/imap` only, and neither exports that name — see the
  // import block's note on what naming the bare barrel here would drag into the desktop engine.
  let newLoc: Awaited<ReturnType<MailboxAdapter["move"]>>;
  try {
    openPage(at, "filing");
    await assertMayWriteToMailbox(writeAuthorityOf(deps), "move");
    try {
      newLoc = await adapter.move(p.nativeLocator!, physical, writeDoorOf(writeAuthorityOf(deps)));
    } catch (err) {
      if (!isDestinationMissing(err) || !await remakeOwnFolder(deps, physical, at, remade)) throw err;
      openPage(at, "filing");
      await assertMayWriteToMailbox(writeAuthorityOf(deps), "move");
      newLoc = await adapter.move(p.nativeLocator!, physical, writeDoorOf(writeAuthorityOf(deps)));
    }
  } catch (err) {
    // A refusal must not be recorded as this message's failure — it is the process's, or the
    // mailbox's new organizer's. A stand-down taken here used to fall through to the deferral
    // below: an audit row blaming the mail server, and the pass filing the rest of the page.
    rethrowRefusal(err);
    if (err instanceof SameFolderMoveError) {
      await settleSameFolder(deps, p, physical);
      return false;
    }
    if (err instanceof MessageGoneError) {
      // A STALE EPOCH (the adapter names the epoch the folder states now) first tries the copy on
      // record under it: re-pointed, the row is due again and the caller re-kicks.
      const stale = !err.absent && err.liveEpoch !== null;
      if (stale && await relocateToLiveEpoch(deps, p, err)) return true;
      // The copy may have moved before the next folder walk recorded its new locator. Re-find it
      // by Message-ID in the source and destination before blaming the mail server. A destination
      // hit completes the move now. A source hit updates the locator and leaves the row due for the
      // next turn, so a UIDVALIDITY reset costs one quick re-read rather than the six-hour ladder.
      if ((stale || err.absent) && canRefindFiling(p, special)) {
        const repair = await repairRefoundFiling(deps, p, special, await refindFilingWithinBudget(deps, p, refind));
        if (repair === "done") return false;
        if (repair === "reopened") return true;
        if (repair === "deferred") return false;
      }
      // Already moved (crash between IMAP move and DB update) → leave pending; the next
      // changesSince adopts it. Expunged outright → nothing will ever adopt it; see
      // voidGoneFiling for how the two are told apart. A delete's letter is looked for in Trash
      // first, which no walk reads.
      const again = err.absent && deleteFromItsOrigin(p, special)
        ? (await trashCopiesFound(deps, special, [p], refind)).get(p.messageId) : undefined;
      if (again?.k === "found") return completeRefound(deps, p, again.locator, special);
      if (again?.k === "unanswered") return false;
      if (notFoundInTrash(again) && (await heldAtOrigin(deps, [p])).has(p.messageId)) {
        log?.warn("reconcile_move_gone_unconfirmed", {
          mailboxId, accountId, messageId: p.messageId, fromFolder: folderLabel(p.nativeLocator!.folder),
          reason: "the move read this deleted letter as gone and a search of its folder still holds it, "
            + "or could not say; nothing was written and the move is retried",
        });
        return false;
      }
      const proved = err.absent ? await trashCopiesGone(deps, special, [p]) : new Set<string>();
      const closed = await fencedLiveGroup(deps, (r) =>
        voidGoneFiling(r, accountId, mailboxId, p, special, err.absent && !beforeWalk, proved.has(p.messageId), again?.k === "undecided"));
      if (closed) recheckTrashAfter(deps, p, special);
      // A stale epoch with no copy on record is NEVER silent: an audit row, a deferral on the
      // ladder under a class that is not a refusal, and a log line.
      if (!closed && stale) {
        const attempts = await fencedLiveGroup(deps, (r) => recordFilingFailure(r, accountId, p, physical, "stale_locator",
          "the folder was renumbered and this letter was not found under its new number"));
        log?.warn("reconcile_move_stale_locator", {
          mailboxId, accountId, messageId: p.messageId, attempts, state: "deferred",
          reason: "the letter's locator names a folder numbering the server has left; the filing waits for "
            + "the next walk to re-find the letter, on the ladder",
        });
      }
      return false;
    }
    if (isTransportFailure(err)) {
      // Not evidence about this message — the host is unreachable, or our own database is. The row is
      // left exactly as it was: due now, attempts unchanged, no audit row. So a mailbox whose provider
      // was down for ten minutes files its whole backlog the moment it is back, instead of coming up
      // with every pending move deferred by a failure none of them caused. The pass CONTINUES rather
      // than aborting the cycle, deliberately: an abort here would convert one provider outage into the
      // path that detaches and quarantines a mailbox, blaming it for a fault not its own. The cost of
      // continuing is one refused round trip per pending row for the outage — bounded by the cycle's
      // budget, and self-clearing the moment the host answers.
      log?.warn("reconcile_move_transport_failure", {
        mailboxId, accountId, messageId: p.messageId, to: physical, err,
      });
      return false;
    }
    // One message's refusal must not abandon the pass, and must not repeat for ever. This used to
    // rethrow, taking the whole reconcile pass with it: every OTHER pending move, and (because
    // `reconcileFlags` runs after) every pending `\Seen` push too — one message the server will not
    // move meant nothing else moved either, every cycle, for as long as it stayed pending. That was
    // survivable only while a stuck move erased itself (ingest declared it complete on seeing its
    // destination copy); it no longer does — a move is complete when the source is GONE — so a row
    // whose expunge keeps failing stays in this queue, and rethrowing would make one unhappy message a
    // mailbox-wide outage. Isolation alone left it unbounded in TIME, which this deferral closes: the
    // failure is recorded AND the row is put to sleep on a widening schedule with a floor. Both writes
    // are ONE GROUP — a deferral without its audit row goes quiet with nothing saying why, the reverse is the unbounded retry.
    // The CLASS rides in the same group as the schedule and the audit row — see
    // {@link classifyMoveRefusal} for the closed set, and `WorkerRepo.deferFolderReconcile` for why
    // it is an argument to the deferral rather than a write of its own.
    const errorClass = classifyMoveRefusal(err);
    const attempts = await fencedLiveGroup(deps, (r) => recordFilingFailure(r, accountId, p, physical, errorClass,
      err instanceof Error ? `${err.name}: ${err.message}` : String(err)));
    log?.warn("reconcile_move_failed", {
      mailboxId, accountId, messageId: p.messageId, kind: errorClass, attempts, state: "deferred",
      toFolder: folderLabel(physical),
    });
    return false;
  }

  // THE MOVE LANDED. Its completion is ONE FACT — locator, converged state and audit row commit
  // together or not at all. {@link fencedGroup} carries the argument, including which side leads
  // in the seam a transaction cannot cover (the server's, always).
  let reopened = false;
  try {
    await fencedLiveGroup(deps, async (r) => {
      // Mail 0065: the shared completion writer — see junk-filing.ts and fileChunk's note. The
      // claim ("this message is in Junk") is written only here, after the move returned.
      reopened = await completeFiling(r, accountId, mailboxId, p, newLoc, special);
      log?.info("reconcile_move", {
        mailboxId, accountId, messageId: p.messageId, ref: newLoc.ref,
        fromFolder: folderLabel(p.nativeLocator!.folder), toFolder: folderLabel(newLoc.folder),
      });
      const junk = junkAuditCode(p.desiredFolder, newLoc.folder, special);
      await r.recordAudit(
        accountId, "reconcile.move",
        {
          messageId: p.messageId, from: p.nativeLocator, to: newLoc.folder, newLocator: newLoc,
          ...(junk ? { junk } : {}),
        },
        { action: "move", locator: newLoc, toFolder: p.nativeLocator!.folder },
      );
    });
  } catch (err) {
    rethrowRefusal(err);
    // The mail moved and we failed to write that down. Nothing was written (the group is a
    // transaction), the row is left pending and DUE — not deferred — and the next cycle converges
    // it: the source copy is gone, so the retry raises `MessageGoneError` and `changesSince`
    // adopts what the server actually shows. This is byte-identical to a crash in the same place,
    // which is the convergence this module has always relied on.
    //
    // Not rethrown, because a bookkeeping failure on one message is not a reason to abandon the
    // filing of every message behind it — the whole finding this arm belongs to.
    log?.error("reconcile_move_uncommitted", {
      mailboxId, accountId, messageId: p.messageId, to: p.desiredFolder, err,
      reason: "the IMAP move succeeded and its bookkeeping did not commit; the row stays pending " +
        "and due, and the next cycle adopts the completed move",
    });
  }
  return reopened;
}

/**
 * A pending `\Seen` with no locator: what it is, and what is owed to it. This arm was
 * `if (!p.nativeLocator) continue;` — the one branch of {@link reconcileFlags} that left the queue
 * without a bound, an audit row or a log line, while every sibling writes at least one. A user's "mark
 * as read" that landed here disappeared in the exact shape "I marked it read on the desktop and the
 * mailbox never saw it". The invariant: a flag intent whose message has no locator cannot be sent and
 * will not become sendable on its own; it is deferred on the shared backoff while a locator could still
 * arrive, then retired with an audit row that names why. The DEFERRAL-first (not immediate void) is
 * because the tombstoned header row survives (identity, resurrect-on-return), so a copy CAN come back. `primaryInstanceVanished` answers FALSE for an absent locator, so this cannot reuse the `MessageGoneError` arm's void — that would fabricate an observation of a server never asked. `RECONCILE_BACKOFF_MINUTES`; the terminal write is paired with `reconcile.flags.retired`.
 */
async function retireLocatorlessFlag(deps: SyncDeps, p: PendingFlagState): Promise<void> {
  const { accountId, mailboxId, log } = deps;
  const attempts = (p.attempts ?? 0) + 1;
  const spent = attempts >= RECONCILE_BACKOFF_MINUTES.length;
  await fencedLiveGroup(deps, async (r) => {
    await r.recordAudit(
      accountId,
      spent ? "reconcile.flags.retired" : "reconcile.flags.no_locator",
      {
        messageId: p.messageId,
        seen: p.desiredSeen,
        attempts,
        reason: spent
          ? "the message has no locator and the deferral schedule is spent, so the read-state " +
            "intent is retired rather than re-read every cycle for ever; the server was never asked"
          : "the message has no locator, so there is no UID to STORE against; the intent is kept " +
            "and deferred in case a copy returns",
      },
      null,
    );
    if (spent) {
      // The ONLY write that takes this row out of `pending` through this port. Paired with the
      // audit row above, and never issued without it — see the header. CONDITIONAL, and with no
      // physical fact to carry: `p` was read at the top of the cycle, so a mark-read pressed since
      // must not be retired by a deferral earned against the older one. A miss writes nothing and
      // the next cycle re-derives from the fresh desire.
      await r.completeFlagState(p.messageId, {
        expectDesiredSeen: p.desiredSeen, observedSeen: p.desiredSeen, lastSetBy: "us",
      });
    } else {
      await r.deferFlagReconcile(p.messageId, {
        attempts, nextAttemptAt: nextReconcileAttemptAfter(attempts, new Date()),
      });
    }
  });
  log?.warn("reconcile_flag_no_locator", {
    mailboxId, accountId, messageId: p.messageId, attempts,
    state: spent ? "retired" : "deferred",
    reason: "a pending read-state intent has no locator to STORE against; the message's only " +
      "watched copy went with a deleted folder",
  });
}

/**
 * A `\Seen` intent whose locator names a folder numbering the server has left, with no copy under
 * the new one on record: `reconcile.flags.failed` and the ladder, then at {@link STALE_FLAG_RETIRES_AT}
 * the retirement `retireLocatorlessFlag` writes, with `reconcile.flags.retired`. One group.
 */
async function deferStaleFlag(deps: SyncDeps, p: PendingFlagState): Promise<void> {
  const { accountId, mailboxId, log } = deps;
  const attempts = (p.attempts ?? 0) + 1;
  const spent = attempts >= STALE_FLAG_RETIRES_AT;
  const nextAttemptAt = nextReconcileAttemptAfter(attempts, new Date());
  const reason = "the folder was renumbered and this letter was not found under its new number";
  await fencedLiveGroup(deps, async (r) => {
    await r.recordAudit(
      accountId, spent ? "reconcile.flags.retired" : "reconcile.flags.failed",
      {
        messageId: p.messageId, locator: p.nativeLocator, seen: p.desiredSeen, attempts,
        error: reason, ...(spent ? {} : { nextAttemptAt: nextAttemptAt.toISOString() }),
      },
      null,
    );
    if (spent) {
      await r.completeFlagState(p.messageId, {
        expectDesiredSeen: p.desiredSeen, observedSeen: p.desiredSeen, lastSetBy: "us",
      });
    } else {
      await r.deferFlagReconcile(p.messageId, { attempts, nextAttemptAt });
    }
  });
  log?.warn("reconcile_flag_stale_locator", {
    mailboxId, accountId, messageId: p.messageId, attempts, state: spent ? "retired" : "deferred",
    reason: "a read-state intent names a folder numbering the server has left and no copy under the "
      + "new one is on record",
  });
}

/**
 * Push OUR intended read-state to IMAP — the `\Seen` mirror of `reconcileFolders`, and the reason
 * `PATCH /messages` can write intent and stop. The `lastSetBy !== "us"` guard is the SAME user-wins
 * rule, and not a formality here: an external row is written by `applyExternalFlag` precisely when the
 * server disagreed with us, so pushing one would mark read again a message the user deliberately marked
 * unread in another client — drop this line and the product argues with its user in a loop.
 * Deliberately AFTER the folder pass: a moving message has a locator about to change, and
 * `reconcileFolders` has just written the new one, so this reads the fresh value instead of a UID the
 * STORE would miss.
 */
async function reconcileFlags(deps: SyncDeps, at: CyclePageCursor): Promise<boolean> {
  const { repo, adapter, accountId, mailboxId, log } = deps;
  /* ONE MORE THAN THE BUDGET — the folder pass's shape: the extra row is how "there is more" is
   * known without a second COUNT, and it is never worked. See {@link RECONCILE_FLAGS_PER_CYCLE}. */
  const excluded = [...OHMAIL_FOLDERS, LEGACY_NEWS_FOLDER].filter((folder) => adapter.organizerFolderRefused?.(folder));
  const due = await repo.listPendingFlagStates(mailboxId, RECONCILE_FLAGS_PER_CYCLE + 1, excluded);
  const owesMore = due.length > RECONCILE_FLAGS_PER_CYCLE;
  const pending = owesMore ? due.slice(0, RECONCILE_FLAGS_PER_CYCLE) : due;
  for (const p of pending) {
    if (p.lastSetBy !== "us") continue;                       // user-wins: never revert an external \Seen
    // Pending at equal is reachable only through an unanswered STORE (`conflict`): the observation
    // may be stale, so the idempotent STORE goes out again. With no locator there is nowhere to send it.
    if (p.desiredSeen === p.observedSeen && !p.nativeLocator) {
      await fencedLiveGroup(deps, (r) => r.completeFlagState(p.messageId, { expectDesiredSeen: p.desiredSeen, observedSeen: p.desiredSeen, lastSetBy: "us" }));
      continue;
    }
    if (!p.nativeLocator) { await retireLocatorlessFlag(deps, p); continue; }
    if (adapter.organizerFolderRefused?.(p.nativeLocator.folder)) continue;
    try {
      // A READER pushes `\Seen` too and holds no lease, so its authority admits here by naming
      // itself — see `OrganizerWriteAuthority`. An ORGANIZER's `\Seen` is permit-checked like any
      // other write, which it was not before.
      openPage(at, "flags");
      await assertMayWriteToMailbox(writeAuthorityOf(deps), "seen");
      await adapter.setFlags(p.nativeLocator, { seen: p.desiredSeen }, writeDoorOf(writeAuthorityOf(deps)));
    } catch (err) {
      if (organizerFoldersUnavailable(err)) continue;
      // A lost lease — this shard's or this mailbox's — is never evidence about this message. Those
      // are the throws that still leave this loop, and they must leave it unreclassified.
      rethrowRefusal(err);
      if (err instanceof StoreUnansweredError) {
        // The STORE may have landed: mark the observation in doubt so the next press is sent and the
        // walk's next report is recorded as the server's flag. No deferral: nothing was refused.
        await fencedLiveGroup(deps, (r) => r.markFlagUnanswered(p.messageId));
        log?.warn("reconcile_flag_unanswered", {
          mailboxId, accountId, messageId: p.messageId, seen: p.desiredSeen,
          reason: "the connection ended before the server answered the read-state STORE, which may "
            + "have landed; the row stays owed until a STORE lands or the walk reports the flag",
        });
        continue;
      }
      if (err instanceof StoreRefusedError && p.desiredSeen === p.observedSeen) {
        // A doubted row's re-send, refused: retire it, and the walk adopts what the server holds.
        await fencedLiveGroup(deps, async (r) => {
          await r.recordAudit(
            accountId, "reconcile.flags.retired",
            { messageId: p.messageId, locator: p.nativeLocator, seen: p.desiredSeen, error: `${err.name}: ${err.message}` },
            null,
          );
          await r.completeFlagState(p.messageId, { expectDesiredSeen: p.desiredSeen, observedSeen: p.desiredSeen, lastSetBy: "us" });
        });
        continue;
      }
      if (err instanceof MessageGoneError) {
        // A STALE EPOCH first tries the copy on record under the folder's live epoch.
        const stale = !err.absent && err.liveEpoch !== null;
        if (stale && await relocateToLiveEpoch(deps, p, err)) continue;
        // The message left this locator between the DB read and the STORE. Mid-move, the next
        // changesSince refreshes the locator and this retries. Expunged outright, no refresh is
        // ever coming — voidGoneFiling's argument, one flag over — so the intent is voided the
        // same way rather than re-STOREd (one IMAP round trip per cycle) for ever.
        const voided = await fencedLiveGroup(deps, async (r) => {
          if (!(await r.primaryInstanceVanished(p.messageId))) return false;
          await r.completeFlagState(p.messageId, { expectDesiredSeen: p.desiredSeen, observedSeen: p.desiredSeen, lastSetBy: "us" });
          await r.recordAudit(
            accountId, "reconcile.flags.voided",
            { messageId: p.messageId, locator: p.nativeLocator, seen: p.desiredSeen },
            null,
          );
          return true;
        });
        // A stale epoch with no copy on record is never silent: an audit row and a bounded
        // deferral, retired at the bound (the read state stays ohmail's, the server never told).
        if (!voided && stale) await deferStaleFlag(deps, p);
        continue;
      }
      if (isTransportFailure(err)) {
        // The host or our database, not this message. Row untouched and still due — see the same
        // arm in `fileOne` for why an outage may not be converted into a per-message deferral, and
        // why the pass continues rather than aborting the cycle.
        log?.warn("reconcile_flag_transport_failure", {
          mailboxId, accountId, messageId: p.messageId, seen: p.desiredSeen, err,
        });
        continue;
      }
      // The rethrow that used to be here was a mailbox-wide outage per message. Anything that was not
      // a `MessageGoneError` left this loop, so it left `reconcileMailbox`, so it failed the whole
      // cycle: one message whose `\Seen` the server refuses meant no other pending read-state reached
      // the server, the folder pass's `owesMore` re-kick was discarded on the way out, and `index.ts`
      // counted a mailbox failure every cycle until detach and quarantine — and restart reconciliation
      // did it again. The folder pass had per-item isolation for exactly this and this loop did not,
      // the asymmetry that made a refused STORE more destructive than a refused MOVE. Same treatment
      // now, deferral included: record it, sleep it on the widening schedule, keep going. The user's
      // intent survives (`desired_seen` untouched), so a host that starts accepting the STORE converges then.
      const attempts = (p.attempts ?? 0) + 1;
      const nextAttemptAt = nextReconcileAttemptAfter(attempts, new Date());
      await fencedLiveGroup(deps, async (r) => {
        await r.recordAudit(
          accountId,
          "reconcile.flags.failed",
          {
            messageId: p.messageId,
            locator: p.nativeLocator,
            seen: p.desiredSeen,
            error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
            attempts, nextAttemptAt: nextAttemptAt.toISOString(),
          },
          null,
        );
        await r.deferFlagReconcile(p.messageId, { attempts, nextAttemptAt });
      });
      continue;
    }

    // THE STORE LANDED. Its bookkeeping is one fact — the converged flag and its audit row commit
    // together or not at all — and a failure to write it is NOT the message's failure, so it is
    // never deferred. `fileOne`'s completion arm carries the full argument; one flag over, the
    // convergence is the inbound mirror: the server's `\Seen` is what the next `changesSince`
    // reports, and `applyExternalFlag` adopts it.
    try {
      await fencedLiveGroup(deps, async (r) => {
        /* CONDITIONAL on the desire this STORE was computed against, compared in the statement that
           writes — `completeFlagState`, never `upsertFlagState`. `p.desiredSeen` is minutes old on a
           slow host and every mark-read/mark-unread press writes `desired_seen`, so writing it back
           here erased the person's last press: read, then unread over one slow STORE, and the row
           came back `read` on both sides with nothing left pending to correct it. The observation is
           written on a miss too (`physicalObservation`) — the server really does hold this flag now,
           and that is what leaves the row PENDING against the newer desire for the next cycle to
           STORE. Nothing is re-issued here: a completion that re-sent would be this same race one
           level up, and a STORE that then fails is the deferral arm's, above. */
        const matched = await r.completeFlagState(p.messageId, {
          expectDesiredSeen: p.desiredSeen, observedSeen: p.desiredSeen,
          lastSetBy: "us", physicalObservation: true,
        });
        await r.recordAudit(
          accountId, "reconcile.flags",
          { messageId: p.messageId, locator: p.nativeLocator, seen: p.desiredSeen },
          { action: "setFlags", locator: p.nativeLocator, seen: !p.desiredSeen },
        );
        if (!matched) {
          log?.info("reconcile_flag_superseded", {
            mailboxId, accountId, messageId: p.messageId, seen: p.desiredSeen,
            reason: "the read-state was pressed again while this STORE was on the wire; what the " +
              "server now holds is recorded and the newer press keeps the row pending, so the next " +
              "cycle writes the person's last word to the server",
          });
        }
      });
    } catch (err) {
      rethrowRefusal(err);
      log?.error("reconcile_flag_uncommitted", {
        mailboxId, accountId, messageId: p.messageId, seen: p.desiredSeen, err,
        reason: "the IMAP STORE succeeded and its bookkeeping did not commit; the row stays " +
          "pending and due, and the server's own flag is adopted on a later cycle",
      });
    }
  }
  return owesMore;
}

/** The same clocks and completion records the visit itself uses. */
export function visitWorkDue(
  adapter: MailboxAdapter,
  id: string,
  now: number,
  mode: BlankRepairMode = "apply",
  folders: ReadonlyMap<string, { uidValidity: string; uidNext: number; messages: number }>,
  junk: string | null,
  trash: string | null,
  metered: boolean,
) {
  if (!ownMailReleaseDone.has(id) || junkLiftDue(id, now) || !invitationDone(id) || (mode !== "off" && !blankSettled(id, mode)))
    return true;
  if (
    junkRestoreDue(id, now) ||
    (metered && now - (refillStateFor(id).lastRunAt ?? -Infinity) >= REFILL_EVERY_MS)
  )
    return true;
  if (junk && (!folders.has(junk) || !junkProved(adapter, junk, folders.get(junk)!))) return true;
  if (trash && (!folders.has(trash) || !trashProved(adapter, trash, folders.get(trash)!))) return true;
  return false;
}
