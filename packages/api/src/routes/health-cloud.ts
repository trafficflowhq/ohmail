import {
  MAIL_SCHEMA_MARKERS, SCHEMA_INDEX_MARKERS, SCHEMA_CHECK_MARKERS,
  MAIL_CHECK_DEFINITION_MARKERS, MAIL_FUNCTION_MARKERS, SCHEMA_FK_MARKERS, MAIL_COLUMN_TYPE_MARKERS,
  MAIL_SCHEMA_MARKER_JOURNAL_TAG, type SchemaMarker, type CheckDefinitionMarker,
  type FunctionDefinitionMarker, type ForeignKeyMarker, type IndexMarker,
} from "./health-markers.js";
import { registerSchemaCensus } from "./health-census.js";

/**
 * The hosted half of the schema-marker census — separated from `health.ts` because of what it is,
 * not what it weighs. The entries are Cloud table and column names, and `health.ts` is mounted by
 * the local route table bundled into the shipped desktop engine, so while these lived there the
 * artifact a stranger downloads carried `staff_users.password_hash` as live data — the same
 * disclosure the `@trafficflow/db` barrel split closed on the import side. Nothing local imports
 * this file: the hosted composition passes {@link CLOUD_TIER_MARKERS} and {@link
 * EXPECTED_MARKERS} through `HealthConfig`, and a host that declares the full tier without them
 * is a configuration fault, never a quieter probe.
 */
/**
 * The cloud half — every marker whose column is created by `packages/db/drizzle-cloud`.
 *
 * This is the list that reports the mail-committed / cloud-failed state: every one of these is
 * absent while a cloud pass is incomplete, so the deployment answers `503 schema_incomplete`
 * instead of serving requests that would 500 on a missing table.
 */
