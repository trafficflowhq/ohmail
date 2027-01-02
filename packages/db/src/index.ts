export { recordAiUse, monthlyAiUses } from "./monthly-ai.js";
export * from "./thread-maintenance.js";
export const DB_VERSION = "0.0.0";

/**
 * The RUNTIME surface of `@trafficflow/db`: the MAIL schema, the change-log primitive, the
 * idempotency primitive and the small shared vocabularies. Nothing here touches `node:fs` or the
 * migrator; migration and provisioning live on `@trafficflow/db/admin`. THE CLOSURE RULE: no
 * module named from this file may reach `schema.js`, `schema-cloud.js`, or anything that imports
 * them — this barrel is inside the desktop engine's import closure, and the engine SHIPS. The
 * intuitive version is wrong in ways that compile: a re-export is a RUNTIME edge however
 * consumers use it, and an unused re-export still keeps the module's bytes. The hosted exports
 * live on `@trafficflow/db/cloud`; the engine build's census runs in the suite.
 */
/* THE MAIL SCHEMA, not the barrel. `./schema.js` re-exports both halves, so exporting it here
 * put every Cloud table into every consumer of this package — including the desktop engine's
 * shipped bundle. Hosted tables live on `@trafficflow/db/cloud`. */
export * from "./schema-mail.js";
export { modelConsentGate, ModelConsentWithdrawn, NeedsActionSenderExcluded, readAiSwitch, readManagedModelConsent, readManagedModelPermission, readModelConsent } from "./model-consent.js";
export { readAccountSettings, readSuggestionGrant, suggestionConsentGate } from "./suggestion-consent.js";
// Action (Needs action, mail 0249): the switch, the Excluded list and one row per letter judged.
export {
  NEEDS_ACTION_ATTEMPTS_MAX, NEEDS_ACTION_EXCLUSIONS_MAX,
  excludeNeedsActionSender, includeNeedsActionSender, turnNeedsActionOff, undoNeedsActionOff,
  readNeedsActionLiftPlaces, closeMovedNeedsActionLifts, unreadNeedsActionTail,
  type NeedsActionOff, type NeedsActionReturned, type NeedsActionLiftPlace,
  addNeedsActionExclusion, claimNeedsActionLetter, keepNeedsActionSignature, unclaimNeedsActionLetter, openNeedsActionLifts, readNeedsActionExclusions,
  readNeedsActionSettings, readNeedsActionSince, recentNeedsActionDomains, recordNeedsActionAnswer, recordNeedsActionSkip,
  putNeedsActionCopy, removeNeedsActionExclusion, reopenNeedsAction, resolveNeedsAction, setNeedsAction, setNeedsActionScreened, readNeedsActionScreenedSince,
  readNeedsActionRepeats, releaseNeedsActionRepeats, NEEDS_ACTION_REPEAT, readStandingNeedsActionLifts,
  type NeedsActionExclusion, type NeedsActionOutcome, type NeedsActionResolved, type NeedsActionSettings,
  type StandingNeedsActionLift,
} from "./needs-action.js";
// The one-time Quarantine→Junk sweep's candidate predicate — one clause the API's preview and
// the worker's pass both count by. A pure predicate over the mail schema, nothing more.
export { junkSweepCandidateWhere, JUNK_SWEEP_SOURCE_PILE, queueJunkSweep, readJunkSweepCommand, clearJunkSweepCommand, retireLegacyJunkSweep, clearLegacyJunkSweepNotice } from "./junk-sweep.js";
// Where a search document's body words came from (mail 0125) — the CHECK's one definition.
export { SEARCH_SOURCES, isSearchSource, type SearchSource } from "./search-sources.js";
export { storeRefusalOf, type StoreRefusal } from "./store-refusal.js";
export { SCREENER_ACT_REFUSALS, isScreenerActRefusal, type ScreenerActRefusal } from "./screener-act-refusal.js";
export {
  SENDER_CHECKS, SENDER_CHECK_BY, isSenderCheck, isSenderCheckBy, type SenderCheckBy, type SenderCheckValue,
} from "./sender-check-values.js";
export { autoReplyByUsWhere } from "./auto-reply-by-us.js";
export { contactOnlyHeldWhere } from "./contact-only-held.js";
export { upgradeContactsToPerson, upsertPersonContacts } from "./contact-source.js";
export {
  consentListBrands, forgetListConsents, LIST_ADDRESS_CHUNK, LIST_ADDRESSES_PER_ACCOUNT_MAX, listBrandsOf, readListAddresses,
  readListAddressesLetIn, listAddressesLetInSql,
} from "./list-addresses.js";
// "Did the person answer this sender" — ONE spelling, read by ohbox-tidy, rule-retro and
// screener-auto. See the module: three copies asked thread membership instead.
export { weAnsweredThisSenderWhere } from "./we-answered.js";
// What a letter gone from the server keeps of its header block, and the store's proof it is gone.
export {
  GONE_LETTER_HEADER_KEYS, WHOLE_BLOCK_HEADER_KEYS, goneLetterHeaders, reduceGoneHeaders, restoreLetterHeaders,
  sameHeaderBlock, setBlockMark,
} from "./gone-letter-headers.js";
export { goneEverywhereWhere } from "./gone-everywhere.js";
// A rule's `match` as SQL keys it, and whether it names a sender: ONE spelling for every reader.
/** Who a rule or a removed rule already decides about: the review and the silent acceptance agree on it. */
export { knownOrDecidedCorrespondents } from "./person-decided.js";
export {
  ruleMatchKeySql, ruleNamesSenderSql, ruleSetNamesSenderSql, ruleCanNameDomainSql, sharedProviderAllowRefusal, SHARED_PROVIDER_DOMAINS, SharedProviderDomainError,
} from "./rule-match-sql.js";
export {
  readDrainCursor, writeDrainCursor, UNSUB_DRAIN_PASS, type DrainCursor,
} from "./unsubscribe-drain-cursor.js";
export { automaticAnswerWhere, invitationWithoutEventWhere, itipReplyHeaderWhere } from "./calendar-facts.js";

