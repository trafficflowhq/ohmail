export const SERVICES_VERSION = "0.0.0";

export { ServiceError, IdempotencyRaceLost, MailboxSideRefusal, OAuthCodeReplayed, SettleFailed, TransientDialRefusal } from "./errors.js";
export { readInstant, instantRefusal, type InstantReading } from "./instant.js";
/* The read ceilings on STORED cardinality — the axis the input-bounds census cannot see, because
 * the request that triggers one of these reads carries a single scalar. See `read-bounds.ts`. */
export {
  ReadBoundExceeded, FOLDER_INVENTORY_MAX, folderInventoryProbe, refuseOverFolderInventory,
  ACCOUNT_MAILBOXES_MAX_READ, accountMailboxesProbe, refuseOverAccountMailboxes,
  type ReadBoundKind,
} from "./read-bounds.js";
export type {
  ServiceContext, PassContext, OpenPassSendAdapter, Db, BoundDb, UnboundDb, ContextDb, IdempotencyClaim, SearchSupersede,
} from "./context.js";
// The fenced transaction door — every request-scoped write against a table Art. 17 erasure
// empties opens here, so the fence cannot be forgotten. See `context.ts`.
export { withAccountTx, claimOrLose, dbFor, passContext } from "./context.js";
/* THE HOSTED DATABASE HANDLES. `context.ts` declares the registry with the one member a local
 * install can offer; this adds the two a hosted deployment has, by augmenting that interface.
 * Re-exporting a name from it is what carries the augmentation into every program built from this
 * barrel — a file that only declared a module augmentation would be a side-effect import, and
 * those are not reliably preserved into the declarations a consumer compiles against. So every
 * consumer of this barrel sees the full `Db`, and a build that never loads it sees exactly the
 * truth about itself. */
export type { CloudDb } from "./context-cloud.js";
export {
  SyncService, syncService, SNAPSHOT_WINDOW, SNAPSHOT_DRAFT_PAGE, SNAPSHOT_FIRST_PAGE_MESSAGES,
  assertSnapshotWindow,
  STALE_COALESCE_SPAN, COALESCE_SCAN_WINDOW, namedCalendarSpan, NAMED_CALENDAR_SPAN_MAX_MS,
  type GetChangesOptions, type GetSnapshotOptions,
} from "./sync-service.js";
export type { CalendarConnectPort, CalendarFeedPort, CalendarSpanMs } from "./calendar-port.js";
// The settings record's devices where a copy mirrors another store's account: a type alone.
export type { DeviceNumbers, DeviceNumbersPort } from "./device-numbers.js";
/* The byte bound a `/sync` page is built to, and the row floor the walk holds back for the draft
 * phase. Exported because the transport arm measures them against the codec's own cap. */