export const CLOUD_SCHEMA_MARKERS: ReadonlyArray<SchemaMarker> = [
  ["platform_signals", "traffic"],
  ["worker_heartbeats", "awaiting_sign_in"],
  ["worker_heartbeats", "stopping_at"],
  ["client_reports", "count"],
  ["worker_heartbeats", "beat_at"], // cloud 0003_observability (legacy 0019)
  // cloud 0004_waitlist_invites (legacy 0020) — TWO markers, not one, because the migration
  // created two independent tables and the funnel breaks differently depending on which is
  // missing: without `waitlist` the landing's signup 500s, without `invites` nobody can register
  // at all. `invites.code_hash` is the column the single-use consumption keys on
  // (`UPDATE … WHERE code_hash = $1 AND consumed_at IS NULL`), so it is the one a query actually
  // reads, which is the rule this whole list follows.
  ["waitlist", "email"],
  ["invites", "code_hash"],
  // cloud 0005_invite_revocation (legacy 0021) — `revoked_at` is the column, not the index,
  // because this probe reads `information_schema.columns`. It is enough: that is one migration,
  // so a database with this column has also taken `users_email_unique_idx`, and a database that
  // has not taken it at all fails here rather than at the first invite an operator revokes.
  ["invites", "revoked_at"],
  // cloud 0007_staff_users — two markers: the migration created two independent tables that fail
  // differently. Without `staff_users` there is nobody to sign in as; without `staff_sessions`
  // the sign-in succeeds and every later request is anonymous again — a console that will not
  // stay signed in rather than a missing migration. The columns are the ones a query reads
  // (`password_hash` by every sign-in, `token_hash` by `resolveStaffSession`), never `id`: a
  // primary key exists the moment the table does.
  ["staff_users", "password_hash"],
  ["staff_sessions", "token_hash"],
  // cloud 0009_mailbox_oauth — two markers, two independent tables that fail differently: without
  // `mailbox_oauth_ceremonies` the start route 42P01s on the insert; without
  // `oauth_provider_config` the resolver's first read 42P01s and the flow reports "not
  // configured" on a deployment whose environment carries a good registration — the more
  // dangerous one, since it presents as a configuration mistake. The columns are the ones a query
  // touches: `consumed_at` is what the single-use consume predicates on, `client_secret_enc` is
  // what the resolver decrypts.
  ["mailbox_oauth_ceremonies", "consumed_at"],
  ["oauth_provider_config", "client_secret_enc"],
  // cloud 0027_oauth_device_ceremonies — one marker for the device-code door's table. Without it
  // the start route 42P01s on the insert after it has already asked Microsoft for a grant, so the
  // person is never shown the code for a ceremony that now exists at Microsoft's end.
  // `poll_interval_ms` and not the PK: `state` exists the moment the table does; the interval is
  // what the poll lease's predicate reads — pick the column a query touches.
  ["mailbox_oauth_device_ceremonies", "poll_interval_ms"],
  // cloud 0010_desktop_link_pkce — ONE marker, because the migration adds ONE column. It is the
  // column the desktop handoff CLAIM predicates on, which is the rule every marker above follows:
  // pick what a query touches. A database missing it does not merely lose the deep-link path — the
  // claim's `WHERE … challenge_hash IS NULL` 42703s, so the RETYPE path fails too, and it fails
  // with an undefined-column error on a public route rather than with a refusal anybody can read.
  ["login_tokens", "challenge_hash"],
  // cloud 0015_attachment_staging — the hosted send's upload tickets. ONE marker, because the
  // migration creates ONE table, and the column is the one a QUERY touches rather than the PK:
  // every read is `WHERE account_id = $1 AND id = ANY($2)`, and `id` exists the moment the table
  // does, so it cannot distinguish a complete table from a half-applied one.
  //
  // The absence is NOT silent the way an index's would be, which is why the column class is the
  // right one here (0013 and 0014 needed new classes precisely because they had no column to
  // probe): without this table `POST /attachments/staging` 42P01s on its insert and every send
  // over the inline ceiling fails at the upload step. A 503 at the deploy gate is the better
  // version of that.
  ["attachment_staging", "expires_at"],
  // cloud 0017_oauth_code_twofa_provenance — the authorizing session's real `last_twofa_at`,
  // carried across the native PKCE hop; the migration IS this column. The absence is silent: the
  // failure is INSERT-shaped on a route the shipped clients do not call, so `GET
  // /oauth/authorize` would 500 unseen while the property the column holds was simply absent. A
  // 503 at the deploy gate is how that becomes visible before deployment rather than never.
  ["oauth_auth_codes", "twofa_at"],
  // cloud 0018_invites_confers_verified — does redeeming this invite prove address control?
  // One added column, `NOT NULL DEFAULT true`, and the default is what makes the marker
  // load-bearing rather than decorative: on a database missing this migration the register
  // path's SELECT-through-drizzle 42703s loudly, but the PAIRING redeem's insert — the one
  // writer that must set FALSE — would also 42703, and the tempting "fix" on such a host is to
  // stop writing the column, which resurrects the exact verification forgery the column exists
  // to close. A 503 at the deploy gate forecloses the whole path.
  ["invites", "confers_verified"],
  // cloud 0025_alert_renotify_signature — the renotify policy's condition signature on
  // `alert_state`. The migration IS this column, and its absence is LOUD in the worst place:
  // `runAlertPass`'s claim UPDATE names it, so a database missing the migration 42703s the
  // claim on every pass, every minute, from both drivers — an `alert_pass_failed` loop, which
  // is the pager breaking, the one failure this table must never have (0023's sentence, one
  // row up, and the same reason the deploy gate must refuse it first). Deploy order:
  // migration → API + worker.
  ["alert_state", "notified_signature"],
  // cloud 0026_alert_claim_lease — the notify claim's lease as its own column, so
  // `notified_at` means exactly "the last confirmed notification". Same failure shape as
  // 0025, one row up: the claim's SELECT and UPDATE both name it, so a database missing the
  // migration is an `alert_pass_failed` loop from both drivers. Deploy order: migration →
  // API + worker.
  ["alert_state", "claimed_until"],
  // cloud 0030_heartbeat_signals_alert_runs — five markers for six independent changes.
  // `alert_state.cls` is the loud one: every observation the alert pass records inserts it, so an
  // API ahead of the migration 42703s inside `runAlertPass` — the one pass whose failure is
  // structurally silent, because noticing is its job. `alert_pass_runs` is quiet the mirror-image
  // way: the bookkeeping write is best-effort by contract, so a missing table costs nothing
  // visible until the other driver reports this one dark. `platform_signals` is quiet the third
  // way: no row ever written reads exactly like an unconfigured token — "not measured", true for
  // a reason nobody would look for.
  ["alert_state", "cls"],
  ["alert_pass_runs", "ran_at"],
  ["platform_signals", "errors_5xx"],
  // `worker_heartbeats.degraded_since` — the fourth marker. It was the migration's last statement
  // when added; 0030 has since grown twice, so the "implies everything above it" property belongs
  // to the last entry in this list. Kept because it still covers the two heartbeat columns with
  // no marker of their own (`ai_circuit_open_since` is the other). Its own rule is the ordinary
  // one: `worker_degraded` reads this column on every pass, so an API ahead of the migration
  // 42703s inside `runAlertPass`; with the marker, the deploy answers `503 schema_incomplete` and
  // names the reason.
  ["worker_heartbeats", "degraded_since"],
  // `platform_signals.sample_cause` — the migration's last statement, which is the point: the
  // last column of the last statement is the only one whose presence implies every object above
  // it. It moved here when 0030 grew two more statements; `alerts.ts`'s SCHEMA_BEHIND_MARKER
  // moved with it, in the same commit — a marker naming anything earlier reports ready for a
  // migration that stopped halfway. This list has to move whenever 0030 grows; the two are kept
  // in step deliberately rather than one deriving from the other, because the alert preflight
  // must not import an API route.
  ["platform_signals", "sample_cause"],
  // cloud 0033_api_faults — `arm` is the table's LAST column, on the rule the `sample_cause`
  // entry above states: only the last column's presence implies every object above it. A
  // statement appended after it means moving this AND `alerts.ts`'s SCHEMA_BEHIND_MARKER, which
  // names the same pair for the alert pass's own preflight.
  //
  // The loudness is the SWALLOWED kind again, and from both sides. The recorder's write is
  // best-effort by contract — a request that failed must still be answered — so an API deployed
  // ahead of the migration 42P01s into a swallowed catch on every 5xx, and the symptom is a
  // reliability board that stays empty while the deployment reports healthy. Meanwhile the alert
  // pass READS the table, so a worker ahead of it dies inside the evaluation rather than
  // delivering the finding that would explain why.
  ["api_faults", "arm"],
  // cloud 0048_alert_driver_gaps — `max_gap_at`, the table's last column. The SWALLOWED kind: the
  // alert pass writes it in the run stamp's statement, so a host ahead of the migration loses its
  // stamp silently and the other arm reports it dark.
  ["alert_driver_gaps", "max_gap_at"],
  // cloud 0051_alert_drills — `acked_at`, the table's last column; one migration runs in one
  // transaction, so its presence implies the index and the grant block after it. Loud: a drill on a
  // host ahead of the migration answers 503 and writes nothing.
  ["alert_drills", "acked_at"],
  // cloud 0036_staff_step_up_and_pending_totp — THREE markers, one per table it touches, because
  // each is missing in a different way. `staff_users.totp_pending_started_at` is that table's LAST
  // added column, on `api_faults.arm`'s rule: absent, `totp/begin` 42703s and nobody can enrol,
  // loudly, at the one moment somebody is locked out. `staff_sessions.last_twofa_at` is the
  // SWALLOWED kind — NOT NULL, so an API ahead of the migration fails every staff sign-in at the
  // insert and the console reports a sign-in that will not take. `staff_audit_log.action` is the
  // column the recovery's insert writes (never `id`: a primary key exists the moment the table
  // does), and absent, its 42P01 is the last step of an act that has already cleared a factor.
  ["staff_users", "totp_pending_started_at"],
  ["staff_sessions", "last_twofa_at"],
  ["staff_audit_log", "action"],
  // Bootstrap sign-in and authenticator reset both use this cloud-only generation.
  ["staff_users", "enrollment_generation"],
  // cloud 0037_refund_obligations — `last_fault` is the table's LAST column, on the rule the two
  // entries above state: only the last column's presence implies every object over it, so the
  // index and all four constraints are covered by this one probe. A statement appended after it
  // means moving this entry with it.
  //
  // The loudness is the DEAR kind. The drafting path REFUSES a metered press that cannot record
  // what it owes, so an API deployed ahead of this migration would answer every paid draft 500
  // rather than charging for one it could not refund — which is the right failure and the wrong
  // way to find out. With the marker the deployment says `503 schema_incomplete` and names the
  // migration instead, before a single person presses Draft.
  ["credit_refund_obligations", "last_fault"],
  // cloud 0039_screener_suggest_owed — `owed_at` is the table's LAST column, on the rule above,
  // and the column the reads touch: the cycle's owed-first serve orders by it and the retire
  // predicates on it (`account_id` is the PK and exists the moment the table does).
  //
  // The loudness is the SWALLOWED kind: the mark's writer is best-effort by design — the cycle
  // is the backstop — so a worker ahead of the migration logs `screener_suggest_owed_mark_failed`
  // per held ingest and the suggest cadence quietly falls back to the cycle, which is precisely
  // the symptom the table exists to remove. `503 schema_incomplete` at the deploy gate names it.
  ["screener_suggest_owed", "owed_at"],
  // cloud 0040_account_lifecycle_notices — `sent_at` is the table's LAST column, on the rule
  // above: only the last column's presence implies every object over it, so the composite PK and
  // the kind CHECK are covered by this one probe.
  //
  // The loudness is the SWALLOWED kind: the nightly pass runs inside its own catch — a poke that
  // faults answers 503 and sends nothing — so an API ahead of the migration 42P01s every run and
  // no reminder mail ever leaves, while the deployment reports healthy. And the `reopened` insert
  // on `GET /account/access` is best-effort by contract (a banner must not fail the wall's read),
  // so its absence is silent twice over. `503 schema_incomplete` at the deploy gate names it.
  ["account_lifecycle_notices", "sent_at"],
  // cloud 0052_lifecycle_notice_delivered — `delivered_at`, its one column. The SWALLOWED kind, as above:
  // absent, every claim faults inside the pass's catch and every erasure door answers 503.
  ["account_lifecycle_notices", "delivered_at"],
  // cloud 0041_attachment_staging_digest — the column the send's content check READS. Without it
  // the mint's insert 42703s, so every staged send fails at the upload step on a deployment whose
  // API has taken the change and whose database has not; the marker turns that into a 503 at the
  // deploy gate. The CHECK beside it is not probed separately: it is created in the same
  // migration as the column, so the column's presence implies it.
  ["attachment_staging", "content_sha256"],
  // cloud 0042_desktop_approval — `attempts`, the last of its six columns; one migration runs in
  // one transaction, so its presence implies the other five, the dropped NOT NULL and the CHECK.
  // Loud already (a desktop's approval request 42703s), but the deploy gate names it first.
  ["login_tokens", "attempts"],
  // cloud 0043_erased_bearers — `expires_at`, the table's LAST column. Without it every erasure
  // 42P01s inside its own transaction and is refused; the deploy gate names it first.
  ["erased_bearers", "expires_at"],
  // cloud 0046_totp_pending_replacement — `pending_started_at`, the last of its three columns; one
  // migration runs in one transaction, so its presence implies the other two and the CHECK. Absent,
  // every authenticator replacement 42703s at the enrol; the deploy gate names it first.
  ["totp_secrets", "pending_started_at"],
  // cloud 0047_staff_roles_and_audit — two tables that fail differently. Without
  // `staff_role_grants.revoked_at` the live role read 42P01s and every staff request answers 503;
  // without `staff_audit_events.target_account_id` the audit insert fails and every staff read is
  // refused `audit_failed`. The trigger body is probed below.
  ["staff_role_grants", "revoked_at"],
  ["staff_audit_events", "target_account_id"],
  // cloud 0054_connect_attempts — `transport`, the table's last column; one migration runs in one
  // transaction, so its presence implies the key, the CHECKs and the grant. The SWALLOWED kind: the
  // recorder never fails a request, so an API ahead of the migration would record nothing, silently.
  ["connect_attempts", "transport"],
  // cloud 0055_account_storage_holds — `updated_at`, the table's LAST column. Absent, every metered cap
  // read faults: the worker meters nothing and the storage block is left out. The deploy gate names it.
  ["account_storage_holds", "updated_at"],
  // cloud 0056_push_subscription_session_family — the column every registration writes and every revoke's
  // prune reads. Absent, every registration 42703s and no browser is woken; the deploy gate names it.
  ["push_subscriptions", "session_family_id"],
  // cloud 0057_storage_estimate_and_mails — each table's LAST column; one migration runs in one
  // transaction, so the three imply the keys, the CHECKs and the grant. Absent, the storage reading
  // faults and the storage block is left out, the dismissal and the mail switch answer 500, and the
  // storage mail pass answers 503. The deploy gate names them.
  ["mailbox_storage_stats", "at"],
  ["account_storage_prefs", "updated_at"],
  ["storage_mail_sent", "delivered_at"],
  // cloud 0058_storage_stats_marks — the last of its three columns. Absent, the worker's storage snapshot
  // faults and the old rows stand. The deploy gate names it.
  ["mailbox_storage_stats", "walked_at"],
  // cloud 0100_account_on_sign_in_tables — the account on the seven sign-in tables. LOUD: every
  // registration, sign-in step, passkey ceremony, recovery batch and desktop code names the column
  // in its insert, so an API ahead of the migration 42703s on each. One migration, one transaction:
  // the columns imply the keys onto `users (id, account_id)` and the two pairs' CHECKs.
  ["credentials", "account_id"],
  ["webauthn_credentials", "account_id"],
  ["totp_secrets", "account_id"],
  ["recovery_codes", "account_id"],
  ["oauth_auth_codes", "account_id"],
  ["login_tokens", "account_id"],
  ["webauthn_challenges", "account_id"],
  // cloud 0101_account_counters — the table of the counters that name a row, by its last column.
  // SILENT until a counter is written through the door: absent, that write 42P01s.
  ["account_counters", "updated_at"],
  // cloud 0102_alert_subject — the account a per-subject alert is about. LOUD: the alert pass's
  // insert names every column, so an API ahead of the migration 42703s on every observation.
  ["alert_state", "subject_account_id"],
  // cloud 0104_account_closures — the table of accounts closed by staff, by its last column.
  // SILENT until staff close one: absent, that act 42P01s.
  ["account_closures", "request_id"],
  // cloud 0105_calendar_sign_in — what a ceremony connects, and the table of a calendar's notice
  // channels by its last column. `purpose` is defaulted, so the mailbox flows' inserts name it
  // and an API ahead of the migration 42703s on each; the table is silent until a channel opens.
  ["mailbox_oauth_ceremonies", "purpose"],
  ["mailbox_oauth_device_ceremonies", "purpose"],
  ["cal_push_channels", "created_at"],
  // The password reset notice claim reads both recipient columns, added in one ALTER TABLE.
  ["auth_throttle", "notice_account_id"],
  ["worker_topology", "shards"],
  // cloud 0114_sign_in_refusals — the table's LAST column; one migration runs in one transaction, so its presence
  // implies the keys, the CHECKs and the grant. Absent, the lifecycle pass counts a fault for every account and the
  // operators' alert about refused sign-ins stays unread. The deploy gate names it.
  ["mailbox_sign_in_refusals", "ended_at"],
  // cloud 0115_sign_in_ceremony_binding — the second of its two columns. LOUD: every provider sign-in's insert names
  // them, so an API ahead of the migration 42703s on each start. The deploy gate names it first.
  ["mailbox_oauth_ceremonies", "session_id"],
] as const;