// The ONE spelling of every predicate over `folder_state`'s pending set — `dueNow` for the
// reconciler's queue, and the strip's `due`/`deferred` split for the DTO. Both sites import from
// here so the two can only disagree in the ways that module names out loud; see its header for
// why they are composed rather than shared as one query. Reaches `schema-mail.js` alone.
export {
  dueNow, deferredUntilLater, ourOutstandingFiling, outstandingFilingsOf, OUTSTANDING_FILING_WHERE,
  filingDue, filingDeferred, filingStuck, filingWaiting, FILING_STUCK_MS, FILING_STUCK_ATTEMPTS,
  FILING_REFUSAL_CLASSES, isFilingRefusalClass, type FilingRefusalClass,
} from "./folder-state-pending.js";

// The ONE spelling of the worker's doorbell for a FILING decision, throttled in the update's own
// predicate exactly as the pull verb's is. Both the message door and the Screener's verdict ring
// it, and neither may grow a second answer to how often. Reaches `schema-mail.js` alone.
export { ringFilingDoorbell, FILING_DOORBELL_MIN_GAP_MS } from "./filing-doorbell.js";
export { lockAccountMailboxes, mailboxRowsInIdOrder } from "./mailbox-row-order.js";

// The ONE spelling of the read-state intent — see the module header for why it lives here
// (both the services and the worker write it, and the worker may not import services at
// runtime). Reaches `schema-mail.js` alone, so the closure rule above holds.
export { upsertDesiredSeen, upsertDesiredSeenMany } from "./flag-intent.js";
// The reconcile polls' account bound (mail 0181): each queue read at its own account. Reaches
// `schema-mail.js` alone.
export { folderQueueOf, flagQueueOf } from "./reconcile-queue.js";
export { accountOfMessage, accountOfMailbox, accountOfUser } from "./parent-account.js";
export {
  PASS_NAMES, isPassName, UnknownPassName, NO_MARKS, accountPass, mailboxPass, onPass, passMark, passDone, proposed,
  cursorBehind, readPassProgress, writePassProgress, updatePassProgress, markPassDone, requestPass,
  type PassName, type PassKey, type PassMarks, type PassWrite,
} from "./pass-progress.js";
// The one door to `message_invitations` (mail 0204): an invitation's identity and the answer on it.
export {
  INVITATION_UID_MAX_BYTES, INVITATION_RECURRENCE_ID_MAX_BYTES, INVITATION_ADDRESS_MAX_CHARS, sameAddress,
  writeInvitation, recordInvitationAnswer, invitationStanding, putInvitationCopy, invitationFieldOf, invitationCalendarId,
  type InvitationWrite, type InvitationAnswerRecord, type InvitationStandingAsk, type InvitationCopyOf,
} from "./message-invitations.js";
export {
  invitationBackfillPage, settleInvitationBackfill, type InvitationCandidate, type InvitationBackfillPage,
} from "./invitation-backfill.js";
export {
  PRESS_AGED_MS, PRESS_AGE_MAX_MS, clampPressInstant, decisionInstant, placementDecidedAfter, pressIsAged,
  readDecidedAfter, tagAssignedAfter, triageDecidedAfter,
} from "./press-floor.js";

// The ONE spelling of "record a learning signal, bump the graduation counter" — same argument as
// the line above, moved for 0.14.1 (0.14.1): the organizer's request drain applies a
// reader's screener decision, which records a learning signal, and the worker may not import
// `@trafficflow/services` at runtime. `LearningService.recordOn` is now a thin wrapper over this.
export {
  recordLearningSignal, patternKeyFor, parsePatternKey,
  GRADUATION_THRESHOLD, DEMOTION_THRESHOLD,
  // The override: one predicate, one effect after the commit, one action-id shape.
  recordRouteOverride, demoteRoute, routeOverrideActionId, senderPatternFromAddress,
  OVERRIDE_DEMOTION_THRESHOLD, OVERRIDE_WINDOW_MS,
  // The one read of a graduation, the lifetime verdict, and a person's end of every place.
  routeIsLearned, graduationVerdict, clearGraduation, endGraduationOfRule,
  type LearningKind, type LearningLabel, type LearningSignalInput,
  type ParsedPattern, type RouteOverrideInput, type RouteOverrideOutcome,
  type SenderPattern,
} from "./learning-signal.js";

