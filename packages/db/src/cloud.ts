export { observeStatements, setStatementSink, type StatementClass } from "./statement-cost.js";
/**
 * `@trafficflow/db/cloud` — the HOSTED half: billing, credits, alerts, the AI spend gate, the
 * admin handle and its staff grants, plus the Cloud schema. Its own entry point because the
 * desktop engine consumes this package and SHIPS: on the root barrel, every mail-table import
 * also received billing and staff tables, and the first engine bundle failed its artifact census
 * on exactly that. The root barrel now carries the MAIL schema and shared primitives. The rule:
 * nothing that ships in the desktop engine may import this —
 * `test/desktop-engine-closure.test.ts` reads imports, `scripts/build-engine.mjs` censuses the
 * artifact; neither alone caught this.
 */

/* The Cloud TABLES themselves. They were reaching consumers through the root barrel's
 * `export * from "./schema.js"`; they belong here, beside the code that reads them. */
export * from "./schema-cloud.js";

/* A notice channel's id and word, as its opener and the door that takes a notice agree on them. */
export {
  MICROSOFT_MAILBOX_NOTICE_RESOURCE, NOTICE_CHANNEL_ID_CHARS, NOTICE_WORD_BYTES, NOTICE_WORD_CHARS, isNoticeChannelId, isNoticeWord, noticeWordDigest,
} from "./notice-channels.js";

/* The catch-up after a reopening: the worker plants it before its roster pass spends the anchor,
 * and `GET /account/access` tells it once. CLOUD-ONLY: the table is a cloud table. */
export {
  dropUntoldCatchUps, plantReopenedCatchUp, reopenAnchorOf, reopenedSyncBlockSet, untoldCatchUpOf, untoldCatchUpWhere,
} from "./reopen-catch-up.js";

/**
 * `schema` — the COMBINED object — and the postgres clients built over it, on THIS entry point
 * rather than the root. Drizzle's query builder is typed on the schema its handle was constructed
 * with, so a handle spanning both halves — the hosted API's, the worker's — needs the whole
 * object. That is a hosted need by definition: the desktop engine builds its own handle from
 * `mailSchema` (`apps/sidecar/src/db.ts`), and every one of these functions dials a `postgres://`
 * URL, which a local install does not have. Here and not on the root because a re-export is a
 * RUNTIME edge even when every consumer writes only `typeof schema` — see the closure rule at the
 * top of `index.ts`.
 */
export { schema } from "./schema.js";
export { POOLED_FAULT_MAX_CONNECTIONS, POOLED_WRITE_MAX_CONNECTIONS } from "./handle-table.js";
export {
  makeDb, closeDb, makeOwnedDb, makePooledDb, closePooledDbs, acquireCeilingHandle,
  WORKER_TIMEOUTS, WORKER_POOL_MAX,
  POOLED_TIMEOUTS, API_MAX_DURATION_MS, ROLE_DEFAULT_TIMEOUTS,
  POOLED_ACQUIRE_TIMEOUT_MS, SESSION_ACQUIRE_TIMEOUT_MS, POOLED_MAX_CONNECTIONS, POOLED_IDLE_TIMEOUT_S, PROCESS_IDLE_TIMEOUT_S,
  DbAcquireTimeoutError, isDbAcquireTimeout, DbConnectionCapError, isDbConnectionCap, DbParameterTypeError,
  freshConnectProbe, type FreshConnectReading,
  BindLimitError, MAX_BIND_PARAMETERS, withBindLimit, FlightClosedError,
  type OwnedDb,
} from "./client.js";

/**
 * THE LOCK'S CONTRACT: the settings and readers a binding names its account and key through, every
 * table's class, each locked table's policies by role and verb, the deadlines by role name, and the
 * horizons the worker's prunes and policies share. Data only; the setup's step that makes them is
 * on `/admin`.
 */