/**
 * The CLOUD constraints probed by DEFINITION — see {@link CheckDefinitionMarker} for the shape
 * and for why a name-only probe cannot see them: a migration that REPLACES a CHECK under its
 * existing name is invisible to every name-only probe.
 */
export const CLOUD_CHECK_DEFINITION_MARKERS: ReadonlyArray<CheckDefinitionMarker> = [
  /* Cloud 0044_platform_signals_upstream_refused — `upstream_refused` joins the sample causes.
     Against a 0043 database the poll's partial row is refused by the old CHECK and the window
     writes nothing, the silence 0044 exists to remove. */
  ["platform_signals_sample_cause_check", "upstream_refused"],
  /* Cloud 0053_connect_reminder_notices — `connect_reminder` joins the notice kinds, re-creating the
     CHECK 0050 widened with `billing_link`, so this needle covers both. Against a 0052 database every
     reminder claim is refused by the old CHECK inside the pass's catch: nothing sent, a fault counted. */
  ["account_lifecycle_notices_kind_closed", "connect_reminder"],
] as const;

/**
 * The CLOUD indexes probed by name through `pg_indexes` — the fourth marker class, and the
 * reason it is a HOST-SUPPLIED list rather than three more lines in `SCHEMA_INDEX_MARKERS`:
 * that list lives in `health-markers.ts`, which ships in the desktop engine, and every entry here
 * names a table only a hosted deployment has.
 *
 * An index's absence is SILENT in the way this class exists for: no query is wrong, every suite
 * is green, and the only symptom is a scan where there should be a seek — or a uniqueness
 * nothing enforces.
 */
