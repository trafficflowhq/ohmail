/**
 * `@trafficflow/services/mail` — the mail services, without the ones that make a Cloud account.
 * The default barrel is `export *` over the ceremony, billing, invites, waitlist and admin reads;
 * importing one mail service loads all of them — measured: the local engine bundled against it
 * carried 29 private-half modules, and tree-shaking does not remove live bindings, hence a second
 * entry point. Absent: the ceremony, the billing seam, invites/waitlist, the admin reader,
 * transactional mail, every hosted-only operation. What STAYS of auth: session RESOLUTION and the
 * config validator — the engine mints one session per launch, so resolution is mail
 * infrastructure, not ceremony; nothing here can register or verify a password.
 */

export const SERVICES_VERSION = "0.0.0";

export { ServiceError, IdempotencyRaceLost, MailboxSideRefusal } from "./errors.js";
// The press age's bounds, for the API's one reader of the header (which may not name `@trafficflow/db`).
export { PRESS_AGE_MAX_MS, pressIsAged } from "@trafficflow/db";
// The reader's zone and locale as a client states them — History's months, a forward's date.
export {
  parseReaderZone, parseReaderLocale, forwardedDate, READER_ZONE_MAX_CHARS, READER_LOCALE_MAX_CHARS,
} from "./reader-clock.js";
export type { ServiceContext, PassContext, OpenPassSendAdapter, Db, BoundDb, UnboundDb, ContextDb, SearchSupersede } from "./context.js";
// The fenced transaction door — see `context.ts`. On the mail leaf because the API's own
// account-owned writers (the Junk window's rescue) reach it without the AI half.
export { withAccountTx, dbFor, passContext, assertPassWalk, rosterAccountDb } from "./context.js";
export { withScreenerRuleRelease } from "./screener-rule-release.js";
/* The fence itself, for a writer that already holds its transaction — the local install's consent
   write is one, and it is on the mail leaf for the same reason the door above is. */
export { fenceErasedAccount, fenceErasedScope, asServiceRefusal } from "./erasure-fence.js";
// The head of the settings save's chain: its settings row, then the mailbox rows it writes.
export { lockAccountSettingsRow, lockMailboxRows } from "./account-lock.js";
export {
  SyncService, syncService, SNAPSHOT_WINDOW, SNAPSHOT_DRAFT_PAGE, assertSnapshotWindow,
  STALE_COALESCE_SPAN, COALESCE_SCAN_WINDOW, namedCalendarSpan, NAMED_CALENDAR_SPAN_MAX_MS,
  type GetChangesOptions, type GetSnapshotOptions,
} from "./sync-service.js";
// The calendar's door into the feed: a type alone, so this leaf carries none of its code.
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
  clampLimit, encodeListCursor, decodeListCursor, decodeKeysetCursor,
  DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT,
} from "./pagination.js";
// Identifier shapes, checked before a value reaches a `uuid` column or an IMAP command.
export { isUuid, requireUuid, requireImapUint32, IMAP_UINT32_MAX } from "./ids.js";
export {
  ScreenerService, makeScreenerService, SCREENER_FOLDER,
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
  OHBOX_UNSCREENED_GROUPS_MAX, OHBOX_UNSCREENED_AUDIT_ACTION, UNSCREENED_CURSOR_MAX_CHARS,
  type UnscreenedSenderGroup, type UnscreenedSummary, type UnscreenedResult, type OrganizeDecisionCount,
  type UnscreenedPile, type UnscreenedRead,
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
  RulesService, rulesService,
  type RuleMutation, type RuleCreation,
  // The two halves a delete can answer with. The route names BOTH, because deciding which one it
  // holds by re-reading fields is what let a queued delete be reported as done.
  type RuleRemoval, type RuleRequestResult,
} from "./rules-service.js";

export { writeUiPreference } from "./ui-preferences.js";