export {
  API_ROLE, WORKER_ROLE, RUNTIME_LOGINS, PLANE_ROLE, OPTIONAL_POLICY_ROLES, POLICY_ROLES,
  ACCOUNT_SETTING, KEY_SETTING, READER_SCHEMA, ACCOUNT_READER, KEY_READER, STAFF_DOOR_KEY,
  POLICY_COMMENT_TAG, LOCK_MARKER, LOCK_READERS, readerStatement,
  type RuntimeLogin, type OptionalPolicyRole, type PolicyRole, type LockReader,
} from "./row-security/names.js";
export {
  OPERATIONS_TABLES, STAFF_TABLES, KEYED_TABLES, KEYED_WRITES, UNOWNED_TABLES, WORKER_WIDE_READ,
  PLANE_READS, PLANE_APPENDS, NOTICE_FAMILY, ACCOUNT_BY_ID, PASS_ROSTERS,
  tableClass, accountColumnOf, serverTables, lockedTables, adminReadTables, policiesOfTable, policyList,
  policiesFor, policiesNaming,
  type TableClass, type PolicyVerb, type PolicyRow, type PassRosterTable,
} from "./row-security/policies.js";
export { ROLE_DEADLINES, deadlineText } from "./row-security/deadlines.js";
/**
 * The account's three views of the lock: their list, their names and the statement the setup makes each with; and
 * how each index the lock could take from a read is read: through a view, small, or kept (the search ruling).
 */
export {
  ACCOUNT_VIEWS, VIEW_CHECK_OPTION, readerCondition, viewName, viewStatement, type AccountView, INDEX_READS, type IndexRead,
} from "./row-security/views.js";
/**
 * Which relations a pool's index-driven reads name: the one catalog read, asked once per pool handle, the line a
 * pool says and the road the health line reads; and the views' answer. The shape and the tables' answer are the root's.
 */
export {
  accountRows, accountRowsAnswered, accountRowsLine, ACCOUNT_ROWS_SQL, ACCOUNT_VIEW_RELATIONS,
  type AccountRowsExecutor, type AccountRowsOptions,
} from "./row-security/account-road.js";
/** The lock's check: its reading of the catalog, the verdict a handle is built on, and the health line. */
export {
  lockVerdict, readLock, runtimeLock, lockHealthLine, type LockVerdictWord, type LockReading, type LockHealthLine,
} from "./row-security/check.js";
export type { LockMarker, LockFacts } from "./row-security/census.js";
export { HORIZONS, horizonOf, horizonVerbs, intervalOf, type Horizon, type HorizonConstant } from "./horizons.js";

/**
 * The `/events` per-instance LISTEN fan-out — one session-mode connection, many streams.
 *
 * Extracted from `apps/api-vercel/src/wake-hub.ts` (which re-exports it unchanged) the day a
 * second long-running host needed the same hub; see `change-wake.ts` for the invariant. Cloud
 * entry point because it dials a `postgres://` URL, which no shipped local engine has.
 */
export {
  makeChangeWakeHub, IDLE_CLOSE_MS as WAKE_IDLE_CLOSE_MS, RETRY_AFTER_MS as WAKE_RETRY_AFTER_MS,
  type ChangeWakeFanout,
} from "./change-wake.js";

/**
 * The cross-process cap on concurrent IMAP connections per mailbox.
 *
 * Not a billing or identity concern, and here anyway: it counts through `auth_throttle`, a table
 * the CLOUD journal creates. The mail journal has no such table, so a local database cannot
 * satisfy this module however the imports are arranged.
 */
export {
  acquireImapSlot, releaseImapSlot, imapAdmissionKey, probeRowsOfAccount,
  spendProbeBudget, PROBE_BUDGET, HOSTED_IMAP_ADMISSION,
  recordImapRefusal, imapRefusalsInWindow,
  IMAP_ADMISSION_NAMESPACE, IMAP_ADMISSION_WINDOW_MS,
  IMAP_REFUSAL_KEY, IMAP_REFUSAL_WINDOW_MS,
  type ImapSlotInput,
} from "./imap-admission.js";




/**
 * Cloud 0009 — Exchange/M365 OAuth2 onboarding. Two stores, both hosted-only:
 *
 *  · the CEREMONY (`oauth-ceremony.ts`) — mint / consume-once / prune. The consume is the redirect
 *    flow's whole replay defence and there is exactly one writer of `consumed_at`.
 *  · the operator's APPLICATION REGISTRATION (`oauth-config.ts`) — one resolver called by BOTH the
 *    API and the worker, so the two can never sign with different clients, with env as the
 *    bootstrap and one precedence rule.
 */