export const CLOUD_INDEX_MARKERS: ReadonlyArray<IndexMarker> = [
  ["auth_events_reuse_account_at_idx", "ON public.auth_events USING btree (account_id, at)"],
  // Cloud 0034 — the key the passkey-ceremony prune walks. Its absence is the silent shape this
  // class names: the consume read still answers, every suite is green, and the table grows for
  // anyone who can open a ceremony while the prune scans instead of seeking.
  ["webauthn_challenges_expires_idx", "ON public.webauthn_challenges USING btree (expires_at)"],
  // Cloud 0035 — the two keys `consumeChallenge` itself reads by, one per selector arm. Same
  // silent shape and one step sharper: absent, every passkey verification scans every open
  // ceremony on the deployment, and how many that is, is chosen by whoever opened them.
  ["webauthn_challenges_open_login_idx",
    "ON public.webauthn_challenges USING btree (login_token_id, type, created_at)"],
  // Cloud 0100 rebuilt it to lead with the account: the needle is the new key.
  ["webauthn_challenges_open_user_idx",
    "ON public.webauthn_challenges USING btree (account_id, user_id, type, created_at)"],
  // Cloud 0103 — a secret's look-up key is unique. Absent, every read still answers and nothing
  // refuses a second row under one hash: the uniqueness nothing else enforces.
  ["login_tokens_token_hash_uq", "UNIQUE INDEX login_tokens_token_hash_uq ON public.login_tokens USING btree (token_hash)"],
  ["oauth_auth_codes_code_hash_uq", "UNIQUE INDEX oauth_auth_codes_code_hash_uq ON public.oauth_auth_codes USING btree (code_hash)"],
] as const;