// Consent: the sent-mail seed, the dormancy cutline, and putting an account back to unscreened.
export {
  DEFAULT_RESURFACE_TIME, RESURFACE_TIME_RE,
  SEED_MAX_ADDRESSES, SEED_SCAN_LIMIT, SUPPORTED_LOCALES, SUPPORTED_THEME_FACES, THEME_FACE_ALIAS, MONO_STORED_FACE, themeFaceOf,
  buildSeedReview, confirmSeed, consentSettings, setAutoSuggest, setAutoAct, setBlockAutoUnsubscribe,
  setBlockRemoteImages, setBlockTrackingPixels, setDormancyDays, setFoldersEnabled,
  acknowledgeScreener, setDraftReplies, setLocale, setMailboxFoldersEnabled, setMailboxSignature, setResurfaceTime, setSubjectHeading, setThemeFace,
  setFaultReports, setOnboardingCompleted,
  mailboxSignatures, mailboxSignatureHtmls, effectiveMailboxSignatures, MAILBOX_SIGNATURE_MAX_CHARS,
  hasMachineSentHeaders, isMachineSent, isRobotAddress, parseAddressList,
  type SeedCandidate, type SeedConfirmResult, type SeedExclusionReason, type SeedReview,
} from "./consent-seed.js";
// The folders foundation's inventory reads (FOLDERS-SPEC.md §4): which of the mailbox's own
// folders exist, whether the account shows them, and why a path is excluded.
export {
  foldersEnabled, listMailboxUserFolders, listUserFolders, mailboxFoldersOff, userFolderById,
  userFolderExclusion, userFoldersByIds, type UserFolderRow,
} from "./folders.js";
export {
  resetScreeningState, unmovedReport, type ResetResult, type UnmovedPile,
} from "./consent-reset.js";
export { runAgain } from "./run-again.js";
export {
  DEFAULT_DORMANCY_DAYS, cutlineCounts, hasUndecidedActiveSenders,
  type CutlineCounts, type CutlineOptions,
} from "./consent-cutline.js";
export {
  cutlinesOf, effectiveScreeningWindows, type EffectiveScreeningWindow, type WindowSource,
} from "./screening-window.js";
// The editable Ohbox preference: posture + free-text bar on account_settings.
// Mail-half clean — it reads/writes `account_settings` (schema-mail) and resolves the policy through
// `@trafficflow/core/mail`; no auth, billing or admin dependency, so it belongs in the engine barrel
// exactly as it does in the default one. The hosted `/account/screening` route imports it from here.
export {
  getScreeningPreference, setScreeningPreference, resolveOhboxPolicy,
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
  MailboxService, makeMailboxService, mailboxService, decryptCredential, launchRefused, GOOGLE_AUTH_REFUSAL,
  MAILBOX_REFUSALS,
  type CreateMailboxBody, type UpdateMailboxBody, type TransportInput, type MailboxServiceDeps,
  // Cloud 0009 — the OAuth consent flow's write end. `connectOAuth` resolves its target row
  // by ADDRESS (the `id_token` claim), so these types carry no `mailboxId`.
  DeviceGrantExpired, StartedForAnother, type ConnectOAuthMailboxInput, type ConnectOAuthOptions, type ConnectOAuthResult,
  type MailboxProbe, type MailboxProbeInput, type MailboxProbeVerdict,
  type SmtpProbe, type SmtpProbeInput, type ProbeTransport, type SendingProbe,
  type ProbeTlsDetail, type ProbeTlsFailureKind, type ProvenEndpoint,
  // The gate's TYPE, so a host can state its tier. No permissive VALUE is exported from this
  // package — the only one that exists is in `apps/sidecar`, where the hosted API cannot name it.
  type MailboxAllowancePolicy,
  // The consent door's input, so the route that validates a body can name the verb it admits
  // without reaching for the lease module — which `mailbox-takeover.no-imap.test.ts` refuses to
  // this package's own source and the engine's barrel rule refuses to that route.
  type OrganizeHereInput,
} from "./mailbox-service.js";
// The sign-out fence's durable half — the engine writes the stamp and seals credentials of its
// own, so both halves of the rule live in one module rather than two implementations of it.
export {
  fenceSignedOutMailbox, readMailboxSignedOutAt, signedOutMidWrite,
  signedOutMetaOf, signedOutTransportMeta,
  type CredentialOrigin,
} from "./signed-out-fence.js";
// The plan-limit gate the mailbox write path runs inside its transaction.
/* PUSH: the TYPES only, never the class or the singleton — and from the module that holds only
 * types, which is the part that changed. The implementation reads and writes a subscriptions
 * table the hosted journal creates and a local database does not have, so the real service could
 * never work here; a value import of it would additionally put the hosted schema into the shipped
 * engine bundle.
 *
 * Naming its module even in a type position was still a disclosure and still an import a public
 * checkout could not resolve, so the vocabulary and the port now live apart from the service. The
 * local build supplies its own refusing stand-in against the port, and the implementation declares
 * `implements` against it so the two cannot drift. */