export {
  createOAuthCeremony, consumeOAuthCeremony, oauthCeremonySpentBy, pruneOAuthCeremonies,
  OAUTH_CEREMONY_TTL_MS, OAUTH_CEREMONY_RETENTION_MS,
  type OAuthCeremonyRow, type CreateOAuthCeremonyInput,
  type ConsumeOAuthCeremonyInput, type ConsumeOAuthCeremonyOutcome,
  /*
   * Cloud 0027 — the DEVICE-CODE ceremony's four arms, exported beside the redirect flow's because
   * they live in one module and share one law each way: `readDeviceCeremony` writes nothing, and
   * `claimDeviceCeremony` is the only writer of that table's `consumed_at`, exactly as
   * `consumeOAuthCeremony` is of the redirect table's. The separation is the security property —
   * see the module's own header for why one table with a flag would not be.
   */
  deviceCeremonyKey, createDeviceCeremony, readDeviceCeremony, leaseDeviceCeremonyPoll,
  noteDeviceCeremonySlowDown, claimDeviceCeremony, pruneDeviceCeremonies,
  DEVICE_CEREMONY_RETENTION_MS,
  type DeviceCeremonyRow, type CreateDeviceCeremonyInput, type ReadDeviceCeremonyOutcome,
} from "./oauth-ceremony.js";

export {
  readOAuthProviderConfig, writeOAuthProviderConfig, resolveOAuthProviderConfig, webRedirectUri,
  rotateMailboxOAuthSecret,
  MICROSOFT_PROVIDER, MS_OAUTH_ENV, MS_OAUTH_ENV_ALIASES, msOAuthEnv, MS_DEFAULT_SCOPES,
  type Decrypt, type OAuthProviderConfigRow, type WriteOAuthProviderConfigInput,
  type ResolvedOAuthConfig, type ResolveOAuthConfigInput, type MsOAuthBootstrap,
  type OAuthConfigSource, type OAuthConfigGap,
} from "./oauth-config.js";

export {
  evaluateAlerts, runAlertPass, deliver, webhookAlertSink, nodePostJson, renderAlertText,
  writeHeartbeat, claimHeartbeat, refreshHeartbeat, clearHeartbeat, markHeartbeatStopping, humanAge,
  listStuckSends, listOpenAlerts, listLatestResolvedAlerts,
  selectOpenAlerts, selectLatestResolvedAlerts,
  newDeliveryStreak, newSinkStreak, redactEndpoint, classifyTransportError, sinkHealthOf,
  alertSignature, firingToLog, alertClass, incidentsOf, signalsOf,
  alertDriverStatuses, platformSignalWindow, CLOUD_JOURNAL_HEAD_WHEN,
  pruneAlertDriverGaps, ALERT_DRIVER_GAP_RETENTION_DAYS, ALERT_DRIVER_GAP_WINDOW_MS,
  DEFAULT_ALERT_THRESHOLDS, DEFAULT_ALERT_REPEAT_MS, DEFAULT_ALERT_RENOTIFY_UNCHANGED_MS,
  DEFAULT_CRITICAL_HOURLY_PAGES, DEFAULT_ALERT_FLAP_FLOOR_MS,
  SCOPED_ALERT_KINDS, ALERT_KIND_ARMS, alertKindArms, DRIVER_NEVER_RAN, evaluateAlertsWithScope,
  isSchemaBehind, dbUnreadableAlert, accountSinkDelivery,
  alertSchemaReadable,
  SIGNAL_BUCKET_MS,
  DEFAULT_CLAIM_TTL_MS,
  DEFAULT_SINK_FAILURE_ESCALATION, UNDELIVERABLE_REPEAT_MS, pagerVerdictOf, refusingAlertSink,
  planeOpsStateLine, type PlaneOpsState, type PlaneOpsFault,
  type PagerVerdict, type SinkStreakReading, type ApiCronReading,
  type Alert, type AlertKind, type AlertSeverity, type AlertThresholds, type AlertSink,
  type AlertNotifyContext, type AlertPassOptions, type AlertPassResult, type EvaluateOptions, type ActiveSignalSource,
  type HeartbeatInput, type HeartbeatRefresh, type HeartbeatLock, type PostJson, type AtCapAccount,
  type StuckSendRow, type AlertDeliveryResult, type DeliveryStreak, type SinkEscalation,
  type AlertSinkOutcome, type SinkOutcome, type DeliveryReport, type SinkStreak,
  type SinkDegradation, type AlertSinkHealth,
  type AlertClass, type AlertDriver, type AlertDriverStatus, type PlatformSignalWindow,
  type AlertKindArms, type EvaluationScope, type NeverRanFacts, type UnreadReason,
  type AtCapReading, type AccountsAtCapReader, renderResolvedText, apiFaultRateText,
} from "./alerts.js";