/**
 * The CLOUD trigger functions probed by BODY — the fifth marker class.
 *
 * See {@link FunctionDefinitionMarker} for why `pg_proc.prosrc` and why a substring:
 * `CREATE OR REPLACE FUNCTION` is exactly the statement a hand-repair or a restored dump can
 * leave at an older definition with every name probe still reporting healthy.
 */
export const CLOUD_FUNCTION_MARKERS: ReadonlyArray<FunctionDefinitionMarker> = [
  /* Cloud 0047 — the staff audit's append-only guard. A body replaced by a hand-repair would keep
     every name probe green while rows could be edited or deleted. */
  ["staff_audit_events_append_only", "staff_audit_events is append-only"],
  ["change_worker_topology", "pg_try_advisory_xact_lock(420727, 1)"],
] as const;

/**
 * The CLOUD foreign keys probed by DEFINITION — the SIXTH marker class. See {@link
 * ForeignKeyMarker} for why the definition and not the name.
 */
export const CLOUD_FK_MARKERS: ReadonlyArray<ForeignKeyMarker> = [
  // cloud 0038_account_isolation — three foreign keys and nothing else, which is the migration
  // this class exists for: no column, no index, no CHECK, nothing the other five can see. ONE
  // marker, and it is the LAST statement, on the rule the entries above state — only the last
  // object's presence implies every object over it. It is also the key the ERASURE ORDER depends
  // on: `deleteAccount` clears `auth_events` in the step before `users`, so that order is now
  // enforced by the database rather than by the comment beside it. The needle is the COMPOSITE
  // reference and never the name alone — the same name over `user_id` by itself proves a parent
  // exists and says nothing about whose account it is. Absent, nothing raises and every suite is
  // green while an auth event may name another account's user: the silent shape, at its sharpest.
  ["auth_events_user_id_account_fk", "REFERENCES users(id, account_id)"],
  // cloud 0103_census — its last statement: the key `push_subscriptions.account_id` never had.
  // Absent, a wake registration may name an account that does not exist and nothing says so.
  ["push_subscriptions_account_id_accounts_id_fk", "REFERENCES accounts(id)"],
] as const;