export { DRAFT_ROW_MAX_BYTES, PageByteBudget, weighChange } from "./sync-page-byte-budget.js";
export * from "./dto/types.js";
export {
  materialize,
  materializeMessage, materializeMessages, materializeMessageState, materializeThread, materializeTag,
  materializeRoutingDecision, materializeApproval, materializeRule, materializeDraft,
} from "./dto/materialize.js";
export {
  clampLimit, clampPageLimit, encodeListCursor, decodeListCursor, decodeKeysetCursor,
  decodeNullableKeysetCursor, encodeNullableKeysetCursor,
  LIST_CURSOR_MAX_CHARS,
  DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT,
} from "./pagination.js";
// Identifier shapes, checked before a value reaches a `uuid` column or an IMAP command.
export { isUuid, requireUuid, requireImapUint32, IMAP_UINT32_MAX } from "./ids.js";
export { addressUnitOf } from "./auth/ip-class.js";
export { OAUTH_STATE_MAX_CHARS } from "./auth/auth-service.js";
export {
  LearningService, learningService, patternKeyFor,
  GRADUATION_THRESHOLD, DEMOTION_THRESHOLD,
  type LearningSignalInput, type LearningKind, type LearningLabel,
} from "./learning-service.js";
export {
  ScreenerService, makeScreenerService, SCREENER_FOLDER,
  // The suggest purchase's per-process admission control. Exported for the tests that drive it
  // directly — the money property (a sender is never charged for a queue position) can only be
  // driven by a test that can occupy the gate a purchase actually uses. Nothing in the product
  // imports either name.
  LaneGate, suggestLaneGate, SUGGEST_ADMISSION, admissionDeadline, pendingKeyTtlMs,
  type ScreenerDeps, type ScreenIdempotency,
} from "./screener-service.js";
export {
  dismissHeldRelease, heldReleaseFingerprint, heldReleaseGroups, heldReleaseSummary,
  heldReleaseTotal, releaseHeld,
  HELD_RELEASE_GROUPS_MAX, HELD_RELEASE_AUDIT_ACTION,
  type HeldReleaseGroup, type HeldReleaseResult, type HeldReleaseSummary,
} from "./held-release-service.js";
export { whyStayed, WHY_STAYED_IDS_MAX, type StayedItem } from "./why-stayed-service.js";
export {
  autoFiledSummary, undoAutoFiled, AUTO_FILED_PAGE_MAX,
  type AutoFiledItem, type AutoFiledPage, type AutoFiledUndoResult,
} from "./auto-filed-service.js";
export {
  unscreenedSummary, screenUnscreened, organizeDecisionCount, isUnscreenedPile,
  OHBOX_UNSCREENED_GROUPS_MAX, OHBOX_UNSCREENED_AUDIT_ACTION,
  type UnscreenedSenderGroup, type UnscreenedSummary, type UnscreenedResult, type OrganizeDecisionCount,
  type UnscreenedPile,
} from "./ohbox-unscreened-service.js";
export {
  TriageService, triageService,
  type TriageIdempotency, type ListOptions,
} from "./triage-service.js";
export {
  ApprovalService, makeApprovalService,
  type ApprovalDeps, type ApprovalDecisionBody, type ApprovalIdempotency, type ListApprovalsOptions,
} from "./approval-service.js";
export {
  HeyMigrationService, makeHeyMigrationService,
  type MigrateInput, type MigrateOptions, type MigrateSummary,
} from "./hey-migration.js";
export {
  RulesService, rulesService,
  type RuleMutation, type RuleCreation,
  /* Mail 0094 — where a rule edit went, mailbox by mailbox. The panes that render "waiting on
     <machine>" read these, so they are exported rather than left inside the service. */
  type RuleTravel, type RuleRequestSent, type RuleRequestResult, type RuleRemoval,
} from "./rules-service.js";

// Consent: the sent-mail seed, the dormancy cutline, and putting an account back to unscreened.
export {
  DEFAULT_RESURFACE_TIME, RESURFACE_TIME_RE,
  SEED_MAX_ADDRESSES, SEED_SCAN_LIMIT, SUPPORTED_LOCALES, SUPPORTED_THEME_FACES, THEME_FACE_ALIAS, MONO_STORED_FACE, themeFaceOf,
  buildSeedReview, confirmSeed, consentSettings, setAutoSuggest, setAutoAct, setBlockAutoUnsubscribe,
  setBlockRemoteImages, setBlockTrackingPixels, setDormancyDays, setFoldersEnabled,
  acknowledgeScreener, setDraftReplies, setLocale, setMailboxFoldersEnabled, setMailboxSignature, setResurfaceTime, setSubjectHeading, setThemeFace,
  setOnboardingCompleted,
  mailboxSignatures, mailboxSignatureHtmls, effectiveMailboxSignatures, MAILBOX_SIGNATURE_MAX_CHARS,
  isMachineSent, isRobotAddress, parseAddressList,
  type SeedCandidate, type SeedConfirmResult, type SeedExclusionReason, type SeedReview,
} from "./consent-seed.js";
// The folders foundation's inventory reads (FOLDERS-SPEC.md §4): which of the mailbox's own
// folders exist, whether the account shows them, and why a path is excluded.
export {
  foldersEnabled, listMailboxUserFolders, listUserFolders, mailboxFoldersOff, userFolderById,
  userFolderExclusion, userFoldersByIds, type UserFolderRow,
} from "./folders.js";
// The editable Ohbox preference: posture + free-text bar on account_settings.
export {
  getScreeningPreference, setScreeningPreference, requestOhboxTidy, resolveOhboxPolicy,
  DEFAULT_OHBOX_BAR, OHBOX_BAR_MAX_BYTES, OHBOX_POLICIES,
  readScreeningPane, type ScreeningPreferenceResult,
  type ScreeningPreference, type ScreeningPreferenceUpdate,
} from "./screening-preference.js";
export {
  readProfileChange, readMailboxProfileChanges, type ProfileChangeWire, type ProfileChangeReading,
} from "./profile-change.js";
export {
  listWaitingOnOrganizer, type WaitingRequestDTO, type WaitingTarget,
} from "./waiting-requests.js";
export {
  resetScreeningState, unmovedReport, type ResetResult, type UnmovedPile,
} from "./consent-reset.js";
export {
  DEFAULT_DORMANCY_DAYS, cutlineCounts, hasUndecidedActiveSenders,
  type CutlineCounts, type CutlineOptions,
} from "./consent-cutline.js";
export {
  cutlinesOf, effectiveScreeningWindows, type EffectiveScreeningWindow, type WindowSource,
} from "./screening-window.js";