export type {
  PushService,
  PushSubscribeBody, PushSubscribeResult, PushIdempotency, PushTransport,
} from "./push-types.js";
export {
  // `BODIES_IDS_MAX` is exported because a CALLER has to respect it: the desktop mirror batches its
  // body requests and the server REFUSES an over-long id list rather than truncating it, so the cap
  // is shared rather than copied — a change here cannot leave a client asking for one too many.
  MessageService, messageService, MARK_SEEN_MAX_IDS, BODIES_IDS_MAX, TRASH_FIND_WALK,
  type MessageView, type ListMessagesOptions,
  type MarkSeenBody, type MarkSeenResult,
  type MoveIdempotency, type MoveResult, type MoveRequestResult, type AlreadyGoneResult, type PatchResult,
} from "./message-service.js";
/* THE READER'S DISPATCH AND ITS MIRROR READ (mail 0094). In the LOCAL barrel because the doors
   that use them are mounted by the desktop engine as well as by the hosted API. */
export {
  routeMailboxWrite, writeReaderRequest, planAccountFanOut,
  writeReaderRequestSet, planBulkMoveOnReader, requestIdInSet,
  type MailboxRoute, type PendingRequest, type PendingRequestSet, type BulkMoveTarget,
  type AccountFanOut, type FanOutTarget, type FanOutRefusal,
} from "./reader-request.js";
export {
  readMailboxProfile, type MailboxProfileView,
} from "./profile-mirror-read.js";
/* Settings → Mailboxes' waiting filings and the two presses on them — no dial, no move. */
export {
  readMailboxFilings, retryMailboxFilings, leaveMailboxFilings, FILINGS_PRESS_MAX, FILINGS_FOLDER_MAX_CHARS,
  type MailboxFilingsDTO, type MailboxFilingsGroup, type MailboxFilingsReason,
} from "./mailbox-filings.js";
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
  PROXY_URL_MAX_CHARS, proxyImageRefusal,
  type RemoteFetch, type PrivacyServiceDeps, type ProxyImageInput, type ProxyImageResult,
} from "./privacy-service.js";
export {
  assertPublicHttpUrl, assertPublicHost, isBlockedAddress, isPrivateNetworkAddress, privateNetworkPin,
  privateNetworkScope, nodeHostResolver, ssrfRefusalAsServiceError, type HostResolver, type PrivateNetworkScope,
} from "./ssrf-guard.js";
// RFC 8058 one-click unsubscribe, server-side. `mailto:` is never used and there is no
// mail port in the module; the auth verdict it persists is demote-only — it can never promote.
export {
  UnsubscribeService, makeUnsubscribeService, nodeOneClickPost, makeNodeOneClickPost,
  ONE_CLICK_BODY, unsubscribeListKey,
  type UnsubscribeDeps, type OneClickPost, type UnsubscribeResult, type UnsubscribeRefusal,
  type UnsubscribeSweep,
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
// Load it now: a letter emptied for space, read from the mail server for one view (on every door).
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
  DraftsService, draftsService, draftSaveReceipt, DRAFT_MAX_RECIPIENTS,
  DRAFT_SUBJECT_MAX_CHARS, RECIPIENT_ADDRESS_MAX_CHARS, RECIPIENT_NAME_MAX_CHARS,
  type DraftMutation,
} from "./drafts-service.js";
export {
  DraftingService, draftingService, makeDraftingService, draftWindow, DRAFT_ADMISSION, DRAFT_OWN_TEXT_MAX_CHARS,
  type DraftFromMessageDeps,
} from "./drafting-service.js";
export {
  ScheduleService, scheduleService, SCHEDULE_MAX_AHEAD_MS,
} from "./schedule-service.js";
export {
  runScheduledSendPass, SCHEDULED_SEND_BATCH, SCHEDULED_SEND_EXPIRY_MS, SCHEDULED_SEND_SCAN_FACTOR,
  SCHEDULED_SEND_EXPIRED_SENTENCE, SCHEDULED_FILES_OVERDUE_MS, SCHEDULED_FILES_MAX_AGE_MS,
  type ScheduledSendPassDeps, type ScheduledSendPassResult,
} from "./schedule-send-pass.js";
export type { DraftFilesService } from "./draft-files-service.js";
export type { DraftFilesSeen } from "./draft-files-of-letter.js";
export {
  readScheduledFiles, scheduledFilesMeta, sweepScheduledSendFiles, sweepAgedScheduledFiles, scheduledFileRows, sealedFileRows,
  SCHEDULED_FILE_PIECE_CHARS, SEALED_FILE_PIECE_BYTES, SCHEDULED_FILES_UNREADABLE, SCHEDULED_FILES_UNREADABLE_KEPT,
  SCHEDULED_FILES_PLAIN, SCHEDULE_FILES_MAX_AHEAD_MS, SCHEDULED_FILES_QUOTA, SCHEDULED_FILES_QUOTA_LOCK_CLASS,
  type ScheduledFile, type ScheduledFileMeta, type ScheduledFilesKeeping, type ScheduledFileSealer,
  type SealedPiece, type PiecePlace,
} from "./scheduled-send-files.js";
// The away responder's pass. MAIL-HALF, by the same test as the scheduled sender beside it: it
// names no cloud table (the suspension gate is injected) and imports only the mail schema and
// core's mail entry point — so the desktop engine, which is the standalone door's whole runtime,
// can carry it. That is what makes "reply while ohmail is open" the same implementation as Cloud's.
export {
  runAwayResponderPass, AWAY_SENDS_PER_RUN, AWAY_BATCH, AWAY_ACCOUNTS_PER_RUN, AWAY_THROTTLES,
  type AwayThrottle, type AwayResponderPassDeps, type AwayResponderPassResult,
} from "./away-responder-pass.js";
/**
 * The send reconciler, on the MAIL barrel — its absence here is why the standalone door had no
 * reconciler at all. The slice that added it shipped the pass, the hosted route and the self-host
 * tick; the sidecar hook could not have been written: `runSendReconcilePass` was on `./index.js`
 * only, and the sidecar imports THIS barrel — the engine bundle measured byte-identical before
 * and after. The same shape the away responder was found in: a pass is only as reachable as the
 * entry point its host imports, and a barrel omission fails SILENTLY. Mail-half by the same test:
 * no cloud table, eligibility injected, adapter handed in. The standalone door needs it most — a
 * stranded reservation there has NO other resolver.
 */