// The erasure fence's READ primitive — same argument again, one level down: the drain's applied
// decision stamps `account_settings.screening_baseline_at`, an `account_settings` writer, and
// every such writer fences first. `packages/services/src/erasure-fence.ts#fenceErasedAccount` now
// calls this and converts the answer to a `ServiceError`.
export {
  readAccountErasedAt, readMailboxErasedAt, fenceErased, fenceErasedMailbox, fencedAccountWrite,
  markFenced, fencedAccountOf, inTransactionHandle,
  AccountErasedError, MailboxErasedError, unlessErased, type FenceScope,
} from "./erasure-fence.js";
// The pooled handle's one-flight read transaction, asked by the search's session (`read-flight.ts`).
export { readFlightOf, ReadDeadlineError } from "./read-flight.js";
// The account's binding on a handle: the two types and the one function that mints them (`bound.ts`).
export {
  bindDb, doorKeyDb, isCredentialKey, rebindTx, carryBinding, bindingOf, poolKeyOf, assertBinding, refuseBound, onServerPool,
  BindingRefusedError, BindingFailedError, BINDING_KEY_MAX,
  type AccountBound, type NothingBound, type NoBinding, type Unbranded, type BindTo, type Binding,
} from "./bound.js";
// A device store's deleted bytes handed back; a server pool is sent nothing (`reclaim-space.ts`).
export { reclaimSpace, type ReclaimedTable } from "./reclaim-space.js";
export {
  DRAFT_FILE_KEEP_MS, DRAFT_FILE_PIECE_BYTES, DRAFT_FILE_UNFINISHED_MS, draftFileEnded, draftFilePiecePath, draftFilePieces,
  draftFileToEnd, DRAFT_FILE_UNDO_MS, endDraftFiles, keepDraftFiles, livingDraftFileIds, parkDraftFiles, takeParkedDraftFiles, type DraftFilePieces,
} from "./draft-files.js";
export { sweepDraftFiles } from "./draft-files-sweep.js";
// The relations an account's index-driven reads name, as a shape, and the tables' answer: all a store
// without the row lock reads (`account-rows.ts`). The views' answer and the catalog read that picks
// between the two are the hosted database's, on `@trafficflow/db/cloud`: never exported here, where
// a device's engine would load a statement only Postgres accepts.
export { ACCOUNT_TABLES, type AccountRelations } from "./account-rows.js";

// THE SCREENER DECISION'S APPLY — the reason for all three exports above it, and the biggest
// single move: `ScreenerService.applyDecision`'s whole transactional core, reachable by the
// organizer's request drain (0.14.1). See the module's own header for what stayed in
// `packages/services` and why (the physical IMAP move, the unsubscribe courtesy, the HTTP
// idempotency replay — none of them belong at this layer, and the DECIDE INPUT VALIDATION stays in
// services too, because it needs `@trafficflow/core`'s `effectForDestination`).
export {
  SCREENER_FOLDER, DECIDABLE_FOLDERS, DECISION_BATCH_MAX, admitsDestination, domainOf,
  heldRowById, heldRowsForSender, heldRowsForDomain, rerouteOwnHeldBag, rerouteUnconfirmedHeld, rerouteAdvisedLetter, heldRowMovesOnPress,
  applyScreenerDecision, validateRequestPayload, parseDecisionScope, confirmedScreenerRows, PassMayNotAdmitError, readListClaimsFiledAlone,
  screeningInvitation, advisedLetterAdmits, automaticFilingAdmits, fileImpersonationLetters, impersonationReturnedSenders, impersonationFiledRowById, notSpamStampSql, IMPERSONATION_FILING_FOLDER, IMPERSONATION_FILING_IDS_MAX,
  type AppliedScreenerRow, type ApplyScreenerDecisionInput, type ApplyScreenerDecisionResult,
  type HeldElsewhereMailbox, type ImpersonationFilingResult, type UnconfirmedRerouteResult, type ValidatedRequestPayload,
} from "./screener-apply.js";

// `organizer_requests` — the reader's own bookkeeping. See the module's own header for why it is
// here: the worker's reader cycle writes these rows every poll and may not import services.
export {
  REQUEST_STATES, TERMINAL_REQUEST_STATES, REFUSAL_VISIBLE_FOR_MS, insertOrganizerRequest, insertOrganizerRequestSet, listPendingRequests,
  listSentRequests, listPressLegs, listOutstandingForAccount, markRequestsSent, markRequestsApplied,
  markRequestsExpired, markRequestsRefused, listStaleSentRequests, mailboxRowsHeld, listExpiredRuleLegs, listUnfinishedRuleLegs,
  listProfileRequestsNaming, PROFILE_REQUESTS_READ_MAX, listRequestsForSurface, WAITING_REQUESTS_READ_MAX,
  type RequestState, type OrganizerRequestRow, type OutstandingMatch,
} from "./organizer-requests.js";
// Which rules the act on suggestions wrote — the Rules pane's own group, from one reading.
export {
  SCREENER_ACT_TRIGGER_PREFIX, rulesTheActWrote, type ActRuleFacts,
} from "./rule-decided-by.js";
// The 0.25.9 repair of a person's press that left a Screener rule inferred (run once per store).
export {
  planInferredPressRepair, applyInferredPressRepair, type InferredPressPlan, type InferredPressRepairResult,
} from "./inferred-press-repair.js";
// Why a message stayed when its sender's rule moved the rest — the sender sheet's split.
export { whyTheyStayed, WHY_STAYED_IDS_MAX, type StayedWhy } from "./why-stayed.js";

/* NO REQUEST-KEY EXPORTS HERE, and the absence replaces a module that used to exist.
 *
 * The signing key for a reader's decision is DERIVED from the mailbox password at use and never
 * stored, so there is nothing in this package to read, mint, rotate or clear. It lives beside the
 * signature it feeds: `deriveRequestKey` in
 * `@trafficflow/core/adapters/organizer-lease`. */

// The ONE spelling of "a stand-down closes the appointments it can no longer keep" — same
// argument as the line above, four call sites (the sidecar's lease gate and its launch catch-up,
// the worker's gate, the reconcile cron), and the worker may not import services at runtime.
// Reaches `schema-mail.js`, `change-log.js` and `mailbox-errors.js` alone.
export {
  closeStoodDownAppointments, STAND_DOWN_SEND_SENTENCES,
  // The RELEASE's sentence (0.14.1). The same close with the same precondition — a release
  // leaves a reader — and a different sentence, because a release hands the mailbox to nobody
  // while keeping everything: "schedule it again where the mailbox is organized now" would name a
  // place that does not exist. Passed as `StandDownSendsInput.sentence`; see that field for why it
  // is a parameter rather than a fourth `MailboxDisabledReason` member.
  RELEASED_ORGANIZER_SEND_SENTENCE,
  // The REMOVAL arm of the same module. A user removing a mailbox orphans its appointments in
  // exactly the way a stand-down does, and the close was refused for it by construction — the
  // stand-down's precondition reads a null `disabled_reason` as "not my event" — so a removal
  // left a pending appointment that would never be delivered and never reported as failed.
  // Reached from `MailboxService.delete` alone; see that method for why it is in its transaction.
  closeRemovedMailboxAppointments, REMOVED_MAILBOX_SEND_SENTENCE,
  type StandDownSendsInput, type StandDownSendsResult, type RemovedMailboxSendsInput,
} from "./stand-down-sends.js";