/* What the hosting platform served (cloud 0030): the 5xx poll's port and pass, beside the rows they
 * write. Here so the worker, which may import only core and db, runs it with its own credential. */
export {
  makePlatformSignalPort, runPlatformSignalPass, railwaySignalSource, SAMPLE_CAUSES,
  VERCEL_REQUEST_LOGS_URL, DEFAULT_SIGNAL_PROJECTS, SSE_DISABLED_REFUSAL,
  SIGNAL_PAGE_BUDGET, SIGNAL_WINDOW_MS, SIGNAL_SETTLE_MS, SIGNAL_WALL_CLOCK_MS, SIGNAL_RETENTION_MS,
  type SignalProvider, type SampleCause, type PlatformSignalPort, type PlatformSignalFetch,
  type PlatformSignalRow, type PlatformSignalEnv, type DeliberateRefusal,
  type PlatformSignalPassReport, type PlatformSignalPassOptions,
} from "./platform-signals.js";

/* Who is at their storage cap, read for the two alert drivers, and the one reader bag a host
 * composes for them. CLOUD-ONLY: the reader reads a table and asks the entitlements program. */
export {
  accountsAtCapOf, alertReadersOf, AT_CAP_READ_LIMIT, AT_CAP_READ_BOUND, ALERT_PARKED_READ_BOUND,
  type AlertReaders,
} from "./at-cap-reader.js";

/* A mailbox whose provider refuses its sign-in, as its person's mail (cloud 0114) and the operators' alert read it. */
export {
  MAILBOX_RETRY_MAX_MS, SIGN_IN_REFUSAL_KEPT_MS, SIGN_IN_REFUSED_FOR_MS, noteRefusedSignIn, refusedForAnHour,
  standingRefusals, tendRefusedSignIns,
} from "./refused-sign-in.js";
export { refusedSignInsOf, type RefusedSignInsReader } from "./refused-sign-in-reader.js";

/* A lower storage limit waits 14 days (cloud 0055): every metered cap reader applies the hold. */
export {
  heldStorageLimitOf, nextStorageHold, planOwn, preservesTrialBodies, storageHoldsOf, storageLimitFrom, storageLimitReason, utcDayCeil,
  STORAGE_DROP_GRACE_MS, type StorageHold, type StorageLimit,
} from "./storage-hold.js";

/* The storage estimate, the card and its dismissal, the mail switch (cloud 0057). */
export {
  storageEstimateOf, storageSharesOf, DEFAULT_LETTER_TEXT_BYTES, ESTIMATE_MEASURED_MIN_LETTERS,
  type EstimateMailbox, type MailboxEstimate, type StorageEstimate,
} from "./storage-estimate.js";
export {
  isStorageCardLevel, storageCardHidden, storageCardLevelOf, storageCardOf, storageDismissalOf,
  STORAGE_CARD_FULL_SNOOZE_MS, STORAGE_CARD_LEVELS, STORAGE_CARD_NEAR_RATIO,
  type StorageCardDismissal, type StorageCardFacts, type StorageCardLevel,
} from "./storage-card.js";
export {
  recordStorageDismissal, setStorageMail, storageEstimateFactsOf, storagePrefsOf, storageReadingOf,
  type StorageEstimateFacts, type StorageEstimateMailbox, type StoragePrefs, type StorageReading,
} from "./storage-account.js";

/* The billing plane's own failures (`POST /v1/ops`): the reader the alert drivers run and the parser
 * that holds its answer to the wire contract. CLOUD-ONLY: the reader dials the program. */
export {
  parsePlaneOps, planeOpsReaderOf,
  type PlaneOpsAlert, type PlaneOpsAnswer, type PlaneOpsPass, type PlaneOpsReader, type PlaneOpsReading,
  type PlaneOpsSeverity, type PlaneOpsVerdict,
} from "./plane-ops.js";

export {
  resendAlertSink, RESEND_EMAILS_URL, type ResendAlertSinkConfig,
  renderAlertMail, renderDigestMail, ALERT_MAIL_SCHEDULE, alertIdempotencyBucketMs,
  type AlertMail, type AlertMailInput,
} from "./alert-mail.js";