export {
  runSendReconcilePass, SEND_RECONCILE_BATCH, SEND_RECONCILE_CALL_CEILING_MS,
  SEND_RECONCILE_CLOSE_CEILING_MS, SEND_RECONCILE_NET_TIMEOUTS,
  SEND_RECONCILE_DIAL_DEADLINE_MS, SEND_RECONCILE_GIVE_UP_MS, SEND_RECONCILE_SCAN_FACTOR,
  type SendReconcilePassDeps, type SendReconcilePassResult,
} from "./send-reconcile-pass.js";
export {
  SendService, sendService, SEND_STALE_AFTER_MS, SEND_UNVERIFIED_RECHECK_MS, SEND_UNVERIFIED_MIRROR_MS,
  SEND_SUBMISSION_CEILING_MS, SEND_COPY_DEADLINE_MS, SEND_COPY_GRACE_MS, SEND_COPY_RETRY_WAITS_MS,
  SEND_UPLOAD_DROPPED_SENTENCE, SEND_REFUSED_BY_SERVER_SENTENCE, type SendCopyTiming,
  SEND_COPY_OWED_BATCH, SEND_COPY_OWED_WAITS_MS, SEND_COPY_OWED_MAX_ATTEMPTS, SEND_COPY_OWED_PIECE_CHARS, type OwedCopiesResult,
  SEND_UNVERIFIED_PROBE_AT_MS, SEND_UNVERIFIED_PROBE_WINDOW_MS, inUnverifiedProbeWindow,
  SEND_ATTEMPT_CEILING_MS, SEND_TIMEOUT_SENTENCE, FORWARD_MAX_RAW_BYTES, FORWARD_MAX_PARTS, FORWARD_MAX_TOTAL_BYTES, readForwardParts,
  SEND_ATTACHMENT_MAX_TOTAL_BYTES, SEND_ATTACHMENT_FIELD_MAX_CHARS,
  SEND_MAX_ATTACHMENT_PARTS, SEND_MAX_RECIPIENTS, dedupeStagedIds,
  SEND_MIME_ENVELOPE_BYTES, SEND_STAGED_OBJECT_MAX_BYTES, SEND_UNMEASURED_MESSAGE_BYTES, attachmentBudgetFor,
  effectiveAttachmentCap, sendSurfaceFor, mailServerRefusalOf,
  type SendDeps, type SendResult, type SendAttachment, type SendInput, type MailServerRefusalKind,
  type StagedAttachmentSource,
  SEND_WITHDRAWN_SENTENCE, SEND_HELD_SENTENCE, SEND_AGAIN_HELD_SENTENCE, type SendWithdrawOutcome, type SendWithdrawResult,
} from "./send-service.js";
export {
  WorkflowsService, workflowsService,
  type CreateWorkflowBody, type PatchWorkflowBody, type RunIdempotency, type ListRunsOptions,
} from "./workflows-service.js";
// `proposals-service.js` is deliberately ABSENT. It is the only mail-shaped service that reaches
// for `@trafficflow/core`'s default barrel, because the proposer it wraps calls the classifier and
// the drafter. Re-exporting it here would pull the taxonomy and drafting prompts back into every
// artifact built from this entry point — which is the one thing this file exists to prevent.
// A host that wants proposals builds them from `@trafficflow/services`.
// Art. 17 erasure. Anonymisation, not DELETE — the reasoning is in the file.
// Blocking precondition for the "delete your account anytime"
// sentence on the landing page.