export {
  MailboxService, makeMailboxService, mailboxService, decryptCredential,
  type CreateMailboxBody, type UpdateMailboxBody, type TransportInput, type MailboxServiceDeps,
  // Cloud 0009 — the OAuth consent flow's write end. `connectOAuth` resolves its target row
  // by ADDRESS (the `id_token` claim), so these types carry no `mailboxId`.
  type ConnectOAuthMailboxInput, type ConnectOAuthOptions, type ConnectOAuthResult,
  type MailboxProbe, type MailboxProbeInput, type MailboxProbeVerdict,
  type SmtpProbe, type SmtpProbeInput, type ProbeTransport, type SendingProbe,
  type ProbeTlsDetail, type ProbeTlsFailureKind, type ProvenEndpoint,
} from "./mailbox-service.js";
// The plan-limit gate the mailbox write path runs inside its transaction.
export {
  assertMayAddMailbox, readMailboxAllowance, decideMailboxAllowance, MailboxAllowanceError,
  type MailboxAllowance, type MailboxRefusal,
} from "./mailbox-allowance.js";

/* AND REGISTERING IT AS THE DEFAULT IS THIS BARREL'S JOB.
 *
 * `mailbox-service.ts` used to import `assertMayAddMailbox` directly for its default, which put
 * billing and the credit ledger into the desktop engine bundle — the engine is built from
 * `./mail.js`, and that barrel mounts the mailbox service. Loading THIS barrel is what makes a
 * process a hosted one, so this is where the paid gate is declared. See
 * `mailbox-allowance-registry.ts` for why the unregistered case refuses instead of admitting. */