/* The pager's last resort when the database is gone or unusable: the classifier, the paging state, the heartbeat. */
export {
  AlertDatabaseReadError, readAlertDatabase, evaluationUnderDeadline, isAlertDatabaseUnreadable,
  ALERT_DB_FIRST_READ_MS, ALERT_DB_HANDLE_MS, ALERT_DB_EVALUATE_MS, ALERT_DB_DEADLINE_CODE,
  type AlertDatabaseOp,
} from "./alert-db-fault.js";
export {
  newLastResortState, lastResortFailed, lastResortSucceeded, lastResortLogLines,
  LAST_RESORT_ENTRY_AFTER, LAST_RESORT_REPAGE_MS,
  type LastResortState, type LastResortContext, type LastResortReport, type LastResortLogLine,
} from "./alert-last-resort.js";
export {
  alertHeartbeatFor, heartbeatLogLine, nodeHeartbeatGet, ALERT_HEARTBEAT_TIMEOUT_MS, ALERT_HEARTBEAT_VAR,
  type AlertHeartbeat, type HeartbeatGet, type HeartbeatOutcome, type HeartbeatLogMemory,
} from "./alert-heartbeat.js";

/* What the operator's mail carries: pages for what is down or at risk, a daily digest for the rest. */
export {
  MAIL_POLICY, PAGE_ROUTE_PREFIXES, mailVerdictOf, mailCooldownMs, isLoneRowlessPage, policyKeyOf, DIGEST_MAX_LINES,
  SYNC_LAG_PAGE_ACCOUNTS, renderDigestInput, type AlertDigest, type DigestLine, type MailVerdict,
} from "./alert-mail-policy.js";

/* The API's own 5xx record (cloud 0033). CLOUD-ONLY — `index.ts` does not carry it, because the
 * table does not exist in a local install and the recorder reaches it through a port. */
export {
  recordApiFault, recordApiFaultBatch, entitlementsFaultRow, apiFaultWindow, poolerRefusalsInWindow,
  pruneApiFaults, faultClassOf, entitlementsFaultRecorder,
  API_FAULT_RETENTION_MS, POOLER_REFUSAL_ERROR_CLASS, POOLER_REFUSAL_ERROR_CLASSES, OUTLIVED_REQUEST_ERROR_CLASS,
  ENTITLEMENTS_FAULT_GRAIN, ENTITLEMENTS_FAULT_ROUTE_PREFIX,
  type ApiFaultInput, type ApiFaultArm, type ApiFaultRouteCount, type FaultRecorderLog,
} from "./api-faults.js";

/* Retention (mail 0122). CLOUD-ONLY: the prunes are the hosted worker's, and the
 * module names `auth_events`, which a local install does not have. */
export {
  changeLogHorizon, pruneChangeLogForAccount, retentionAccountsAfter,
  pruneAuditLog, pruneAuthEvents, pruneConnectAttempts, pruneSignInRecords, emptySignInRetention,
  CHANGE_LOG_RETENTION_GRACE_MS, CHANGE_LOG_HOLDBACK_LIVE_MS,
  AUDIT_LOG_RETENTION_MS, AUTH_EVENTS_RETENTION_MS, CONNECT_ATTEMPTS_RETENTION_MS, SIGN_IN_RECORD_RETENTION_MS,
  SIGN_IN_SESSION_BATCH, SIGN_IN_RETENTION_DEADLINE_MS,
  type SignInRetentionResult, type SignInRetentionOptions,
  RETENTION_ACCOUNTS_PER_TICK, RETENTION_DELETE_BATCH, RETENTION_BATCHES_PER_ACCOUNT,
  type ChangeLogPruneResult,
} from "./retention.js";

export {
  expiredFingerprintAccounts, pruneSendFingerprints, SEND_FINGERPRINT_PRUNE_BATCH, SEND_FINGERPRINT_RETENTION_MS,
} from "./send-fingerprints.js";

/* A spend that bought nothing, as a durable obligation (cloud 0036). CLOUD-ONLY, and the writers
 * reach it through `RefundObligationPort` for the reason `api_faults` does: the table does not
 * exist in a local install and the drafting path is inside the desktop engine's import closure. */
export {
  recordRefundObligation, settleRefundObligation, claimRefundObligations, dueRefundObligations,
  noteRefundObligationFault, pendingRefundObligations, refundObligationsOn,
  REFUND_OBLIGATION_LEASE_MS, REFUND_OBLIGATION_BATCH,
  type ClaimedRefundObligation,
} from "./refund-obligations.js";

/* The passkey ceremony table's retention (cloud 0034) — the bounded, opportunistic prune the
 * three ceremony START doors call. CLOUD-ONLY, like the table itself. */