// The ONE spelling of "somebody else organizes this mailbox" — the worker may not import services
// at runtime, the sidecar's gate and the hosted gate both write the holder columns, and eleven
// service write doors share one refusal. Reaches `schema-mail.js`, `change-log.js` and
// `mailbox-errors.js` alone — the third for `standDownMemory`, which composes the same closed set
// `disabled_reason` carries; `mailbox-errors.js` is a LEAF, so it widens the graph by one file
// and nothing behind it. What checks this, precisely, because the obvious answer is wrong: NOT
// `desktop-engine-closure.test.ts` — that walker starts at `@trafficflow/db/journal` and never
// reaches this module (measured: a planted `schema-cloud.js` import leaves its tests green). What
// does is `publish-desktop.mjs`'s bundle pass, which walks the engine's real closure and refuses
// any input outside the published payload.
export {
  assertOrganizerRole, assertAccountOrganizes, readOrganizerRole, organizerDisplayName,
  OrganizedElsewhereError, OrganizerFoldersUnavailableError, MailboxNotFoundError,
  // The ONE spelling of "this row remembers standing down, and to whom". Three desktop readers
  // asked it of `disabled_reason`, which the mailbox-removal design left with no writer, so all three answered
  // NULL and nothing failed. See the function.
  standDownMemory,
  ORGANIZER_ROLES, ORGANIZER_KINDS, ORGANIZER_STATES, ORGANIZED_BY_NAME_MAX,
  isOrganizerRole, isOrganizerKind, isOrganizerState,
  // Mail 0104 — the VERB a press asked for, the third closed set on `mailboxes`.
  ORGANIZER_INTENTS, isOrganizerIntent,
  // Mail 0088/0089, 0.14.1 — the fifth holder column and whether a reader's decision may become a
  // request at all. Mail 0094 adds the three capabilities beside `requests`: an organizer names
  // each family of request it has an applier for, so a reader is refused at its own door rather
  // than queueing a record the holder will never take.
  CAPABILITY_REQUESTS, CAPABILITY_MOVES, CAPABILITY_RULES, CAPABILITY_PROFILE, CAPABILITY_FOLDER_MOVES,
  capabilitiesColumn, hasCapability, readRequestEligibility, decisionCanBeApplied,
  fanOutPlace, writesHere, accountWritesHere, mailboxTakesPressSql, readMailboxesTakingAPress,
  type OrganizerRole, type OrganizerKind, type OrganizerState, type OrganizerIntent,
  type OrganizedBy, type OrganizerRoleRow, type RequestEligibility, type RequestRefusalReason,
} from "./organizer-role.js";
// Mail 0135 — the resume of a mailbox the wall released, one statement for the worker's roster and
// the API's reopening door. Reaches `schema-mail.js` alone.
export { parkedResumeWhere, parkedResumeSet } from "./organizer-park.js";

/* The junk rescue's two states (`junk_rescues`) — one constant, narrowed at the write door and
   spelled out by the CHECK on both stores. Reaches nothing. */
export { JUNK_RESCUE_STATUSES, isJunkRescueStatus, type JunkRescueStatus } from "./junk-rescue-status.js";

/* Where a move into a person's own folder may go: the move's door and the organizer's drain ask the
   same check, each against its own store. The exclusion rule is core's, handed in. */
export {
  resolveFolderDestination, type FolderDestination, type FolderDestinationRefusal, type FolderExclusionRule,
} from "./folder-destination.js";

/* Mail 0094 — the appliers for the request kinds that are not a Screener decision. Same shape and
   same reason as `screener-apply.js` beside it: ONE transactional core, reached from the
   organizer's own door and from the request drain, so the two cannot drift into two answers about
   one action. Reaches `schema-mail.js` and `change-log.js` alone. */