/**
 * The columns whose presence means "this database carries THIS application's schema" — both
 * halves, concatenated. The PUBLISHED shape (`schemaMarkers.found/expected/through`) and the
 * probe SQL read this and only this, so the split changed neither.
 */
export const SCHEMA_MARKERS: ReadonlyArray<SchemaMarker> = [
  ...MAIL_SCHEMA_MARKERS,
  ...CLOUD_SCHEMA_MARKERS,
] as const;

/* Both tiers' definition probes, in one list, because `probeDatabase`'s parameter REPLACES its
 * default: a hosted caller passing the cloud list alone would silently stop probing the mail
 * definitions — 0101's away-pile CHECK and 0102's `sync_blocked_reason` one. */
export const CHECK_DEFINITION_MARKERS: ReadonlyArray<CheckDefinitionMarker> = [
  ...MAIL_CHECK_DEFINITION_MARKERS,
  ...CLOUD_CHECK_DEFINITION_MARKERS,
];

/* Both tiers' function bodies, for the same reason: the mail tier has one too, the body vector's. */
export const FUNCTION_DEFINITION_MARKERS: ReadonlyArray<FunctionDefinitionMarker> = [
  ...MAIL_FUNCTION_MARKERS,
  ...CLOUD_FUNCTION_MARKERS,
];