export {
  pruneWebauthnChallenges,
  WEBAUTHN_CHALLENGE_RETENTION_MS, WEBAUTHN_CHALLENGE_PRUNE_LIMIT,
} from "./webauthn-challenges.js";

/**
 * The PUSH arm — the pager's second vendor. Same seam, same `PostJson`, a different company,
 * a different credential and a different delivery channel from the mail arm above; the whole
 * argument is in the module's own header.
 */
export {
  telegramAlertSink, TELEGRAM_API_ORIGIN, TELEGRAM_TEXT_LIMIT,
  type TelegramAlertSinkConfig,
} from "./alert-push.js";

/* Alert drills (cloud 0051): every kind sent once through a driver's sinks, and the acknowledgement. */
export {
  drillKinds, drillEnvironment, drillAlerts, drillAckUrl, isDrillToken, usableAckBase,
  startDrillRun, deliverDrill, recordDrillOutcomes, takeQueuedDrill, drillAckState, ackDrill, listDrillRuns,
  DRILL_MIN_INTERVAL_MS, DRILL_REQUEST_TTL_MS, DRILL_ACK_TTL_MS, DRILL_OUTCOMES, DRILL_ACK_PATH,
  ALERT_DRILL_LOCK_CLASS,
  type DrillOutcome, type DrillStart, type DrillStartInput, type DrillDelivery, type QueuedDrill,
  type DrillAckState, type DrillRunSummary, type DrillMessageSummary,
} from "./alert-drill.js";







/* The account-level AI off switch (migration 0022) — its OWN module, because the switch is the
 * product on every deployment while the metering that consults it is one operator's concern. */
export { aiEnabledFor, getAiAnswer, getAiEnabled, setAiEnabled } from "./ai-settings.js";


/**
 * The content-blind STAFF handle (staff can never read mail content). Runtime surface: `apps/api-vercel` builds
 * the factory at cold start and the staff routes await it per request.
 */
export {
  adminDbFor, assertContentBlind, attestStaffDbFault, resetAdminDbs, NotContentBlindError,
  CONTENT_BLIND_PROBE, CONTENT_BITE_TESTS, DENIED_SQLSTATE,
  type AdminDb, type ContentBlind,
} from "./admin-db.js";
/**
 * The roster handle: the worker's role in the API process, for passes that read across accounts, minted only by its
 * factory, attested at first use, no fallback.
 */
export {
  rosterDbFor, assertRoster, NotRosterError, ROSTER_ROLE,
  type RosterDb, type Roster, type RosterExpectation, type RosterVerdict,
  passRosterFor, type PassRoster, type PassRosterRow,
} from "./roster-db.js";

/**
 * The ONE allowlist, and the census that measures a role against it. Imported by the
 * boot attestation above and by `test/staff-role.pg.test.ts`, so the thing
 * production attests and the thing CI asserts are the same object and cannot drift apart.
 */
export {
  STAFF_ROLE, STAFF_ROLE_LIVE_IN_PRODUCTION, STAFF_SCHEMAS, STAFF_ADMIN_VIEWS,
  STAFF_CAPABILITY_SQL,
  STAFF_SELECT_GRANTS, STAFF_TABLE_GRANTS, STAFF_SCHEMA_GRANTS,
  asCapabilities, describeCapability, staffCapabilityExcess, staffCapabilityShortfall,
  type StaffCapability,
} from "./staff-grants.js";

/**
 * CRYPTO-4 — the KEK re-wrap pass, and the census that licenses retiring a version.
 *
 * On THIS entry point and not the root, and the reason is the closure rule at the top of
 * `index.ts` rather than layering: the registry names four Cloud tables, so the module reaches
 * `schema-cloud.js` and a re-export from the root barrel would put the hosted schema back into
 * the desktop engine's bundle. A local install has no `totp_secrets` and no staff table.
 */
export {
  runKekRewrap, kekRewrapCensus, formatCensus,
  kekRetiredReferences, retiredVersionInUseFault, retiredVersionUnreadFault, formatRetireStep,
  WRAPPED_SECRET_SITES, REWRAP_BATCH_LIMIT,
  type WrappedSecretSite, type RewrapKeyProvider, type KekRewrapDeps, type KekRewrapResult,
  type KekRewrapCensus, type SiteCensus, type RewrapFailure, type RewrapFailureReason,
  type RewrapEvent, type RewrapHooks, type RetiredKekReferences, type RetireStepInput,
} from "./kek-rewrap.js";