export {
  MOVE_DESTINATIONS, MOVE_DEDUP_KEY_MAX, validateMovePayload, applyMessageMove,
  /* The same wire format read from the other end: a host that has lost the lease hands its
     pending local moves to the install that holds the mailbox now. */
  STAND_DOWN_EXPORT_MAX, exportPendingMovesOnStandDown, type StandDownExport,
  PROFILE_SIGNATURE_MAX, TRAVELLING_SIGNATURE_HTML_MAX_BYTES, TRAVELLING_OHBOX_BAR_MAX_BYTES,
  /* The away responder's member set as THIS package spells it — a second literal, tolerated only
     because db may not import core. Surfaced so the guards that hold the two spellings equal can
     read it from outside this package: `away-piles-one-validator.test.ts` generates its cases
     from this one, because a suite that enumerates the list under test cannot see that list
     shrink. Not for narrowing anything — `validateProfileUpdatePayload` is the door. */
  AWAY_PILES,
  validateProfileUpdatePayload, applyProfileUpdate,
  RULE_TERM_MAX, RULE_MATCH_MAX, RULE_PRIORITY_MAX, validateRulePayload, ruleCreatePayload, applyRuleRequest, settleReaderRuleRows,
  reconcileRuleCreate, pressSettled, settlePressesLeavingMailbox, createPressKeysSince, createPressesSince, type RuleCreateOutcome, type PressLeg, type ReaderSettleSkip,
  type LeavingSettle,
  type ValidatedMovePayload, type MoveRefusal,
  FOLDER_MOVE_NAME_MAX, type ValidatedFolderMovePayload, type InventoryFolder,
  folderMoveNameError, validateFolderMovePayload, type FolderMoveNameError,
  type ApplyMessageMoveInput, type ApplyMessageMoveResult,
  type ValidatedProfileUpdate, type ProfileAwayUpdate, type ProfileScreeningUpdate,
  type ApplyProfileUpdateInput, type ApplyProfileUpdateResult,
  type RuleKey, type RuleRefusal, type ValidatedRuleRequest,
  type ValidatedRuleCreate, type ValidatedRuleUpdate, type ValidatedRuleDelete,
  type ApplyRuleRequestInput, type ApplyRuleRequestResult,
  RESTORABLE_PROVENANCE, restoredProvenanceSql,
} from "./request-apply.js";
// The rules a person removed (mail 0178), recorded on the caller's transaction. Reaches `schema-mail.js` alone.
export {
  RULE_REMOVAL_KEY_MAX_BYTES, RULE_REMOVAL_MAX_AGE_MS, ruleRemovalKey, recordRuleRemovals, readRuleRemovals, clearRuleRemovals,
  type RuleRemoval, type RuleRemovalKeyParts,
} from "./rule-removals.js";
// What a person stated for every install of a mailbox (mail 0210): the row's pairs, a press, and a found copy
// taken in. Reaches `schema-mail.js` and the change log alone.
export {
  readPreferences, statePreference, adoptPreferences, type HeldPreferences, type StoredPreferences,
} from "./preferences.js";
export {
  convergeRuleKey, writeRuleUnderKey, lockAccountRuleKeys, deleteRulesById, deleteUntouchedThreadAdmissionRule,
  keptProvenance, endOwedWalk,
  isRefileRun, owesWholeWalk, pendingRefileFrom, refileOwed, isParkedFence, PARKED_FENCE_PREFIX,
  type ConvergedKey, type FoundRule, type KeyWriteResult, type RefileState, type RuleRowWrite,
} from "./rule-key.js";

export {
  allocateSeq, allocateSeqRange, recordChange, recordChanges, recordRuleDelta, ruleDelta, minRetainedSeq, prunedThroughSeq, seqBounds,
  recordMailboxRemoved, recordMailboxProfileChange, lockSettingsStamp, moveSettingsStamp,
  CHANGE_LOG_CHANNEL, signalMailWorker, changeWakePayload, parseChangeWake,
  // The guard that refuses a bare `PgDatabase` where a transaction handle is required. It lives
  // beside `LedgerTx` because that is the type it enforces at runtime; it used to reach callers
  // through the hosted barrel, which put a mail-side guard behind a hosted import.
  NotInTransactionError, assertLedgerTx,
  // The calendar's kinds and its one delta door: words and a door, no table of the calendar's.
  CALENDAR_RECORD_KINDS, isCalendarRecordKind, calendarDelta, recordCalendarChanges,
  CALENDAR_CHANGES_PER_TRANSACTION, CalendarChangeRefused, type CalendarChange,
  type Tx, type LedgerTx, type EntityType, type ChangeInput, type SeqBounds,
  type MailboxMustBeLive,
} from "./change-log.js";

export { expireRoutingApprovalsBatch, ROUTING_EXPIRY_BATCH } from "./routing-approval-expiry.js";

/* Retention's MAIL half (mail 0122), in both stores' dialects: the local engine runs it on its own
   store. The hosted rest (`auth_events`, the account rotation) stays on `@trafficflow/db/cloud`. */
export {
  changeLogHorizon, pruneChangeLogForAccount, pruneAuditLog,
  CHANGE_LOG_RETENTION_GRACE_MS, CHANGE_LOG_HOLDBACK_LIVE_MS, AUDIT_LOG_RETENTION_MS,
  RETENTION_DELETE_BATCH, type ChangeLogPruneResult,
} from "./change-log-retention.js";
export {
  claimIdempotencyKey, readIdempotencyKey, pruneIdempotencyKeys, eraseIdempotentResponses,
  settleIdempotencyKey, releasePendingIdempotencyKey,
  MAILBOX_RECEIPT_HASH_PREFIX, retireMailboxCreateReceipt,
  idempotencyExpiry, IDEMPOTENCY_TTL_MS, IDEMPOTENCY_PENDING_STATUS, IDEMPOTENCY_PENDING_BODY,
  type IdempotencyClaimInput,
} from "./idempotency.js";
// Erasing ohmail's copy of ONE mailbox, in bounded steps — the request's stamp and the worker
// pass's step, one module so the table walk has one spelling. Mail schema and change log only.
export {
  ERASE_BATCH, stampMailboxErasure, prepareMailboxErasure, sweepMailboxStep, sweepMailboxData, eraseOwedMailbox,
  erasureRemaining, clearErasedSignatures, clearErasedSettingsHashes, repairFinishedMailboxErasure,
  type MailboxErasureStamp, type MailboxSweepStep, type MailboxSweepResult, type OwedErasureRun,
} from "./mailbox-erasure.js";
export { unavailableDraftQuoteSources, withoutErasedDraftHistory } from "./erased-draft-history.js";
export { rowsAffected, checkBackgroundWrite, backgroundWriteStats } from "./rows-affected.js";
// Observability and the hosted adapters USED to be re-exported here. They are runtime surface
// — no `node:fs`, no migrator — so `/admin` was never the right home for them, and the worker
// (which may import core + db only) still reaches them without `@trafficflow/services`. They
// live on `@trafficflow/db/cloud`, which the worker imports directly: the reason they moved is
// not layering but SHIPPING — see the header of `cloud.ts`.