/**
 * Columns + indexes (both halves) + checks + check DEFINITIONS (both halves) + function BODIES (both
 * halves) + column TYPES (mail). What a hosted `/health` measures against.
 *
 * The check-DEFINITION term is BOTH halves since mail 0100 — a hosted database ran the mail
 * journal too, so a hosted probe that measured only the Cloud definitions would certify it
 * through a mail tag whose one distinguishing object it never looked at.
 */
export const EXPECTED_MARKERS =
  SCHEMA_MARKERS.length + SCHEMA_INDEX_MARKERS.length + CLOUD_INDEX_MARKERS.length +
  SCHEMA_CHECK_MARKERS.length + CHECK_DEFINITION_MARKERS.length +
  FUNCTION_DEFINITION_MARKERS.length + SCHEMA_FK_MARKERS.length + CLOUD_FK_MARKERS.length +
  MAIL_COLUMN_TYPE_MARKERS.length;

/** Alias that names the role rather than the shape, for the composition root. */
export const CLOUD_TIER_MARKERS = SCHEMA_MARKERS;

/**
 * The newest entry of the CLOUD journal, which {@link CLOUD_SCHEMA_MARKERS} is reconciled to.
 * Asserted by `health.test.ts` against the journal itself, so a cloud migration that adds a
 * probeable column and no marker fails there rather than in production.
 */
/**
 * What each cloud migration is probed by, and the ones no class can see. Ordinary migrations take
 * a column marker; an added column fails write-shaped. The exceptions carry no marker and the
 * journal accounting is their record: a data-only migration has no DDL to probe, and a table drop
 * means "these tables are gone", which an untaken drop leaves costing disk only. An index
 * migration is probed by its INDEX marker alone; a CHECK on a new object takes nothing extra; a
 * FOREIGN-KEY-only migration is probed by its KEY marker, which is what 0038 added the class for.
 * A VALIDATE-only one carries none: cloud 0045_attachment_staging_digest_validate flips only
 * `convalidated`, which no class sees. The tag names the newest PROVABLE entry.
 */
export const CLOUD_SCHEMA_MARKER_JOURNAL_TAG = "0115_sign_in_ceremony_binding";

/** The journal entries {@link SCHEMA_MARKERS} was last reconciled against (asserted by a test). */
export const SCHEMA_MARKER_JOURNAL_TAG =
  `mail ${MAIL_SCHEMA_MARKER_JOURNAL_TAG} + cloud ${CLOUD_SCHEMA_MARKER_JOURNAL_TAG}`;

/* LOADING THIS MODULE IS WHAT MAKES A HOST HOSTED. `routes/index.ts` imports it and
 * `routes/local.ts` does not, which is the whole mechanism: the Cloud table names never enter the
 * desktop engine's bundle, and no caller has to remember to pass them. See `health-census.ts`. */
registerSchemaCensus({
  markers: SCHEMA_MARKERS,
  checkDefinitions: CHECK_DEFINITION_MARKERS,
  indexMarkers: CLOUD_INDEX_MARKERS,
  functionDefinitions: FUNCTION_DEFINITION_MARKERS,
  foreignKeys: CLOUD_FK_MARKERS,
  expected: EXPECTED_MARKERS,
  through: SCHEMA_MARKER_JOURNAL_TAG,
});