import { assertMayAddMailbox as paidMailboxGate } from "./mailbox-allowance.js";
import { setDefaultMailboxAllowance } from "./mailbox-allowance-registry.js";
setDefaultMailboxAllowance(paidMailboxGate);
export { setDefaultMailboxAllowance } from "./mailbox-allowance-registry.js";
export {
  PushService, pushService, makePushService,
  type PushSubscribeBody, type PushSubscribeResult, type PushIdempotency, type PushTransport,
} from "./push-service.js";
export {
  MessageService, messageService, MARK_SEEN_MAX_IDS, TRASH_FIND_WALK,
  type MessageView, type ListMessagesOptions,
  type MarkSeenBody, type MarkSeenResult,
  type MoveIdempotency, type MoveResult, type MoveRequestResult, type AlreadyGoneResult, type PatchResult,
} from "./message-service.js";
/* THE READER'S VIEW OF SETTINGS IT DOES NOT OWN (mail 0094) — the mirror row, no dial. */
export {
  readMailboxProfile, type MailboxProfileView,
} from "./profile-mirror-read.js";
/* Settings → Mailboxes' waiting filings and the two presses on them — no dial, no move. */
export {
  readMailboxFilings, retryMailboxFilings, leaveMailboxFilings, FILINGS_PRESS_MAX, FILINGS_FOLDER_MAX_CHARS,
  type MailboxFilingsDTO, type MailboxFilingsGroup, type MailboxFilingsReason,
} from "./mailbox-filings.js";
/* The profile family's one payload, and the signature's travelling bound. */
export {
  profileRequestPayload, fanOutProfileEdit, profileTravelled, TRAVELLING_SIGNATURE_MAX_CHARS,
  type ProfileUpdatePayload, type ProfileTravel, type ProfileRequestSent,
} from "./profile-request.js";
/* THE READER'S WRITE-DOOR DISPATCH (mail 0094) — one branch for four families. See the module. */
export {
  routeMailboxWrite, writeReaderRequest, planAccountFanOut,
  writeReaderRequestSet, planBulkMoveOnReader, requestIdInSet,
  type MailboxRoute, type PendingRequest, type PendingRequestSet, type BulkMoveTarget,
  type AccountFanOut, type FanOutTarget, type FanOutRefusal,
} from "./reader-request.js";
export {
  ThreadService, threadService, THREAD_MERGE_MAX_IDS,
  type ThreadPatchBody, type ThreadMergeBody,
} from "./thread-service.js";
export {
  SearchService, searchService, SEARCH_SORTS, isSearchSort, SEARCH_PARTS, isSearchParts,
  SEARCH_GROUPS, isSearchGroup, conversationKeySql, searchConversationKeySql, SEARCH_QUERY_MAX_CHARS,
  ADDRESS_DIRECTIONS, ADDRESS_DIRECTIONS_SERVED, isAddressSearchDirection,
  type SearchOptions, type SearchFilters, type SearchSort, type SearchParts, type SearchGroup,
  type AddressSearchDirection, type AddressSearchOptions,
} from "./search-service.js";
export { SearchTiming, SEARCH_TIMING_PHASES, type SearchTimingPhase, type SearchTimingFacts } from "./search-timing.js";
export {
  PrivacyService, makePrivacyService, nodeRemoteFetch, makeNodeRemoteFetch,
  PROXY_URL_MAX_CHARS,
  type RemoteFetch, type PrivacyServiceDeps, type ProxyImageInput, type ProxyImageResult,
} from "./privacy-service.js";
export {
  assertPublicHttpUrl, assertPublicHost, isBlockedAddress, nodeHostResolver, type HostResolver,
} from "./ssrf-guard.js";
// RFC 8058 one-click unsubscribe, server-side. `mailto:` is never used and there is no
// mail port in the module; the auth verdict it persists is demote-only.
export {
  UnsubscribeService, makeUnsubscribeService, nodeOneClickPost, makeNodeOneClickPost,
  ONE_CLICK_BODY, unsubscribeListKey,
  UNSUB_SYNC_AT_ONCE, UNSUB_SYNC_BUDGET_MS,
  UNSUB_DRAIN_WINDOW_MS, UNSUB_DRAIN_ACCOUNTS_PER_RUN, UNSUB_DRAIN_TARGETS_PER_ACCOUNT,
  UNSUB_DRAIN_BUDGET_MS, UNSUB_DRAIN_SCAN_PAGE, UNSUB_ITEM_MIN_MS, startDrainBudget,
  type UnsubscribeDeps, type OneClickPost, type UnsubscribeResult, type UnsubscribeRefusal,
  type UnsubscribeSweep, type DrainRun, type DrainBudget,
} from "./unsubscribe-service.js";
export {
  ContactsService, contactsService, CONTACTS_QUERY_MAX_CHARS,
  type ListContactsOptions, type ListNotesOptions,
} from "./contacts-service.js";
export {
  SnippetsService, snippetsService,
  type SnippetBody, type ListSnippetsOptions,
} from "./snippets-service.js";
export {
  NotifyRulesService, notifyRulesService,
  type CreateNotifyRuleBody, type ListNotifyRulesOptions,
} from "./notify-rules-service.js";
export {
  AwayResponderService, awayResponderService, nextEnabledAt,
  type AwayResponderBody,
} from "./away-responder-service.js";
export {
  ProfileImportService, profileImportService, PROFILE_IMPORT_MAX,
  type ProfileImportCandidateDTO, type ProfileImportApplied, type ProfileImportCounts,
  type ProfileImportHandedOver, type ProfileImportStatusDTO,
  type ProfileReader,
} from "./profile-import-service.js";
export {
  AttachmentsService, attachmentsService,
  DOWNLOAD_ALL_MAX_PARTS, DOWNLOAD_ALL_MAX_BYTES, ATTACHMENT_MAX_FETCH_BYTES,
  type AttachmentDTO, type FetchedBytes, type AttachmentAdapter,
  type OpenAdapter, type FetchDeps,
  type DownloadAllInput, type DownloadAllResult, type AttachmentSink, type SavedPart,
} from "./attachments-service.js";
export {
  forwardSource, liveBody, LIVE_BODY_MAX_BYTES, LIVE_BODY_PER_HOUR, LIVE_BODY_PLACES,
  type LiveBody, type LiveBodyPlace, type LiveBodyPorts, type LiveBodyRead,
} from "./live-body.js";
export {
  KbService, kbService, KB_MAX_TAGS,
  type KbEntryBody, type ListKbOptions,
} from "./kb-service.js";
export {
  TagsService, tagsService, RENDERABLE_HUES,
  type TagHue, type AssignResult,
} from "./tags-service.js";
export {
  FolderOpsService,
  type FolderCreateBody, type FolderRenameBody, type FolderScopeSummary,
} from "./folder-ops-service.js";
export {
  DraftsService, draftsService, DRAFT_MAX_RECIPIENTS,
  DRAFT_SUBJECT_MAX_CHARS, RECIPIENT_ADDRESS_MAX_CHARS, RECIPIENT_NAME_MAX_CHARS,
  type DraftMutation,
} from "./drafts-service.js";
export {
  DraftingService, draftingService, makeDraftingService, draftWindow, DRAFT_ADMISSION, DRAFT_OWN_TEXT_MAX_CHARS, DRAFT_USAGE_RELEASE,
  type DraftFromMessageDeps,
} from "./drafting-service.js";
export { REPLY_TIME_PASSED_SENTENCE,
  ScheduleService, scheduleService, SCHEDULE_MAX_AHEAD_MS,
} from "./schedule-service.js";
export {
  runScheduledSendPass, SCHEDULED_SEND_BATCH, SCHEDULED_SEND_EXPIRY_MS, SCHEDULED_SEND_SCAN_FACTOR,
  SCHEDULED_SEND_EXPIRED_SENTENCE, SCHEDULED_SEND_FAILED_BEFORE_SENTENCE, SCHEDULED_FILES_OVERDUE_MS, SCHEDULED_FILES_MAX_AGE_MS,
  type ScheduledSendPassDeps, type ScheduledSendPassResult,
} from "./schedule-send-pass.js";
export {
  readScheduledFiles, scheduledFilesMeta, sweepScheduledSendFiles, sweepAgedScheduledFiles, scheduledFileRows, sealedFileRows,
  SCHEDULED_FILE_PIECE_CHARS, SEALED_FILE_PIECE_BYTES, SCHEDULED_FILES_UNREADABLE, SCHEDULED_FILES_UNREADABLE_KEPT,
  SCHEDULED_FILES_PLAIN, SCHEDULE_FILES_MAX_AHEAD_MS, SCHEDULED_FILES_QUOTA, SCHEDULED_FILES_QUOTA_LOCK_CLASS,
  type ScheduledFile, type ScheduledFileMeta, type ScheduledFilesKeeping, type ScheduledFileSealer,
  type SealedPiece, type PiecePlace,
} from "./scheduled-send-files.js";
// The server's seal on those files (mail 0180): on this barrel only, never on the mail leaf an engine bundles.
export { scheduledFileSealer, keepScheduledFilesSealed } from "./scheduled-files-seal.js";
export { DRAFT_FILE_LIMITS, DRAFT_FILES_QUOTA_LOCK_CLASS, DraftFilesService, draftFilesTakenFor, type DraftFileLimits } from "./draft-files-service.js";
export { draftFileStore, DraftFileLostError, type DraftFileStore, type FilePlace, type WrappedFileKey } from "./draft-file-store.js";
export {
  runSendReconcilePass, SEND_RECONCILE_BATCH, SEND_RECONCILE_CALL_CEILING_MS,
  SEND_RECONCILE_CLOSE_CEILING_MS, SEND_RECONCILE_NET_TIMEOUTS,
  SEND_RECONCILE_DIAL_DEADLINE_MS, SEND_RECONCILE_GIVE_UP_MS, SEND_RECONCILE_SCAN_FACTOR,
  type SendReconcilePassDeps, type SendReconcilePassResult,
} from "./send-reconcile-pass.js";
export {
  runOwedSentCopyPass, SENT_COPY_PASS_WINDOW, SEND_COPY_OWED_CALL_CEILING_MS, SEND_COPY_OWED_HOST_CALL_CEILING_MS,
  SEND_COPY_OWED_DIAL_DEADLINE_MS, SEND_COPY_OWED_FILES_CALL_CEILING_MS, SEND_COPY_OWED_FILES_FETCH_CEILING_MS,
  SEND_COPY_OWED_FILES_END_MS, SENT_COPY_FILES_PER_PASS,
  type OwedSentCopyPassDeps, type OwedSentCopyPassResult,
} from "./sent-copy-pass.js";
export {
  runAwayResponderPass, AWAY_SENDS_PER_RUN, AWAY_BATCH, AWAY_ACCOUNTS_PER_RUN, AWAY_THROTTLES,
  type AwayThrottle, type AwayResponderPassDeps, type AwayResponderPassResult,
} from "./away-responder-pass.js";
export {
  SendService, sendService, SEND_STALE_AFTER_MS, SEND_UNVERIFIED_RECHECK_MS, SEND_UNVERIFIED_MIRROR_MS,
  SEND_SUBMISSION_CEILING_MS, SEND_COPY_DEADLINE_MS, SEND_COPY_GRACE_MS, SEND_COPY_RETRY_WAITS_MS,
  SEND_UPLOAD_DROPPED_SENTENCE, SEND_REFUSED_BY_SERVER_SENTENCE, SEND_MAILBOX_DISABLED_SENTENCE, type SendCopyTiming,
  SEND_COPY_OWED_BATCH, SEND_COPY_OWED_WAITS_MS, SEND_COPY_OWED_MAX_ATTEMPTS, SEND_COPY_OWED_PIECE_CHARS, type OwedCopiesResult,
  OWED_COPY_SELF_HOST, OWED_COPY_CLOUD, type OwedCopyPolicy, SEND_COPY_OWED_SETTLE_MS, SEND_COPY_OWED_HOLD_MS,
  SEND_COPY_OWED_CLAIM_MS, SEND_COPY_OWED_DEFER_MS, SEND_COPY_OWED_STAGED_NOT_DUE,
  SEND_UNVERIFIED_PROBE_AT_MS, SEND_UNVERIFIED_PROBE_WINDOW_MS, inUnverifiedProbeWindow, SEND_FAILED_SENTENCE,
  SEND_DUPLICATE_WINDOW_MS, sendContentFingerprint, duplicateSendSentence,
  SEND_ATTEMPT_CEILING_MS, SEND_TIMEOUT_SENTENCE, SEND_NOT_SECURED_SENTENCE, SEND_LOGIN_REFUSED_SENTENCE,
  SEND_UNREACHABLE_SENTENCE, SEND_BUSY_SENTENCE,
  SEND_ATTACHMENT_MAX_TOTAL_BYTES, SEND_ATTACHMENT_FIELD_MAX_CHARS,
  SEND_MAX_ATTACHMENT_PARTS, SEND_MAX_RECIPIENTS, dedupeStagedIds,
  SEND_MIME_ENVELOPE_BYTES, SEND_STAGED_OBJECT_MAX_BYTES, SEND_UNMEASURED_MESSAGE_BYTES, attachmentBudgetFor,
  effectiveAttachmentCap, sendSurfaceFor, mailServerRefusalOf, sentCopyRefusalOf, type SentCopyReason,
  type SendDeps, type SendResult, type SendAttachment, type SendInput, type MailServerRefusalKind,
  type StagedAttachmentSource, type ResolveStaleBy, type ResolveStaleOutcome,
  SEND_WITHDRAWN_SENTENCE, SEND_HELD_SENTENCE, SEND_AGAIN_HELD_SENTENCE, type SendWithdrawOutcome, type SendWithdrawResult,
} from "./send-service.js";
export {
  WorkflowsService, workflowsService,
  type CreateWorkflowBody, type PatchWorkflowBody, type RunIdempotency, type ListRunsOptions,
} from "./workflows-service.js";
export {
  ProposalsService, proposalsService,
} from "./proposals-service.js";
// Art. 17 erasure. Anonymisation, not DELETE — the reasoning is in the file.
// Blocking precondition for the "delete your account anytime"
// sentence on the landing page.
export {
  acceptAccountErasure, accountErasureNeedsBackground, deleteAccount, erasureOutcome,
  releaseAcceptedErasure, resumeAccountErasure, ErasureUnwarnedError, type DeleteAccountResult,
} from "./account-deletion-service.js";
// The wall's nightly pass (cloud 0040): the reminder mails, idempotent by the notices PK, and
// the erasure door, one account per call, through the same path DELETE /account runs.
export {
  runAccountLifecyclePass, eraseOneDueAccount, eraseRequestedAccount, noticesDue, erasureDue, erasureClearsEpoch,
  connectReminderDue, CONNECT_REMINDER_AFTER_MS,
  TRIAL_REMINDER_AHEAD_MS, ERASURE_REMINDER_AHEAD_MS, ERASURE_SLACK_MS,
  ACCOUNT_LIFECYCLE_BUDGET_MS, ERASURE_DUE_PER_RUN,
  type AccountLifecyclePassDeps, type AccountLifecyclePassResult, type LifecycleNoticeMailer,
  type EraseOneOutcome, type ConnectReminderMode,
} from "./account-lifecycle-pass.js";
// The mail about a refused mailbox sign-in (cloud 0114), a step of the lifecycle pass.
export {
  signInMailDue, signInMailKind, readSignInMailSwitch, SIGN_IN_MAIL_GAP_MS, SIGN_IN_MAILS_PER_RUN,
  type StandingRefusal, type SignInMailKind, type SignInMailMode, type SignInRefusedMail,
} from "./sign-in-mail.js";
// The storage mails (cloud 0057): at 90% and when full, once per level and cap, a week apart.
export {
  runStorageMailPass, storageMailLevelOf, addonBytesOf, STORAGE_MAIL_GAP_MS, STORAGE_MAIL_NEAR_RATIO,
  STORAGE_MAILS_PER_RUN, STORAGE_MAILS_BUDGET_MS, STORAGE_MAIL_LOCK_CLASS,
  type StorageMailPassDeps, type StorageMailPassResult, type StorageNoticeMail, type StorageNoticeMailer,
} from "./storage-mail-pass.js";
export * from "./auth/index.js";
// Transactional mail: MailerPort, the policy layer above it, and the templates —
// the waitlist confirmation, the invite, the sign-in notice, verification and the
// account-exists mail. See `./mail/index.ts` for the sender identity and the rules.
export * from "./mail/index.js";
// The SMTP transport for the SAME port — the self-host composition's mailer. On THIS barrel and
// deliberately NOT on `./mail/index.ts` beside ResendMailer, and never on the `/mail` entry: the
// desktop engine bundles `@trafficflow/services/mail`, and this is the one module in the package
// that imports `nodemailer`. `mail-entry-census.test.ts` pins both directions — the `/mail`
// module graph carries no nodemailer, and nothing but this barrel imports the file.
export { SmtpMailer, type SmtpMailerConfig } from "./mail/smtp-mailer.js";
// Registration + onboarding: the landing waitlist and the consumable, expiring,
// email-bound invite that replaced the static bootstrap codes.
// `AuthService.register` consumes an invite inside its own transaction; `WaitlistService`
// is the only holder of a MailService outside the alert path.
export {
  consumeInvite, issueInvite, liveInvitesFor, markInviteDelivered, revokeInvitesFor, pruneExpiredInvites,
  generateInviteCode, normalizeInviteCode, inviteError,
  type InviteRefusal, type InviteOutcome, type InviteConsumed, type InviteRefused,
} from "./invites.js";
// The pairing-token lifecycle (`/pair*` on the self-host composition; the first-boot setup
// token; QR device pairing). Split since Phase 3: `pairing.ts` reaches only the shared half
// and rides the `./auth` entry too, while the INVITE-grant redeem — the half that bridges to
// the Cloud-half `invites` table — lives in `pairing-invite.ts` and stays FULL BARREL ONLY,
// like `invites.ts` beside it: `./mail/index.ts` and `./auth` must never re-export it.
export {
  mintPairingToken, listPairingTokens, revokePairingToken, consumePairingToken,
  redeemDevicePair, pairingInvalid, pairingLinkState,
  PAIRING_TTL_BOUNDS, PAIRING_LABEL_MAX, PAIRING_LIVE_TOKENS_MAX,
  type PairingGrant, type PairingTokenMinted, type PairingTokenListed, type PairingTokenStatus,
  type PairingConsumed, type PairedDeviceSessionMinter, type PairLinkState,
  mintAppHandoff, redeemAppHandoff, APP_HANDOFF_GRANT, APP_HANDOFF_TTL_MS, APP_HANDOFF_PER_HOUR, APP_HANDOFF_LIVE_MAX,
  type AppHandoffAuditor, type AppHandoffTarget, type HandoffConsumed,
} from "./pairing.js";
export {
  redeemInviteGrant, PAIRING_INVITE_TTL_MS, type InviteGrantRedeemed,
} from "./pairing-invite.js";
export {
  WaitlistService, makeWaitlistService, DEFAULT_INVITE_TTL_MS, MAX_JOINS_PER_IP_WINDOW,
  type WaitlistServiceDeps, type WaitlistJoinInput, type WaitlistJoinResult,
  type MintInviteInput, type MintInviteResult, type WaitlistEntry,
} from "./waitlist-service.js";
// The staff read surface — the ONLY cross-account reader in the repo. Pure reads behind
// `GET /admin/*`; no write, no `ServiceContext`, and a projection that cannot name a subject,
// a body, a credential or a Stripe payload. See the header of `admin-service.ts`.
export * from "./admin-dto.js";
export * from "./staff-audit-detail.js";
export {
  adminAccounts, adminAccountDetail, adminAccountsByIds, adminSearch, adminStaffActivity,
  adminSyncRoster, maskAddress, readerMasksAddresses, staffActivityCursorOf,
  ADMIN_BATCH_MAX, ADMIN_SEARCH_LIMIT, ADMIN_STAFF_ACTIONS_ON_PAGE, ADMIN_STAFF_ACTIVITY_PAGE,
  ADMIN_SYNC_ROSTER_MAX, WORKER_ROSTER_INTERVAL_SECONDS, type AdminReader,
  adminFunnel, adminWorker, adminWorkerInstances,
  adminAlerts, adminAlertReading, adminAlertDrivers, adminPlatformSignals, adminActions, adminAttentionRank,
  // The console's cross-account reads (engagement, storage, the staff feed, resolved alerts).
  adminEngagement, adminStorage, adminStaffFeed, adminLatestResolvedAlerts,
  ADMIN_FUNNEL_WINDOW_MAX_DAYS, ADMIN_STORAGE_MAX, ADMIN_RESOLVED_ALERTS_MAX,
  ADMIN_RESOLVED_ALERTS_DEFAULT_DAYS, ADMIN_RESOLVED_ALERTS_MAX_DAYS,
  // How connecting a mailbox ended (cloud 0054).
  adminConnectAttempts, ADMIN_CONNECT_ATTEMPTS_MAX, ADMIN_CONNECT_ATTEMPTS_ROWS,
  ADMIN_CONNECT_ATTEMPTS_DEFAULT_DAYS, ADMIN_CONNECT_ATTEMPTS_MAX_DAYS, type ConnectAttemptsQuery,
  type AdminViewer, type StaffFeedQuery,
  ADMIN_LIST_LIMIT, ADMIN_DEFAULT_PAGE_SIZE, ADMIN_MAX_PAGE_SIZE, ADMIN_OPTIONS_LIMIT,
  ADMIN_ROSTER_LIMIT,
  ADMIN_WRITES_UNAVAILABLE, ADMIN_ACTIONS_PRECONDITION, STAFF_STEP_UP_WINDOW_SECONDS,
  // The branded, content-blind handle every one of those reads takes. Exported so
  // `packages/api` can type `ApiDeps.adminDb` with it and make `deps.db` a compile error.
  type AdminDb,
} from "./admin-service.js";
// The one per-IP slot limiter, shared by the waitlist and by registration.
export { reserveIpSlot } from "./ip-throttle.js";
// …and Load it now's admission on a host that empties letters for space, keyed by account.
export { liveBodyAdmitter, LIVE_BODY_WINDOW_MS } from "./live-body-admit.js";