/**
 * The stored-body byte accounting over `account_storage` (mail 0062) — the counter every body
 * writer moves in its own transaction, and the reserve `DrizzleRepo.insertMessageBody` gates
 * the managed storage cap on. Mail schema only; the LIMIT itself comes from the entitlements
 * port, and the at-cap roster is a composed reader the host supplies.
 */
export {
  bodyBytesOf, storageUsageOf, reserveBodyBytes, releaseBodyBytes, applyBodyBytesDelta,
  // The rolling window (ratified 2026-08-21): at cap the OLDEST stored bodies husk so new mail
  // keeps landing. The worker's background trim and the ingest fallback share these.
  evictOldestBodies, reserveBodyBytesEvicting,
  EVICT_HIGH_WATER_RATIO, EVICT_LOW_WATER_RATIO, EVICT_BATCH_BODIES, EVICT_INLINE_MAX_BODIES,
  type EvictionResult,
  recomputeAccountStorage, lockAccountStorage, type AccountRecount,
  // The worker's batched ingest: the counter's facts under its lock, and the window replayed for a run.
  lockStorageCounter, oldestStoredBodies, replayReserveEvicting, type StorageCounter, type WindowBody, type WindowLetter, type WindowReplay,
  // Mail 0166: a letter withheld for space on arrival joins the count the trim and the erase keep;
  // a letter the refill gave its text back leaves it.
  recordWithheldForSpace, recordRefilledForSpace,
  // The person's own read of the counter row (`GET /account/access`).
  storageFactsOf, storageEmptyingNow, type StorageFacts,
} from "./storage.js";

/** One definition of "transaction pooler", shared by every host that must refuse one. */
export { transactionPoolerReason, sessionUrlRejection } from "./session-url.js";
/** And one definition of "unusable as the serverless runtime connection". */
export { runtimeUrlReason, providerFamily } from "./session-url.js";



// The IMAP admission counter used to be re-exported here, on the argument that it is neither
// billing nor identity and that both the API and the worker can reach it without
// `@trafficflow/services`. That argument is about LAYERING and the constraint here is SHIPPING:
// the counter's table is a per-address attempt log, which the Cloud journal creates and the mail
// journal does not, so the module cannot be pointed at `schema-mail.js` and cannot stay on this barrel.
// It lives on `@trafficflow/db/cloud`.

/**
 * The ledger-source VOCABULARY — pure string construction, on the root barrel because its
 * CALLERS are mail-half code that also ships in the desktop engine: the ingest pipeline labels a
 * classification, the Screener labels a suggestion, the drafting path labels a draft, the HTTP
 * edge brands a client-supplied key. `@trafficflow/db/cloud` re-exports the same names for the
 * code that reads and writes the ledger itself. See `ledger-source.ts` for why it is a leaf.
 */
export {
  clientIdempotencyKey, ledgerSources,
  // The metered REASONS, and no price: what an action costs is the entitlements program's answer,
  // asked through `ActionPricing` (on the entitlements port below).
  WEIGHTED_DEBIT_REASONS,
  classifyLedgerSource, screenerLedgerSource,
  // THE SPEND TERMS AND THE ONE SOURCE COMPOSER. The call sites name an action and build a BARE
  // attempt key; whoever answers composes `<namespace>:<key>` through `sourceFor` and nowhere
  // else. `assertAttemptKey` is what refuses a key that is already a source.
  SPEND_ACTIONS, DRAFT_RETRY_WINDOW_MS, ATTEMPT_KEY_MAX, sourceFor, assertAttemptKey, isSpendAction,
  classifyAttemptKey, screenerAttemptKey, needsActionAttemptKey, draftAttemptKey, draftFromTextAttemptKey, workflowAttemptKey,
  // The exclusive claim's TTL. The claim is the entitlements program's; this is the CEILING the
  // organizer's classifier timeout has to fit under, and that timeout is open code.
  AI_CLAIM_TTL_MS,
  type IdempotencyKey, type WeightedDebitReason,
} from "./ledger-source.js";

/**
 * The AI spend gate's PORT — the question, never the answer. The gate is whoever operates the
 * service, reached over HTTP; the code that CALLS it is shared — the ingest pipeline, the
 * Screener and the drafting path are the same modules in a hosted deployment that meters AI and
 * in a local install with nobody to ask, so they must be able to say "I may be handed a gate"
 * without depending on the half that answers. Nothing here constructs a gate and nothing has a
 * default: a deployment that supplies none supplies none, and every caller treats that as "skip
 * the AI" rather than "proceed unmetered" — what keeps no-cost-without-revenue structural.
 */
export type {
  AiCreditGate, AiSpendOutcome, AiRefusalReason, EntitlementReason,
} from "./ai-gate-port.js";
/** The refusal vocabulary as VALUES, for the code that validates a word off the wire. */
export {
  AI_REFUSAL_REASONS, ENTITLEMENT_REASONS, isAiRefusalReason,
} from "./ai-gate-port.js";

/** One definition of the `mailboxes.error_code` taxonomy, for the worker and the API. */
export { MAILBOX_ERROR_CODES, isMailboxErrorCode, type MailboxErrorCode } from "./mailbox-errors.js";
// Exported because construction sites live outside this package too (`leader-lock.ts`), and
// every one of them must pass `onNotice` or postgres.js writes raw notice objects to the drain.
export {
  onNotice, setNoticeSink, noticeSinkInstalled, noticeSinkFor,
  type NoticeSink, type PgNoticeFacts, type NoticeLogger,
} from "./notices.js";
export {
  MAILBOX_DISABLED_REASONS, isMailboxDisabledReason, type MailboxDisabledReason,
} from "./mailbox-errors.js";
export {
  MAILBOX_SYNC_BLOCK_REASONS, isMailboxSyncBlockReason, type MailboxSyncBlockReason,
} from "./mailbox-errors.js";
/** Mail 0063's closed set for `mailboxes.smtp_size_probe_code`, beside the column it constrains. */
export {
  SMTP_SIZE_PROBE_CODES, isSmtpSizeProbeCode, type SmtpSizeProbeCode,
} from "./mailbox-errors.js";