// ── SESSION RESOLUTION ONLY — see the header. Never `./auth/index.js`, which is the ceremony.
export {
  scryptHasher, generateToken, hashToken, sha256, StaticKeyProvider,
  type PasswordHasher, type KeyProvider,
} from "./auth/crypto.js";
export { DEFAULT_AUTH_CONFIG, makeAuthConfig } from "./auth/config.js";
// The keyed hash a throttle slot names an address by: the add-time probe keys its slots with it.
export { throttleKeysFor, type ThrottleKeys } from "./auth/throttle-keys.js";
export { resolveSession, sessionEmailVerifiedAt, type ResolvedSessionCore, type SessionScope } from "./auth/resolve-session.js";
export {
  allowedOrigins, assertOriginConfig, defaultOrigin, isAllowedOrigin,
  normalizeOrigin, tryNormalizeOrigin, resolveCeremonyOrigin,
} from "./auth/origins.js";
/* THE CONFIGURATION SHAPE ONLY, and from the leaf that holds it rather than from the ceremony's
 * module. `AuthDeps` is deliberately absent: it carries the transactional mailer, so exporting it
 * from this mail-half entry point would make every consumer of the entry point name the hosted
 * mail service. Nothing built from here constructs an auth service — it resolves a session, which
 * needs the configuration and no dependencies at all. */
export type { AuthConfig, SessionSurface } from "./auth/config-types.js";

export { screenerLearningSettings } from "./screener-learning-settings.js";
export { needsActionSettings } from "./needs-action-settings.js";
export { draftSavedAs } from "./draft-revision.js";