/**
 * Attachment staging — the hosted send's direct-upload transport (cloud 0015): the rows, the
 * bucket, and the retention sweep over both. HOSTED-ONLY by construction, not convention: a local
 * install runs the send handler beside its own SMTP dial, so there is nothing to stage around,
 * and the table is created by the cloud journal, so a desktop database has no such table however
 * the imports are arranged. The object half is here and not in `packages/services` because the
 * sweep runs in the WORKER's maintenance slot and the worker's runtime closure is `core` + `db`
 * (pinned by its dependency test). The send-facing half — mapping a failed read onto an HTTP
 * status — stays in `packages/services`.
 */
export { DRAFT_FILE_GRACE_MS, sweepDraftFiles, type DraftFilesSweep } from "./draft-files-sweep.js";
export {
  createStagingTicket, createStagingTicketWithinQuota, outstandingStagingUsage, stagingTicketId,
  readStagingTickets, expiredStagingTickets, deleteStagingTickets,
  attachmentStagingExpiry, ATTACHMENT_STAGING_TTL_MS, STAGED_CONTENT_DIGEST_RE,
  makeSupabaseStagingStorage, makeS3StagingStorage, s3StagingObjectUrl, stagingObjectPath,
  sweepExpiredStaging, drainExpiredStaging, sweepExpiredStagingFor,
  reconcileStagingOrphans, reconcileStagingOrphansFor, stagingTicketsPresent, stagingTicketIdOf,
  STAGING_ORPHAN_MIN_AGE_MS, STAGING_RECONCILE_PAGE, STAGING_RECONCILE_MAX_OBJECTS,
  STAGING_RECONCILE_DEADLINE_MS, StagingListingUnsupportedError,
  StagedObjectTooLargeError, AttachmentStagingStorageError,
  STAGING_SWEEP_BATCH, STAGING_SWEEP_MAX_ROWS, STAGING_SWEEP_DEADLINE_MS,
  STAGING_MAX_OUTSTANDING_TICKETS, STAGING_MAX_OUTSTANDING_BYTES,
  STAGING_QUOTA_LOCK_CLASS, DEFAULT_STAGING_QUOTA, S3_UPLOAD_GRANT_TTL_SECONDS,
  type StagingTicket, type StagingTicketInput,
  type StagingMintOutcome, type StagingQuota, type StagingQuotaRefusal, type StagingUsage,
  type ExpiredStagingTicket, type StagingDrainResult, type StagingReconcileResult,
  type StagedObjectListing, type StagedObjectPage,
  type AttachmentStagingStorage, type AttachmentStagingStorageConfig,
  type S3StagingStorageConfig,
} from "./attachment-staging.js";

/**
 * HOW THE ORGANIZER STANDS — read from `worker_heartbeats`: when its last pass finished, for the filing
 * strip's "the last pass finished N seconds ago" clause (mail 0097), and whether fetching is behind,
 * for `MailboxDTO.fetching` and the pull answer.
 *
 * On THIS entry point and not the root barrel for the closure rule the root barrel's own header
 * states: `worker_heartbeats` is a Cloud table, and `packages/services/src/mailbox-service.ts` —
 * which renders the fields — is inside the desktop engine's import graph. The hosted compositions
 * pass `organizerStandingReader` as `MailboxServiceDeps.organizerStanding`; the local tiers pass
 * nothing and the fields are null, which the client renders as silence.
 */
export {
  readOrganizerStanding, organizerStandingReader, fetchingBehind, type OrganizerStanding,
} from "./organizer-cycle.js";

/**
 * The operator's one mailbox write — clearing a quarantined mailbox's durable retry backoff so
 * the sync leader re-dials it. Here rather than on the root barrel because it writes `audit_log`,
 * a Cloud table.
 */
export {
  resyncMailbox, type MailboxResyncWrite, type MailboxResyncOutcome,
} from "./mailbox-resync.js";

/** The staff billing link's claim and its hand-back (cloud 0050): the notice ledger and the staff audit. */
export {
  claimBillingLink, handBackBillingLink, BillingLinkAuditError, BILLING_LINK_CAP, BILLING_LINK_WINDOW_MS,
  type BillingLinkClaim, type BillingLinkClaimInput,
} from "./billing-link.js";

/** How connecting a mailbox ended (cloud 0054): the closed words and the fenced, capped writer. */
export {
  recordConnectAttempt, CONNECT_DOORS, CONNECT_PRESETS, CONNECT_REASONS, CONNECT_ATTEMPTS_PER_DAY,
  type ConnectAttemptRow, type ConnectDoorWord, type ConnectPreset, type ConnectReason,
} from "./connect-attempts.js";