/**
 * WHICH CLOSED SETS MAY BE A CHECK ON A DEVICE, and the write door for the ones that may not.
 *
 * SQLite has no `ALTER … DROP CONSTRAINT`, so a set the server widens that way cannot be widened
 * on a device store at all once its baseline has shipped. Those sets carry no CHECK there and are
 * refused at the write door instead; `closed-set-parity.test.ts` holds both halves to the pg
 * journal's own history. Reaches `mailbox-errors.js` and `organizer-role.js` alone.
 */
export {
  CLOSED_SETS, closedSet, closedSetValue, organizerKindColumn, ClosedSetViolation,
  type ClosedSet, type ClosedSetClass,
} from "./closed-sets.js";

/**
 * The closed set `mailboxes.error_detail` may hold, and the evidence sets it is built from. Here
 * rather than in the worker because BOTH ends need it: the worker's write door and the admin
 * projection's read-side membership test, which lives two packages away.
 */
export {
  MAILBOX_ERROR_DETAIL_MAX, MAILBOX_ERROR_DETAIL_TOKENS, isSafeMailboxErrorDetail,
  CONNECT_ERRNOS, SERVER_UNAVAILABLE_CODES, SERVER_UNAVAILABLE_RESPONSE_CODES,
  OAUTH_ERROR_DETAIL_CODES, TIMEOUT_ERRNOS, STORAGE_SQLSTATES, CERT_CODES, SQLSTATE_DETAILS,
} from "./mailbox-error-detail.js";

/** The staff-visible free-text channels: one closed set each, a write door and a read-side word. */
export {
  STAFF_CHANNELS, STAFF_CHANNEL_OTHER, AUDIT_LOG_ACTIONS, API_HEALTH_ERROR_CODES,
  DB_ACQUIRE_TIMEOUT_CODE, DB_CONNECTION_CAP_CODE, isAuditLogAction, isApiHealthErrorCode, auditAction,
  staffChannel, staffChannelValue, staffChannelWord, StaffChannelViolation, type StaffChannel,
} from "./staff-channels.js";

/**
 * ONE definition of the row a bought Screener suggestion is stored as — the provenance that marks
 * it, the status that keeps it inert, and the per-message transaction that writes it.
 *
 * On the ROOT barrel, and it belongs there for the reason the ledger-source vocabulary does: its
 * callers straddle the deployment. The user-pressed purchase lives in `@trafficflow/services`;
 * the always-on pass that buys for incoming held senders lives in the worker, which may import
 * core and db and nothing else from the workspace. It reaches `schema-mail.js` alone, so it is
 * inside this barrel's closure rule.
 */
export {
  storeScreenerSuggestion, refreshReturnedAdvice,
  // The SENDER identity of a suggestion — the automatic path's entitlement, and the read that
  // shows a sender's advice whichever of their messages it was bought about. Same barrel and the
  // same closure rule: these name `messages` and `routing_decisions` and nothing else.
  screenerSuggestedSenderExists, screenerSuggestionsBySender, hasScreenerSuggestionForSender, pendingFilingSuggestions,
  automaticThreadAdmissionRule, pendingAdviceAfterThreadAdmission,
  screenerSuggestionExhausted, screenerSuggestionRetryDue,
  recordScreenerSuggestionRetry, clearScreenerSuggestionRetries,
  SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_STATUS, SCREENER_SUGGESTION_FAILED,
  SCREENER_LEARNED_SUGGESTION_STATUS,
  SCREENER_REVIEW_STATUS, hasScreenerReview, lettersModelCalledSpam,
  ADVISORY_HOLD_REASONS, hasAdvisoryHoldReason, hasScreenerReason, encodeScreenerAdvice, readScreenerAdvice, type ScreenerAdviceSnapshot,
  type ScreenerSuggestionRow, type StoredSenderSuggestion,
} from "./screener-suggestion.js";

/**
 * THE CUTLINE AS SQL — one implementation of "is this sender still worth a decision", shared by
 * `GET /consent`'s counts, `GET /screener`'s list and the auto-suggest candidate set. Here rather
 * than in `services` because the worker's pass is one of the three readers and cannot import it;
 * it names `messages` and `folder_state`, which is this barrel's closure test. Every construct in
 * it is store-neutral — the phone runs the same engine on the device store.
 */
export {
  resolveCutline, cutlineArms, perMailboxSql, senderIsActiveSql, activeSenderKeysSql, heldSenderKeysSql, activeSenderMessageSql, senderIsDecidedSql, askedAgainSql, releaseMoves, senderIsOwnSql, senderScreenedOutByPersonSql, activeSenderExpr, anyOf,
  senderHasHeldClaimSql, heldClaimKeysSql, heldClaimInsideSql, heldForIdentitySql, notHeldForIdentitySql, heldUnconfirmedOnlySql, heldArrivedInsideSql, senderHasHeldArrivalSql, heldClaimWaitsSql, personSkipSql, senderHasPersonConsentSql,
  CUTLINE_PERSON_WRITTEN_PROVENANCE,
  mailboxCountsAsOwn, mailboxCountsAsOwnSql, notGoneSql,
  heldSortKey,
  cutlineInstant,
  CUTLINE_PRESENTED_FOLDERS, CUTLINE_ACTIVITY_FOLDERS, CUTLINE_SPAM_FOLDER, CUTLINE_DEFAULT_DORMANCY_DAYS, CUTLINE_ALLOW_DESTINATIONS,
  CUTLINE_DECIDED_DESTINATIONS, CUTLINE_GATE_FOLDER, destinationIsDecision, destinationIsDecisionSql,
  type CutlineFacts, type CutlineSet, type ResolvedCutline,
} from "./screener-cutline.js";