// The ONE-TIME re-evaluation (mail 0030) of mail that `pipeline.ts:393`'s sensitivity
// override had already misrouted into the Ohbox. The routing was fixed forward; this moves
// what was already filed. Marker-last, idempotent, and it opens NO IMAP connection — it writes
// `folder_state.desired_folder` and the worker's reconciler performs the move. The CLI beside it
// (`sensitive-rescreen-cli.ts`) is deliberately NOT exported: it opens a pool at import.
export {
  runSensitiveRescreen, SENSITIVE_RESCREEN_BATCH, SENSITIVE_RESCREEN_MAX_PAGES,
  type SensitiveRescreenDeps, type SensitiveRescreenResult,
} from "./sensitive-rescreen.js";
// The ONE-TIME correction (no migration) of `messages.has_attachments` /
// `attachment_count`, which counted `inline` cid: parts as downloadable files and put a
// paperclip on well over a third of the messages it had flagged. Idempotent by candidate query rather than by a
// marker column, so there is nothing to stamp and nothing to `--force`. Emits one
// `message`/`update` change per corrected row — without that the fix never reaches a client's
// mirror. The CLI beside it is deliberately NOT exported: it opens a pool at import.
export {
  runAttachmentFlagBackfill, planAttachmentFlagBackfill,
  ATTACHMENT_FLAG_BATCH, ATTACHMENT_FLAG_MAX_PAGES,
  ATTACHMENT_BACKFILL_LOCK_CLASS, ATTACHMENT_BACKFILL_LOCK_KEY,
  type AttachmentFlagBackfillDeps, type AttachmentFlagBackfillResult,
} from "./attachment-flag-backfill.js";
// Its sibling for parts the stored html references by `cid:` but an older ingest stored as files.
// Same shape; the two share one page lock and one recount. Its CLI is not exported either.
export {
  runInlineCidBackfill, planInlineCidBackfill, classifyPart,
  type InlineCidBackfillDeps, type InlineCidBackfillResult, type InlineCidPlanRow, type PartClass,
} from "./inline-cid-backfill.js";
// The ONE-TIME REDACTION (no migration) of credentials a detector false NEGATIVE stored
// in the clear (German/EU OTPs, TANs, issued passwords the earlier detector left `no_ai = false`).

/**
 * Attachment staging — the send-facing half of the hosted send's direct-upload transport. On THIS
 * barrel and deliberately not on `./mail`: the desktop engine imports
 * `@trafficflow/services/mail` and nothing else, and a local install has no object storage to
 * stage into — keeping these names off the mail entry makes "the standalone door never stages" a
 * fact about the import graph rather than a rule to remember. The storage client and the
 * retention sweep are NOT re-exported here: they live on `@trafficflow/db/cloud`, because their
 * caller is the worker's maintenance slot and the worker may not depend on this package. A host
 * that needs both imports both — `apps/api-vercel/src/deps.ts` does exactly that.
 */
export {
  makeAttachmentStagingPort, resolveStagedAttachments,
  type StagedUploadGrant, type ResolvedStagedAttachment, type StagedResolutionFailure,
} from "./attachment-staging.js";

export { screenerLearningSettings } from "./screener-learning-settings.js";
export { needsActionSettings } from "./needs-action-settings.js";