/** Gmail by "Sign in with Google", counted against the unverified project's lifetime cap. */
export {
  googleMailSignInsUsed, googleMailSignInHeld, googleMailSeatsTakenLocked, recordGoogleMailSignIn,
  GOOGLE_MAIL_SIGN_IN_EVENT, GOOGLE_MAIL_SIGN_IN_CAP, GOOGLE_MAIL_SIGN_IN_WARN_AT,
} from "./google-mail-seats.js";
export type { GoogleMailSeatKeyProvider } from "./google-mail-seats.js";

/* THE SPEND VOCABULARY IS NOT RE-EXPORTED HERE, and the absence is load-bearing.
 *
 * `ledger-source.ts` and `ai-gate-port.ts` are leaves the DESKTOP ENGINE compiles, and the
 * engine census derives its refusal list from this file's own `from "./x.js"` specifiers — so a
 * line here naming either leaf makes it a hosted module and refuses the artifact. Measured: one
 * such line refused the build, naming the leaf's own compiled output as a private input.
 *
 * The ROOT barrel carries the whole vocabulary (`index.ts`, beside its own argument for why),
 * and hosted code imports it from there like every other caller. */

/**
 * THE ANSWER to the entitlements port (`@trafficflow/db#EntitlementsPort`): the HTTP client of an
 * entitlements program.
 *
 * On this entry point and not the root barrel because it reaches the network, and the engine
 * census refuses it in the desktop artifact. The port TYPE is on the root barrel, which is what
 * lets a host with no such program name the member it fills with `UNMETERED`.
 */
export {
  makeEntitlementsClient, ENTITLEMENTS_CALL_BUDGET_MS, ACCESS_TTL_MS, CALL_FAULT_UNRECORDED,
  PRICE_PROBE_ACCOUNT, PRICE_PROBE_BUDGET_MS,
  type EntitlementsClient, type EntitlementsClientConfig, type EntitlementsFetch, type CallFault,
  type EntitlementsPath, type UsageUnrecorded,
} from "./entitlements-client.js";

/**
 * THE SUGGEST-OWED MARK (cloud 0039) — ingest's "this account is owed a suggest visit", the
 * cycle's owed-first read, and the retire after the visit. Cloud entry point because the table is
 * the hosted worker's scheduling priority; the standalone engine's pass is drain-driven and never
 * imports this.
 */
export {
  markScreenerSuggestOwed, owedSuggestAccounts, clearScreenerSuggestOwed,
  type SuggestOwedRow,
} from "./screener-suggest-owed.js";

/**
 * The tokens of an erased account, kept by hash (cloud 0043): written by `deleteAccount`, read by
 * the hosted session door, pruned by the worker. See `erased-bearers.ts`.
 */
export { recordErasedBearers, erasedBearerAccount, pruneErasedBearers, ERASED_REFRESH_KEEP_DAYS } from "./erased-bearers.js";
/** The notice rows an erased account still has (cloud 0052), pruned by the worker ten years on. */
export { pruneErasedNotices, ERASED_NOTICE_KEEP_YEARS } from "./erased-notices.js";
export { pruneAuthThrottle, AUTH_THROTTLE_RETENTION_MS, KNOWN_CLIENT_RETENTION_MS } from "./auth-throttle-prune.js";
/** Which of the two counter tables a key lives in (cloud 0101), and the families that decide it. */
export {
  COUNTER_KEY_FAMILIES, COUNTER_PREFIXES_THAT_LEFT, familyOf, parentIdOf, carriesAnAddress,
  type CounterKeyFamily, type CounterKeyClass, type CounterKeyParent,
} from "./counter-keys.js";
export {
  counterHome, counterAccount, namesARow, CounterKeyRefused, type CounterHome, type CounterTable,
} from "./account-counters.js";
// The server-side transport: `node:tls` and a raw `pg_stat_ssl` read, so never on the root entry
// the desktop engine and the phone bundle load (`dialect-census.test.ts`).
export {
  pgTlsOptions, pgTransportOf, pgTransportReason, verifiedHandshakes, PgTransportRefusedError,
  POOLER_ROOT_CA, type PgTransport,
} from "./pg-tls.js";
export { readDbTls, type DbTlsReading } from "./pg-tls-reading.js";
export * from "./client-reports.js";