/** The account's own addresses, read whole for the router's gate, and the one-time release of own mail it filed there. */
export {
  readOwnAddresses, readHistoricalOwnAddresses, readGoneMailboxIds, ruleKeyIsOwnAddress, releaseOwnMailAtGate, OWN_MAIL_RELEASE_BATCH, notFailedAuthSql,
  messageInResolvedSentSql, OwnAddressesPerPass, type OwnMailboxRow,
} from "./own-mail.js";
/** The letters in the provider's Junk that a person's own rule may bring out. */
export {
  junkLettersOfNamedSenders, confirmLetterSender, letterAtJunk, lettersToPlace, JUNK_LIFT_MAX, type JunkCoordinate, type JunkLetterScope,
} from "./junk-allowed.js";

/** The gate's authentication verdicts, this package's pinned copy of core's (`screening-verdicts.ts`). */
export { GATE_SCREENING_AUTH_VERDICTS, storedAuthScreens, authScreensSql, unconfirmedSql } from "./screening-verdicts.js";

/**
 * The portable profile's import markers — the found-document record the organizer writes and
 * the user-answer record that releases its hold. Same barrel and the same closure rule as the
 * screener-suggestion block above, for the same straddle: the answer side is called from
 * `@trafficflow/services`, the organizer side runs in the worker (core + db and nothing else),
 * and the module reaches `schema-mail.js` alone.
 */
export {
  PROFILE_FOUND_AUDIT_ACTION, PROFILE_IMPORT_RESOLVED_AUDIT_ACTION, PROFILE_WRITTEN_AUDIT_ACTION,
  recordProfileWrite, profileWritesRecorded, newestOwnProfileWriteBefore, newestProfileImport,
  PROFILE_COPY_AUDIT_ACTION, PROFILE_COPY_RENEW_MS, latestProfileCopy, recordProfileCopy, type ProfileCopyState,
  latestProfileFoundMarker, profileImportResolutionExists, profileImportWriteReleased, PROFILE_ANSWER_CONTENT_MARGIN_MS,
  profileImportResolutionSince, recordProfileImportResolution, profileImportResult,
  type ProfileFoundMarker, type ProfileImportDecision, type ProfileImportResult, type ProfileImportSubject,
} from "./organizer-profile-import.js";
/* A press the request could not finish, handed to the organizer — one interface, see the module. */
export {
  IMPORT_ASK_REFUSALS, PROFILE_IMPORT_ASK_SIGNATURE_AUDIT_ACTION, PROFILE_IMPORT_ASK_TTL_MS, askStands, importAskSignature,
  isImportAskRefusal, orphanedSettingsHashRows, readImportAsk, recordImportAsk, recordImportAskSignature, resolveImportAsk,
  settingsHashRows, type ImportAskRefusal, type ImportAskRow,
} from "./profile-import-ask.js";

/**
 * THE ENTITLEMENTS PORT — what a host may be handed to answer "may this account use the service,
 * and within what limits", and nothing that answers it.
 *
 * Here for the reason {@link AiCreditGate} is here one block up: the route table is compiled by
 * every host, and a host with no entitlements program declares itself UNMETERED rather than
 * leaving the member absent. The two implementations live on `@trafficflow/db/cloud` with the
 * tables and the network capability they need.
 */
export {
  UNMETERED, UNMETERED_ACCESS, accessOf, isMetered, isSpendMetered,
  parkedAccountsOf, PARKED_READ_CONCURRENCY, type ParkedAccountsReader,
  inPlaneRounds, ParkedReadUnfinished, type PlaneReadBound,
  UNPRICED, pricingOf, type ActionPricing, type ActionPrices, type AiPricingMarker,
  type EntitlementsPort, type EntitlementsComposition,
  type SpendPort, type SpendComposition, type SpendMeta, type AccessPort,
  type AccessVerdict, type AccessLimits, type AccessRefusal, type AccessReadOpts,
  type AccessLifecycle, type AccessLifecycleState, type AccessClosedReason, type AccessTrial,
  PLAN_HINT_PLANS, PLAN_HINT_INTERVALS, planHintOf, manageAddonOf, type PlanHint,
  LARGEST_PLAN_STORAGE_BYTES, storageUpgradeOf, type StorageUpgrade, type TrialStorageCarry,
  type StorageNeed, type StorageOffer, type StorageOfferPlan, type StoragePlanName, type StorageTold,
  type SpendOutcome, type SpendAction, type SpendRelease, type ReleaseOutcome,
  type ReleaseReceipt, type UsageReceipt, type RefundObligation, type RefundObligationPort,
  type RefundObligationReason, type ReturnConfirmOutcome,
  reverseCharge, type ReverseChargeFact, type ReverseChargeResult,
  aiUsageLineOf, AI_USAGE_LINES_PER_POST, AI_USAGE_LINES_PER_RELEASE,
  type AiUsageLine, type AiUsageHost, type AiUsageCounts,
} from "./entitlements-port.js";

export {
  readScreenerLearning, changeScreenerLearning, resetAccountScreenerLearning, updateScreenerLearning, screenerLearningContext, screenerLearningEnabled, learningSnapshotIsCurrent,
  type ScreenerLearningChange, type ScreenerLearningScope, type ScreenerLearningState, type ScreenerLesson,
} from "./screener-learning.js";
export {
  recordScreenerChoice, reviseScreenerDecision, reviseScreenerMessage, screenerMessageRef,
} from "./screener-learning-choice.js";
export { SCREENER_LESSON_LIFETIME_MS } from "./screener-learning-state.js";
export { isScreenerTopic, screenerTopic } from "./screener-topics.js";
