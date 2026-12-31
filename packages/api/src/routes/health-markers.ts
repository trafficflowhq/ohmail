import { sql } from "drizzle-orm";
import { staffChannelWord } from "@trafficflow/db";
import { pgOnly } from "@trafficflow/db/dialect";
import type { ApiDeps, LockHealthLine } from "../deps.js";
import type { SchemaCensus } from "./health-census.js";
import type { healthFault, HealthProbe } from "./health.js";

/**
 * The Postgres schema probe and the marker lists for the mail tier. The phone engine substitutes
 * this module, so it carries neither the lists nor the catalog query.
 */

/**
 * The columns whose presence means "this database carries this application's schema". `(table,
 * column)` pairs, not table names: a column is what a query reads, and an ALTER-only migration is
 * invisible to a table probe. The set covers the tables every request path touches plus the
 * newest migration's marker, so a virgin database, a half-applied run, and a pre-release database
 * all fail. The journal tags pin which migration each half's list was last reconciled against,
 * asserted by a test to be the newest entry in its own journal. Deployment order follows: a build
 * carrying a new marker answers 503 until the migration runner has reached the database.
 */
export type SchemaMarker = readonly [table: string, column: string];

/**
 * Split by journal, because the two halves fail independently: the mail-domain journal and the
 * hosted-service journal (which a local install never runs) are two transactions, so
 * mail-committed / cloud-failed is a reachable state this probe must report honestly. A single
 * flat list would still catch it; what it could not do is stay anchored — "the newest migration"
 * is now two facts, and one list pinned to one tag ages silently against the other half. So two
 * lists, each pinned to the newest entry of its own journal, each asserted by a test. {@link
 * SCHEMA_MARKERS} is their concatenation, so the split changed bookkeeping and nothing a caller
 * sees. No count in prose: {@link EXPECTED_MARKERS} derives it.
 */

/**
 * The mail half — every marker whose column is created by the mail-domain migration journal.
 *
 * These are also the markers a LOCAL desktop engine's PGlite database must satisfy, since the
 * mail journal is the whole of its schema. A cloud marker in this list would make a local
 * install permanently `schema_incomplete`.
 */
export const MAIL_SCHEMA_MARKERS: ReadonlyArray<SchemaMarker> = [
  ["accounts", "id"],
  // A fenced account can resume cleanup after a worker restart.
  ["accounts", "erasure_progress"],
  ["users", "id"],
  ["sessions", "scope"],          // mail 0017_enrollment
  ["mailboxes", "id"],
  ["mailbox_credentials", "secret_enc"],
  ["messages", "id"],
  ["change_log", "seq"],
  ["account_sync_state", "next_seq"],
  ["idempotency_keys", "request_hash"],
  ["folder_state", "desired_folder"],
  // mail 0019_ai_switch (legacy 0022) — the AI off switch. It is one column on `accounts`, and
  // it is worth a marker for the same reason the billing ledger's dedup column was: it is what
  // the SPEND GATE reads on every AI decision. A database without it makes `spendState` throw,
  // which the gate (correctly) degrades to "no AI" — so managed AI would be silently off across
  // the whole deployment with nothing in the ledger and nothing in the health probe to say why.
  // This marker turns that into a 503 naming the missing migration.
  ["accounts", "ai_enabled"],
  // mail 0020_email_verified_column (legacy 0023) — email verification. It earns a marker for
  // the strongest reason on this list: the column is what `withVerifiedEmail` reads to refuse an
  // unverified account at Checkout and at `POST /mailboxes`, and a database missing it makes
  // `resolveSession`'s JOIN fail. Without the marker the failure mode of deploying this build
  // against an un-migrated database would be every authenticated request 500-ing on a missing
  // column; with it, the deployment says `503 schema_incomplete` and names the migration to run.
  // A missing column must be a LOUD 503, never a gate that silently reads "verified" for
  // everyone.
  ["users", "email_verified_at"],
  // mail 0023_mailbox_failure_reason — why a mailbox failed. One marker for four columns;
  // `error_code` is the one both `MailboxService.toDTO` and the console project. It earns a
  // marker because `MailboxService.list` selects whole rows, so an API ahead of this migration
  // answers 42703 on the mailbox panel and the connect flow — the marker makes the deployment
  // name the missing migration instead of a 500 nobody can attribute.
  ["mailboxes", "error_code"],
  // mail 0024_flag_state — the read-state desired-state table. One marker for the
  // whole table, and `desired_seen` is the column a QUERY reads: it is what `PATCH /messages`
  // upserts and what `reconcileMailbox` selects on to decide whether to push `\Seen` to IMAP.
  //
  // It earns a marker for the reason `folder_state.desired_folder` has one. Without the table
  // the batch read-state route 42703s inside its transaction, so marking mail read fails for
  // the whole account — and, worse, `reconcileMailbox` throws on every cycle, which takes the
  // FOLDER reconciler down with it and stops organization reaching the mailbox at all. That is
  // a deployment that must name the missing migration rather than degrade quietly. It is the
  // NEWEST entry in the mail journal.
  ["flag_state", "desired_seen"],
  // mail 0026_thread_resolution — the conversation's root Message-ID, the threading conflict
  // anchor. One nullable column on `threads`; `materializeThread` reads `select().from(threads)`,
  // so an API ahead of the migration 42703s `GET /threads/:id` and every `/sync` page that
  // materializes a thread. Its unique index `threads_account_root_header_uq` is deliberately not
  // in `SCHEMA_INDEX_MARKERS`: its absence makes `ON CONFLICT` raise 42P10 on the first ingested
  // message — loud, so there is no false positive for a marker to catch.
  ["threads", "root_message_id_header"],
  // mail 0027_organizer_lease — the two columns the organizer lease needs (one organizer per
  // mailbox). One marker on `disabled_reason`. Generic half: `MailboxService.list` selects whole
  // rows, so a too-early API 42703s the mailbox panel. Sharper half: the worker writes this
  // column at every stand-down, and a worker ahead of the migration cannot record why it stopped
  // organizing — the opaque state 0023 exists to end. Deploy order: migration → API → worker, and
  // this marker is what makes getting it wrong say so.
  ["mailboxes", "disabled_reason"],
  // mail 0028_message_instances — physical identity: the IMAP locators one logical message
  // occupies. One marker on `is_primary`, the column every query filters on (the primary lookup,
  // the vanished-primary probe, the `listKnownLocators` join). Both reasons apply:
  // `MessageService` selects whole rows (42703 wherever the schema expands), and without the
  // table `listKnownLocators` 42P01s on every sync cycle — stopping ingest for every mailbox, and
  // leaving the consent boundary unevaluable. That is a loud 503 naming the migration, never a
  // cycle that quietly decides it has no evidence.
  ["message_instances", "is_primary"],
  // mail 0029_mailbox_sync_block — why a `connected` mailbox is not being synced. One marker for
  // both columns, on `sync_blocked_reason`. Generic half: whole-row selects 42703 the mailbox
  // panel. Sharp half: the worker is the only writer, and its writes are best-effort by design —
  // a worker ahead of the migration logs and keeps syncing, so a mailbox nothing serves reads as
  // healthy `connected`: the exact defect the migration removes, reintroduced by deploy order and
  // invisible in the product. Order: migration → API → worker; the marker makes getting it wrong
  // say `503 schema_incomplete`.
  ["mailboxes", "sync_blocked_reason"],
  // mail 0031_tags — two markers, one per new table, deliberately. `tags.id` alone would not
  // catch the failure that matters: the tables are created by separate statements, and
  // `message_tags` is what the sync path reads on every page — `materializeMessages` queries it
  // to fill `MessageDTO.labels`, so a database holding only the parent would 42P01 every message
  // list and every `/sync` drain while a single `tags.id` marker reported healthy.
  // `message_tags.tag_id` is probed because it carries the FK to the sibling table: a catalog
  // where it exists ran both CREATEs. Deploy order: migration → API, no worker half — a tag is
  // ours, never an IMAP folder.
  ["tags", "id"],
  ["message_tags", "tag_id"],
  // mail 0033_workflow_run_claim — when the `running` claim was last asserted, which is what lets
  // a crashed run be reaped and resumed. The sharp reason is who swallows the failure: the
  // reaper's claim UPDATE names this column, and the cycle's per-account try/catch catches the
  // 42703, logs one line and carries on — workflow automation simply stops, silently, attributed
  // to nothing. The marker turns that into a deployment that refuses and names the file to run.
  // Deploy order: migration → API → worker (0027's reasoning).
  ["workflow_runs", "claimed_at"],
  // mail 0034_rule_retro — the columns that make a new rule reach mail already on disk. One
  // marker on `retro_requested_at`: written by `RulesService.create` on the default path
  // (retroactive apply is the default) and the whole of the worker pass's owed-work predicate.
  // `materializeRule` and `RulesService.list` select whole rows, so a too-early API 42703s every
  // rule creation and the whole rules surface. The retro pass reads and writes all four columns,
  // so the deploy order is migration → API → worker; a worker ahead of the migration fails its
  // owed probe, moves no mail and marks nothing.
  ["rules", "retro_requested_at"],
  // mail 0035_account_settings — per-account settings, the first durable home for a preference.
  // One marker on `seed_confirmed_at`, the column the onboarding surface asks about on every load
  // and the seed's confirm writes. A whole new table, so a too-early API answers 42P01 on the
  // consent surface, and the drizzle schema selects whole rows so reads fail too. No worker half;
  // deploy order migration → API. A marker on a nullable column is deliberate: the probe asks
  // whether the column exists, never whether anything has been written — every account starts
  // with no row, and that is the correct state.
  ["account_settings", "draft_replies"],
  // mail 0221: consent and sync read this column for the Screener's one-time confirmations.
  ["account_settings", "screener_acknowledgements"],
  ["screener_learning", "data"],
  // Suggestion writes and learning reads use the topic on the recorded decision.
  ["routing_decisions", "screener_topic"],
  ["account_settings", "seed_confirmed_at"],
  // mail 0037_draft_html — the rich half of a draft. One nullable column on `drafts`, with a
  // second consumer that makes it sharper than the `mailboxes` entries: `materializeDraft`
  // selects the row (42703 on every draft read), and `SendService.reserve` reads the same row to
  // build the envelope — so compose and reply both stop being able to send at all, from a column
  // a plain-text send never looks at. No worker half: nothing in the sync worker reads `drafts`.
  // Order: migration → API.
  ["drafts", "html"],
  // mail 0045_draft_bcc — the Bcc recipients of a draft. One jsonb column on `drafts`, the twin of
  // `cc`, and it earns a marker for the same sharper reason `html` does. `materializeDraft` selects
  // the whole row through the drizzle schema (42703 on every draft read ahead of the migration),
  // and `SendService.reserve` reads the SAME row to build the envelope — so a stale database takes
  // out compose and reply both, from a column a bcc-less send never looks at. The order is
  // migration → API, no worker half.
  ["drafts", "bcc"],
  // mail 0038_initial_import_completed — when a mailbox's first import actually finished; the
  // client reads `IS NULL` as still importing. Generic half: whole-row `mailboxes` selects 42703
  // the panel and connect flow. Worker half: the worker stamps this column on the first
  // no-backlog cycle, best-effort inside the success path, so a worker ahead of the migration
  // loses only the stamp — the first no-backlog cycle after the migration does the whole job.
  // Order: migration → API → worker.
  ["mailboxes", "initial_import_completed_at"],
  // mail 0039_mailbox_retry_after — when the leader may next attach a quarantined mailbox,
  // durable so somebody other than the worker can change the answer. Generic half as usual
  // (whole-row selects). The worker half reverses the order — migration → WORKER → API: the
  // worker is the column's only writer and only decision reader, and the API deploy is what flips
  // `resync_mailbox` to `available: true` in the actions catalog — the console must not offer a
  // release the worker cannot honour. A worker ahead of the migration falls back to the in-memory
  // backoff (the pre-0039 behaviour; the runtime `persisted` flag reports it). No CHECK marker (a
  // timestamp closes no set), no INDEX marker.
  ["mailboxes", "retry_after"],
  // mail 0040_auto_suggest — the auto-suggest opt-in, one nullable column on `account_settings`.
  // It earns a marker for the whole-row-select reason alone: `consentSettings` does
  // `select().from(accountSettings)`, so a too-early API 42703s `GET /consent`, which the shell
  // fetches once per tab — the failure is the consent surface, not the feature. No worker half
  // (the flag's only consumer is a browser, which reads absent as OFF). No CHECK marker (a
  // timestamp closes no set), no INDEX marker (read off a row fetched by primary key).
  ["account_settings", "auto_suggest_at"],
  // mail 0041_message_failures — the durable per-message failure ledger; a whole new table, so
  // absence answers 42P01. `next_attempt_at` is probed: the retry probe's predicate reads it. The
  // worker half is sharp and unlike the entries above: the worker is the table's only reader and
  // writer, and its terminal-skip path treats a failed durable write as a refusal to skip — the
  // cursor is held and the mailbox quarantined loudly, a visible outage rather than lost mail.
  // The API half is deliberately weak: nothing in `packages/api` reads this table, and nothing
  // may — a staff read of these rows is a delivery oracle. No INDEX marker (the partial index is
  // a cost object: slow, not wrong) and no CHECK marker (`message_failures_code_closed` is
  // created inside the CREATE TABLE, so it can only fail with the column). Order: migration → API
  // → worker.
  ["message_failures", "next_attempt_at"],
  // mail 0042_screening_preference — the editable Ohbox preference, two nullable columns on
  // `account_settings`. `ohbox_policy` is probed (the column the worker resolves per account into
  // the routing engine); `consentSettings`/`getScreeningPreference` select whole rows, so the
  // consent surface is what fails on a too-early API. The worker's read degrades to the lenient
  // default on 42703 (absent-config-selects-safe), so a worker ahead of the migration organizes
  // under `people_and_replied` rather than crashing — the safe direction. Order: migration → API.
  // No CHECK marker, no INDEX marker (row fetched by primary key).
  ["account_settings", "ohbox_policy"],
  // mail 0047_read_order — when a message stopped being unread, the sort key of the client's
  // "Earlier" group. The strongest whole-row-select case on this list, which is why a column
  // whose only consumer is a client-side sort is here at all: `messages` is projected through
  // `select().from(messages)` on the message list, the single read, the delta feed and the
  // bootstrap snapshot — a too-early API 42703s the entire read surface, every view empty, from a
  // column no view reads. No worker half. No CHECK marker, and no INDEX marker deliberately:
  // nothing filters or pages on the column — the sort runs on the client, and a permanent index
  // serving no query is a write cost with no reader.
  ["messages", "last_read_at"],
  // mail 0048_remote_images_default — the remote-images opt-out, one nullable column on
  // `account_settings`, on the whole-row-select reason: `consentSettings` selects the row, so a
  // too-early API 42703s `GET /consent` and `PATCH /consent/settings` — the whole consent
  // surface, which onboarding runs through. No worker half; order migration → API. No CHECK
  // marker (a timestamp closes no set), no INDEX marker (read off a row fetched by primary key).
  ["account_settings", "block_remote_images_at"],
  // mail 0072_tracking_pixels_optout — the opt-out of pixel BLOCKING (NULL = blocked, the default).
  // One additive nullable column on `account_settings`, and it earns a marker for exactly the
  // whole-row-select reason its neighbour above does: `consentSettings` selects the whole row, so
  // an API deployed ahead of the migration 42703s the entire consent surface. No worker half, no
  // CHECK, no INDEX — read off a row fetched by primary key. Deploy order: migration → API.
  ["account_settings", "load_tracking_pixels_at"],
  // mail 0073_mailbox_folders_optout — per-mailbox "Use folders", stored as the exception
  // (NULL = this mailbox's folders show under the master flag, the default). One additive
  // nullable column on `mailboxes`, and it earns a marker for the whole-row-select reason
  // `mailboxes.error_code` established: `MailboxService.list` selects whole rows, so an API
  // deployed ahead of the migration 42703s the mailbox panel and the connect flow. No worker
  // half, no CHECK, no INDEX — read through the `listUserFolders` mailbox join. Deploy order:
  // migration → API.
  ["mailboxes", "folders_disabled_at"],
  // mail 0076_junk_sweep_request — the one-time Quarantine→\Junk sweep recorded as a command
  // (`junk_sweep_requested_at`: the API stamps it on the user's press, the worker consumes it
  // inside the mailbox's serial cycle; NULL = no sweep owed, the default). One additive nullable
  // column on `mailboxes`, and it earns a marker for the whole-row-select reason
  // `mailboxes.error_code` established: `MailboxService.list` selects whole rows, so an API
  // deployed ahead of the migration 42703s the mailbox panel and the connect flow. The worker
  // half is the safe kind — a worker ahead of the migration never reaches the column (its read
  // lives in the sweep-command pass this same change introduces). Deploy order: migration → API
  // → worker.
  ["mailboxes", "junk_sweep_requested_at"],
  // mail 0078_inbound_quiet — the forwarding-detection notice's two columns
  // (`inbound_quiet_since`: the worker's inbound-quiet pass stamps a quiet episode's evidence;
  // `inbound_quiet_dismissed_at`: the user's per-mailbox dismissal, stamped by
  // `POST /mailboxes/:id/inbound-quiet/dismiss`; NULL/NULL = no episode, no dismissal — every
  // existing row). Two additive nullable columns on `mailboxes`, and they earn markers for the
  // whole-row-select reason `mailboxes.error_code` established: `MailboxService.list` selects
  // whole rows, so an API deployed ahead of the migration 42703s the mailbox panel and the
  // connect flow. The worker half is the safe kind — a worker ahead of the migration fails its
  // pass loudly and syncs on. Deploy order: migration → API → worker.
  ["mailboxes", "inbound_quiet_since"],
  ["mailboxes", "inbound_quiet_dismissed_at"],
  // mail 0079_erasure_fence — the durable marker a late settings write is fenced on
  // (`accounts.erased_at`, NULL = never erased, every existing row). One additive nullable
  // column, and it earns a marker because EVERY settings writer now opens its transaction by
  // reading it FOR SHARE (`erasure-fence.ts`): an API deployed ahead of the migration answers
  // Postgres 42703 on `PATCH /consent/settings`, on the Screener decide, and on the screening
  // preference — the whole consent-write surface at once. The 503 in front of that names the
  // missing migration instead. No worker half: the worker writes no settings rows. Deploy
  // order: migration → API. No CHECK (a timestamp closes no set), no index (read by primary
  // key).
  ["accounts", "erased_at"],
  // mail 0077_send_later — the draft's appointment (`send_at` + `send_key` + `send_error`,
  // `status = 'scheduled'`; NULL = no appointment). Whole-row reason one table over:
  // `materializeDraft` selects whole `drafts` rows — the CRUD, the schedule verbs and every
  // `draft` sync change re-materialize through it — so a too-early API 42703s the entire drafts
  // surface. `send_at` is probed as the column the worker's due scan filters on; a worker ahead
  // of the migration never reaches the columns. No CHECK marker, no INDEX marker (a slow scan
  // over near-zero rows, not a wrong answer). Order: migration → API → worker.
  ["drafts", "send_at"],
  // mail 0074_folder_ops — the user-commanded folder verbs' command table (create / rename /
  // delete; FOLDERS-SPEC.md stage 2). A whole NEW table, probed by its primary key: the API's
  // /folders verbs INSERT into it and the /sync folder materializers LEFT JOIN it for the
  // pending-op marker, so an API deployed ahead of the migration 42704s the folder reads the
  // moment "Use folders" is on — the flag-off account never touches it. The worker half is the
  // safe kind: a worker ahead of the migration finds no table on its op scan and the verbs
  // simply queue nothing (the API refuses first anyway). Deploy order: migration → API → worker.
  // The op/status CHECKs are closed OURS-only sets inside the CREATE TABLE (0041's rule).
  ["folder_ops", "id"],
  // mail 0075_mailbox_signature — the per-mailbox signature text (NULL = none, the default).
  // One additive nullable column on `mailboxes`, and it earns a marker for exactly the
  // whole-row-select reason its two neighbours above do: `MailboxService.list` selects whole
  // rows, so an API deployed ahead of the migration 42703s the mailbox panel and the connect
  // flow — and `effectiveMailboxSignatures` (the `GET /consent` map) selects the column by name,
  // so the consent read 42703s too. No worker half, no CHECK, no INDEX — read through account-scoped
  // mailbox selects only. Deploy order: migration → API.
  ["mailboxes", "signature"],
  // mail 0049_mailbox_sync_requested_at — the enforced-sync doorbell, on the whole-row-select
  // rule its own migration states. It was added two migrations late — the marker list, the tag
  // and four censuses were stale at once, recorded in `journal-split.test.ts`'s 0049 entry rather
  // than quietly fixed. The failure a too-early API produces is not the stamp (that write is
  // best-effort and caught) but `select().from(mailboxes)` answering 42703, taking out the
  // mailbox list. The worker half is safe: a failed kick scan degrades to poll-only latency —
  // visible, not silent. Order: migration → API → worker. No CHECK, no INDEX marker.
  ["mailboxes", "sync_requested_at"],
  // mail 0050_rule_subject_contains — the second term on a sender rule; the second-strongest
  // whole-row case after `messages.last_read_at`: `rules` is enumerated by `materializeRule` (the
  // rules surface, the `/sync` delta, every created rule's 201) and by
  // `drizzle-repo.ts#listRules`, which the router consults on arrival — a too-early API 42703s
  // the surface and stops filing mail. The worker reads the column through the same `listRules`,
  // and there the failure is not the safe kind: a retro pass or ingest that 42703s stops
  // organizing rather than degrading. Order: migration → API → worker, the first arrow
  // load-bearing.
  ["rules", "subject_contains"],
  // mail 0052_away_responder — the responder's `audience` column, the sharpest kind of marker
  // here: its absence 42703s the surface that configures an outbound-mail feature.
  // `AwayResponderService` selects whole rows and `put` returns the inserted row, so both
  // `/away-responder` endpoints go dark — somebody already away could not turn their responder
  // off, the one urgent direction. `audience` is probed as the column that decides whether a
  // stranger gets answered. The worker half is safe: a 42703 inside the pass is caught and sends
  // nothing. No CHECK marker: the column arrives NOT NULL with a DEFAULT in the prior statement,
  // so a database that took the column without the CHECK still resolves every row to
  // `screened_in`, the narrow member, and the service's closed-set validator refuses the rest.
  ["away_responders", "audience"],
  // mail 0052_rule_body_contains — the third term on a sender rule. One additive nullable text
  // column on `rules`, and the whole-row case is 0050's verbatim, because it is the SAME
  // `select().from(rules)` in both halves: `materializeRule` (the rules surface, the `/sync`
  // delta, the 201) and `drizzle-repo.ts#listRules` (what the router consults on arrival) both
  // enumerate the table, so a too-early API 42703s the surface AND stops the organizing. The
  // worker half is likewise NOT the safe kind — a routing read that 42703s stops filing mail —
  // so the order stays migration → API → worker with the first arrow load-bearing.
  ["rules", "body_contains"],
  // mail 0053_account_locale — the interface language, on the `account_settings` whole-row-select
  // reason: a too-early API 42703s the whole consent surface, so the dormancy window, the
  // auto-suggest flag and the remote-images opt-out all stop arriving and the client falls back
  // to its resting values on every load. No worker half; order migration → API. A CHECK marker as
  // well, unlike the timestamps beside it — this column closes a set over free text: see
  // `account_settings_locale_supported` below.
  ["account_settings", "locale"],
  // mail 0082_theme_face — the account-wide appearance face. One additive nullable text column
  // on `account_settings`, and it earns a marker on 0053's whole-row-select argument verbatim:
  // `consentSettings` does `select().from(accountSettings)`, so an API deployed ahead of the
  // migration 42703s `GET /consent` AND `PATCH /consent/settings` — the whole consent surface,
  // not merely the face. No worker half: nothing in the sync worker reads or writes it.
  // Deploy order: migration → API. A CHECK marker as well, 0053's reason: the column closes a
  // set over free text. See `account_settings_theme_face_supported` below.
  ["account_settings", "theme_face"],
  // mail 0083_organizer_role — the organizing role split off the connection, plus onboarding
  // state and the first-pull denominator. Five markers for a nine-column migration (one migration
  // is one transaction, so five probes detect what nine would; the five name the five decisions):
  // `mailboxes.organizer_role` — read by the gate, the roster, every write door's refusal and
  // `MailboxDTO`; worst absence, since a worker ahead of it cannot tell an organizer from a
  // reader, the one state with two organizers in it. `mailboxes.organize_consented_at` — the
  // ceremony's own record, its own marker because the two answer different questions. Both
  // `account_settings` columns on 0053's whole-row argument. `mailbox_folders.server_exists` —
  // written by every cycle, read by the import strip; `buildCursor` selects whole rows. Order:
  // migration → API → worker. Four CHECK markers below.
  ["mailboxes", "organizer_role"],
  ["mailboxes", "organize_consented_at"],
  ["account_settings", "onboarding_completed_at"],
  ["account_settings", "screening_scope"],
  // mail 0084_ai_answered — "has anybody been asked about AI?", the question `accounts.ai_enabled`
  // cannot answer because its resting value is `true`. Probed for 0083's reason and 0027's before
  // it: `getAiAnswer` SELECTs the column, so an API deployed ahead of the migration answers
  // Postgres 42703 on `GET /account/ai` — which is on the first-run flow's own path, i.e. the
  // first five minutes of an account's life. One marker and no CHECK entry: the column is a
  // nullable instant closing no set, so there is no second catalog object to probe (0030's rule).
  ["accounts", "ai_answered_at"],
  ["mailbox_folders", "server_exists"],
  ["mailbox_folders", "scan_next_uid"],
  // mail 0054_auto_unsubscribe_optout — the auto-unsubscribe opt-out, fifth `account_settings`
  // marker on the whole-row argument (the whole consent surface fails, not this switch). Sharper
  // in one respect: `UnsubscribeService.onScreenOut` reads the column in the request that decides
  // whether to send a one-click unsubscribe, inside a path contracted never to throw at its
  // caller — so a too-early 42703 is swallowed as a skip and the feature silently turns itself
  // off. The 503 in front is what makes that loud. No worker half; no CHECK, no INDEX marker.
  ["account_settings", "block_auto_unsubscribe_at"],
  // mail 0055_mailbox_smtp_max_size — the sending server's RFC 1870 `SIZE`, recorded by the
  // connect-time SMTP probe. Two whole-row readers: `MailboxService.list` (the panel and every
  // mailbox resolution) and `SendService.reserve`, which enumerates the row inside the
  // reservation transaction — so the same missing column takes out sending, before the
  // reservation commits (nothing stranded out of `draft`, but a user who cannot send). No worker
  // half; order migration → API. No CHECK marker (a size closes no set), no INDEX marker.
  ["mailboxes", "smtp_max_size_bytes"],
  // mail 0056 — `account_settings.screening_baseline_at`, the instant the dormancy window is
  // measured back from, on the whole-row rule: a too-early API 42703s `GET /consent`, the boot
  // fetch the shell partitions its mirror from — a client drawing the Screener over the raw
  // mirror with no way to say why. The worker reads the same column and degrades safely:
  // `screeningFor` catches the read and returns the lenient value without caching it, the
  // pre-0056 routing. No CHECK marker (any instant is a legal baseline), no INDEX marker.
  ["account_settings", "screening_baseline_at"],
  // mail 0057_message_from_name — the From header's display name, the sender's half of the
  // recipients repair. The whole-row argument at its widest: `materializeMessages` and the single
  // read select whole `messages` rows, so a too-early API 42703s the entire mail surface. The
  // worker half fails loud, deliberately: `insertMessage` names the column unconditionally, so a
  // worker ahead of the migration fails ingest into the ordinary quarantine rather than silently
  // dropping names — the defect the column ends. Order: migration → API → worker. No CHECK, no
  // INDEX marker.
  ["messages", "from_name"],
  // mail 0058_reconcile_backoff — the reconciler's bounded retry. Four columns land (`attempts` +
  // `next_attempt_at` on `folder_state` and `flag_state`) in one transaction, one marker:
  // `folder_state.next_attempt_at`, the column the pending-move query filters on. Whole-row
  // argument: `materializeMessages` selects whole `folder_state` rows across the mail surface.
  // The worker half is loud too — the reconcile pass filters and writes the pair, 42703 into the
  // cycle's quarantine. Order: migration → API → worker. No CHECK marker (an instant closes no
  // set; `attempts` is a count), no INDEX marker (the migration adds none, by design).
  ["folder_state", "next_attempt_at"],
  // mail 0059_pairing_tokens — the pairing-token table; a whole new table, so absence is 42P01
  // (the `/pair*` surface, self-host composition only). `token_hash` is probed: the redeem's
  // single atomic UPDATE names it in its WHERE — the ceremony's single-use guarantee. No worker
  // half; order migration → API. No CHECK marker for the grant CHECK (every writer is a literal
  // behind a closed TS union, and the redeem names the grant in its own WHERE), no INDEX marker
  // (the UNIQUE on `token_hash` is the redeem's lookup; its absence is loud).
  ["pairing_tokens", "token_hash"],
  // mail 0060_refresh_tokens — the rotating-refresh store, moved to the shared half for the
  // desktop-host tier's paired devices. One marker on `family_id`: the family-revocation sweep
  // predicates on it — reuse detection's whole guarantee — and not `token_hash`, which duplicates
  // the name the `pairing_tokens` probe already reads. A subtlety this entry owns: on hosted
  // databases the table predates the migration (cloud 0000 created it), so the probe passes there
  // regardless — the honest answer, since a marker asks "does the schema this deployment queries
  // exist", not "which journal built it". The store that can lack it is a mail-only desktop
  // database, which migrates at boot. No CHECK, no INDEX marker.
  ["refresh_tokens", "family_id"],
  // mail 0062_storage_accounting, marker one of two — the per-account stored-body byte counter, a
  // whole new table (42P01 ahead of the migration). `bytes` is the column every statement names:
  // the ingest reserve's conditional UPDATE (the managed cap's decline decision), the repair
  // passes' clamped deltas, the billing status read. The worker half fails loud —
  // `insertMessageBody` reserves unconditionally, so ingest fails into quarantine rather than
  // storing uncounted bodies; the API half is the settings read, which would 42703 the billing
  // card. Order: migration → API → worker. No CHECK marker (the CHECK arrives in the same
  // statement block as the table; every app-side decrement is clamped besides), no INDEX marker
  // (one row per account, fetched by primary key).
  ["account_storage", "bytes"],
  // mail 0062, marker TWO — the withheld-body marker column. It earns its own probe on the
  // whole-row-select rule at its widest for this table: `getBody` does
  // `select().from(messageBodies)`, so an API ahead of the migration 42703s the BODY of every
  // message — the reading surface itself — and both batch modes name the column explicitly.
  // The worker half is the same loud INSERT as `bytes` above (one values-builder writes both
  // features). No CHECK marker for `message_bodies_withheld_reason` (0030's rule: a closed-set
  // CHECK the column marker already implies — same migration, same transaction).
  ["message_bodies", "withheld_reason"],
  // mail 0063_smtp_size_probe_stamp — when the SIZE back-fill last dialled a mailbox's submission
  // server. Two columns land in one transaction; the marker names the column the selection
  // filters on. The whole-row argument at its sharpest for this table (0055's, two entries up):
  // `MailboxService.list` and `SendService.reserve` both enumerate the row, so the missing column
  // takes out the panel and sending. No worker half: the sync host neither reads nor writes
  // either column (its own back-fill arm deliberately does not stamp — a host that cannot reach
  // submission ports must not suppress the one that can). Order: migration → API. The CHECK gets
  // its own entry in `SCHEMA_CHECK_MARKERS`: what it keeps out is a third party's SMTP response
  // line, and a missing constraint is silent.
  ["mailboxes", "smtp_size_probed_at"],
  // mail 0064_device_sync_stamp — WHEN a device's `/sync` read last reached the horizon. It
  // earns a marker on the whole-row-select rule: `SessionLifecycle.listDevices` does
  // `select().from(devices)`, so an API ahead of the migration 42703s the Settings device
  // list (and the revocation surface that hangs off it). The sync route's stamp itself is a
  // guarded UPDATE that would merely fail loudly, but the read path is the one a person hits.
  // No worker half: the sync host neither reads nor writes the column. Deploy order:
  // migration → API, no third step.
  ["devices", "last_synced_at"],
  // mail 0065_junk_trash_delete — the provider's own \Junk/\Trash paths, discovered at connect.
  // TWO columns land in one migration inside one transaction; the marker names `trash_folder`
  // because it is the one whose absence changes an API decision (`MessageService.delete` refuses
  // on NULL — reading it at all 42703s the delete), and the whole-row-select rule bites here the
  // same way 0063's does: `MailboxService.list` does `select().from(mailboxes)`, so a too-early
  // API takes out the mailbox panel. Worker half is loud on its own (the discovery UPDATE names
  // both columns). Deploy order: migration → worker → API.
  ["mailboxes", "trash_folder"],
  // mail 0065, marker TWO — when a message left the mirror's living views. The predicates that
  // read it are the snapshot bootstrap (`isNull(messages.deletedAt)`) and search's raw
  // `m.deleted_at is null`, so an API ahead of the migration 42703s the fresh-mirror bootstrap
  // and every search — and the delete route's own stamp UPDATE besides. No CHECK marker for the
  // widened `message_bodies_withheld_reason` (0030's rule: replaced in the same migration
  // transaction as these columns, so the column probe implies it).
  ["messages", "deleted_at"],
  // mail 0066_folders_enabled — "Use folders", the folders foundation's master toggle
  // (FOLDERS-SPEC.md §6). One nullable column on `account_settings`, and it earns a marker for
  // the whole-row-select reason: `consentSettings` does `select().from(accountSettings)`, so an
  // API deployed ahead of the migration answers Postgres 42703 on `GET /consent` AND on
  // `PATCH /consent/settings` — the entire consent surface, which onboarding runs through, not
  // just this knob (0054's entry records the same blast radius for its column) — and the /sync
  // snapshot's flag probe reads the same column. No worker half. Deploy order: migration → API.
  // (Journal note: 0069_folders_enabled_reissue re-runs this migration's one statement from
  // above the journal maximum — see REISSUED_ORIGINALS in db/src/baseline.ts; one marker,
  // both entries.)
  ["account_settings", "folders_enabled_at"],
  // mail 0070_session_sync_stamp — the per-SESSION sync-horizon twin of 0064, for the installs
  // that hold no device row (mail 0061's deliberate deviceless shape). It earns a marker on the
  // whole-row-select rule with a wider blast radius than 0064's: `rotateRefresh`, `listDevices`
  // and `requireStepUp` all `select().from(sessions)`, so an API ahead of the migration 42703s
  // token refresh — the whole signed-in surface, not one panel. The sync route's stamp itself is
  // a guarded UPDATE that would merely fail loudly. No worker half: the sync host neither reads
  // nor writes the column. Deploy order: migration → API, no third step.
  ["sessions", "last_synced_at"],
  // mail 0087_away_reply_throttle — the per-person throttle, the reply ledger and the enablement
  // instant. `away_responders.throttle` is the probe, the column rather than either new table
  // because the column is the half missable silently: a database without the tables 42P01s loudly
  // the first pass, but one that took the tables and not this column would read an absent
  // `throttle` and fall through to some member — which decides how often a stranger is answered.
  // `AwayResponderService` selects whole rows, so a too-early API 42703s both `/away-responder`
  // endpoints. Order: migration → API → worker. No CHECK marker: the column arrives NOT NULL with
  // a DEFAULT, so every row resolves to `per_day` and the service's closed-set validator refuses
  // the rest.
  ["away_responders", "throttle"],
  // mail 0088_symmetric_takeover — the notice's two instants, the release request and the
  // reader's request queue. Two markers for a four-object migration (one transaction, so two
  // probes detect what four would): `mailboxes.organizer_event_at` — whole-row selects 42703 the
  // mailbox panel, and on the worker side the failure is quiet: every writer of the (role, state,
  // holder) triple stamps it, so a worker ahead of the migration fails its stand-down write and
  // leaves the row saying `organizer` about a mailbox it stopped organizing
  // (`release_requested_at` rides this marker). `organizer_requests.state` — the queue's own
  // facet; the table's absence 42P01s loudly, and the took-the-table-not-the-CHECK case is the
  // CHECK marker's below. Order: migration → API → worker.
  ["mailboxes", "organizer_event_at"],
  ["organizer_requests", "state"],
  // mail 0089_organizer_capability — the fifth holder column, `organized_by_capabilities`: what
  // the holder offers a reader. `MailboxService` and every write site named in the column's own
  // comment select/write whole rows, so an API ahead of the migration 42703s the mailbox panel;
  // a worker ahead of it fails every reader-cycle holder refresh silently — the column simply is
  // not there to write, and every request offer answers `409 organized_elsewhere` with
  // `reason: "organizer_outdated"` regardless of the true holder, because a column that cannot
  // be read reads as "we have not looked". Deploy order: migration → API → worker, unchanged.
  ["mailboxes", "organized_by_capabilities"],
  // mail 0090_request_key — one column, because the migration adds one.
  // `organizer_requests.refused_reason` is what an organizer says when it declines a decision
  // made on another install; the reader's own cycle selects the row whole, so a worker ahead of
  // the migration 42703s every settle pass while `/health` would otherwise certify the schema
  // fine. The migration's name promises a key column that is not here and must not be probed for:
  // the signing key is derived from the mailbox password at use and never stored — probing for it
  // would fail on a correctly migrated database. The widened `state` CHECK gets no marker: the
  // column is already probed, and a CHECK that gained a member cannot be detected by reading a
  // column name.
  ["organizer_requests", "refused_reason"],
  // mail 0092_organizer_install_id — which install holds the claim, beside the columns that say
  // what sort of thing holds it. Probed because the row is selected whole by the mailbox panel
  // and the reader's cycle. The consequence is worse than a 42703: the release arm compares this
  // column against the install asking, and a NULL reads as "we cannot say it is ours", which
  // refuses the hand-back — a database certified healthy while missing it serves a mailbox whose
  // owner is told they cannot stop Cloud organizing it.
  ["mailboxes", "organized_by_install_id"],
  // mail 0093_outbound_send_fingerprints — the account's claim on the content of a send; probing
  // a column of a table proves the table. Its absence is the loud kind: the send path INSERTs
  // here inside the reserve transaction on every send, so a too-early API 42P01s the first press
  // and nobody can send — the point is that `/health` must not certify a database the send path
  // cannot use. The UNIQUE gets no marker (the INSERT names it in its `ON CONFLICT` target, so
  // absence fails loudly at the first duplicate-free mint); the CHECK does — see
  // `outbound_send_fingerprints_hex`.
  ["outbound_send_fingerprints", "fingerprint"],
  // mail 0094_request_kinds_moves_profile — one column, on the new table.
  // `mailbox_profile_mirror.doc` is the configuration document a read-only install caches from
  // `ohmail/_meta`; probing a column on a new table probes the table. Worth a marker even though
  // its absence degrades quietly: the reader's settings pane renders "no profile from <holder>
  // yet", a real state it must also render when nothing has been read — indistinguishable to a
  // person, so an operator would see a healthy schema and a permanently empty screen. The widened
  // `kind` CHECK gets no marker (`organizer_requests.kind` is already probed, and a CHECK that
  // gained a member cannot be detected by name; its absence surfaces as a refused INSERT, which
  // reports itself).
  ["mailbox_profile_mirror", "doc"],
  // mail 0095_outbound_send_resolution — the resolution columns on the send ledger. Two columns
  // land; `resolved_by` is the probe: `SendService`'s replay branch selects the reservation whole
  // under `FOR UPDATE` on every same-key retry, so a too-early API 42703s the replay gate that
  // stops a second copy being delivered, and `DraftsService.resolve` writes both columns in one
  // UPDATE. The FK change cannot get a marker: dropped and re-added under the same name,
  // `pg_constraint` reads identically — so this marker answers "this database is from before
  // 0095", which is the question `/health` is asked. Named rather than waved off, since the FK is
  // the half that turns a discard into a 23503.
  ["outbound_sends", "resolved_by"],
  ["outbound_sends", "sent_bcc"],
  // mail 0096_away_piles — two columns, both read by name. `away_responders.piles` is which piles
  // the responder answers: the pass's probe selects it per live responder (42703 on every away
  // cycle ahead of the migration), and the settings `PUT` writes it — the save that turns a
  // responder off fails too, the one save nobody may be prevented from making. Certifying a
  // database without it is worse than the 42703: the column IS the scope, and the branch a pass
  // falls through to when it cannot tell which piles were chosen is the branch that sends mail —
  // to exactly the correspondents this migration stops answering.
  ["away_responders", "piles"],
  // `away_sender_state.undeliverable_at` is the record that a bounce came back for an earlier
  // reply. Probed for the same reason: the candidate query reads it in a correlated EXISTS by
  // name, so a database without it 42703s the whole away pass rather than degrading — and if it
  // ever degraded instead, the degraded reading is "this address is fine", which resumes writing
  // to a dead address once per throttle interval, each attempt returning a bounce into this
  // account's own Ohbox. That is the state this migration was written to end.
  ["away_sender_state", "undeliverable_at"],
  // mail 0097_folder_state_last_error_class — one column: why the mail server refused a filing,
  // one of four words. Probed because the API reads it: the mailbox projection selects it in the
  // filtered aggregate reporting what a mailbox owes, so a too-early API 42703s `GET /mailboxes`
  // — polled every thirty seconds by the shell's status line on every open tab. The CHECK closing
  // the column to the four words gets no marker: a constraint that gained a set cannot be
  // detected by reading a column name.
  ["folder_state", "last_error_class"],
  // mail 0098_signature_html — one column: the markup half of a mailbox's signature. Probed for a
  // sharper reason than the holder columns: `effectiveMailboxSignatures` selects this column by name
  // on every `GET /consent` — the settings read every client makes at boot, not a panel somebody
  // may never open. A database certified healthy while missing it serves an account that cannot
  // load its own settings. The derived text half needs no marker: `mailboxes.signature` predates
  // the split.
  ["mailboxes", "signature_html"],
  // mail 0099_folder_state_trashed_from — one column: the folder a delete moved a message out of,
  // the only durable record of where it came from and the only thing a restore can aim at. Probed
  // because the API selects it by name on two doors: the Trash list resolves each row's
  // destination from it, the restore decides where the message goes. A too-early API 42703s both
  // — an account whose Trash screen cannot load and whose Restore cannot work. It was the newest
  // entry until 0102, which adds no column (it widens a CHECK, so its prober is
  // `MAIL_CHECK_DEFINITION_MARKERS` and the tag's "newest" sentence sits there — the tag is
  // single-valued, so the sentence moves with it).
  ["folder_state", "trashed_from"],
  // mail 0104_mailbox_takeover_intent — one column: WHICH VERB wrote the takeover stamp beside
  // it, which is what lets the lease refuse a press that asked to join a mailbox rather than take
  // it. Probed on the whole-row-select rule `signature_html` states above: `MailboxService.list`
  // selects whole rows, so an API deployed ahead of the migration 42703s the mailbox panel and
  // the connect flow. Its CHECK arrives under a NEW name in the same migration, so a name probe
  // would add nothing the column probe does not already answer, and it gets no separate entry.
  ["mailboxes", "takeover_intent"],
  // mail 0107_release_held_at — one column: the press that releases mail held at the screening
  // gate behind a rule its owner already wrote. Probed because BOTH halves name it. The API reads
  // it on `GET /screener/held-releases` and writes it on the press, and `RulesService.list`
  // selects whole rows, so a too-early API 42703s the rules surface as well as the release screen.
  // The worker's retro pass selects it per page to decide whether a walk is a release walk, so a
  // worker ahead of the migration fails every page and moves no mail at all — not just this
  // feature's. Deploy order migration → API → worker, 0034's reasoning exactly.
  ["rules", "release_held_at"],
  // mail 0108_mailbox_signed_out_at — one nullable column: the sign-out's durable stamp, so a
  // password cannot be sealed back over a sign-out that already reported success. Probed on the
  // whole-row-select rule above — `MailboxService.list` selects whole rows, so an API deployed
  // ahead of the migration 42703s the mailbox panel — and the credential writers read it to
  // refuse a save that began before the sign-out, on this computer or a phone paired to it.
  ["mailboxes", "signed_out_at"],
  // mail 0110_resurface_time — one column on `account_settings`: the wall clock a person's
  // resurfaced mail comes back at. Probed on 0109's door and for 0109's reason — `consentSettings`
  // selects this table whole on every `GET /consent`, the settings read every client makes at
  // boot, so an API deployed ahead of the migration 42703s an account's own settings rather than
  // just this chooser. No worker half: the worker compares the stored instant and never reads the
  // preference. Deploy order migration → API.
  ["account_settings", "resurface_time"],
  // mail 0111_mailbox_erased_at — one column on `mailboxes`: the instant the erasure sweep took
  // that mailbox's mail. Probed on the whole-row-select rule: the mailbox row is selected whole
  // on the mailbox reads every surface makes, so an API deployed ahead of the migration 42703s
  // them rather than just the fence that reads the stamp. Deploy order migration → API.
  ["mailboxes", "erased_at"],
  // mail 0112_idempotency_erased_at — one column on `idempotency_keys`: when an erasure replaced
  // the response that row had stored. The heaviest of this pair, because the replay path reads it
  // on EVERY idempotent request (`lookupIdempotent`, then the 410 fence in `middleware.ts`), so an
  // API deployed ahead of the migration 42703s every retried mutation on every surface rather
  // than one feature's route. Deploy order migration → API.
  ["idempotency_keys", "erased_at"],
  // mail 0113_refresh_consumed_by_attempt — one column on `refresh_tokens`: which attempt spent
  // this token, so a retry of a refresh whose answer was lost stops reading as a replay. The
  // most load-bearing marker in this list, because the write is not on a feature's own route —
  // `rotateRefresh`'s consuming UPDATE sets it on EVERY rotation, so an API deployed ahead of the
  // migration 42703s `POST /auth/refresh` itself and every client on every surface stops being
  // able to renew. Deploy order migration → API, and this marker is what makes a wrong order a
  // 503 rather than a fleet-wide sign-out.
  ["refresh_tokens", "consumed_by_attempt"],
  // mail 0114_away_rotation_stamp — one column on `away_responders`: the instant the away pass
  // last walked a responder, which is what rotates its per-run page. Probed because the pass
  // ORDERS BY it on every tick and the API host is where the pass runs, so an API deployed ahead
  // of the migration 42703s the probe and NOTHING is answered — fleet-wide, not for one account.
  // `AwayResponderService.get` selects the row whole as well, so the away settings screen fails
  // with it. No worker half: the worker only pokes the route. Deploy order migration → API.
  ["away_responders", "last_considered_at"],
  // mail 0115_first_sync_budget_stop — two columns on `mailbox_folders`: where a budgeted first
  // sync stopped. ONE marker for the pair, on 0083's argument (one migration is one transaction,
  // so one probe detects both) and probed on the whole-row rule: `MailboxService.toDTO` does
  // `select().from(mailbox_folders)` for every mailbox, so an API deployed ahead of the migration
  // 42703s `GET /mailboxes` — the shell's own 30 s poll, and the read every surface boots from.
  // The worker half degrades rather than failing: its cursor build reads the same rows through
  // the repo, so the same absence would take the sync cycle with it. Deploy order:
  // migration → API → worker. No CHECK marker (two nullable integers close no set), no INDEX
  // marker (nothing looks a stop up — it rides the folder rows a cursor build already reads).
  ["mailbox_folders", "budget_stop_uid"],
  // mail 0116_unsub_drain_cursor — two new tables, one marker each on the column an API route
  // reads. `unsubscribe_examined` is filtered by `message_id` where the drain joins it to decide
  // what it has already seen, and the mailbox erasure deletes by the same column; account deletion
  // takes the table by `account_id`, so one probe on the pair's own migration covers both readers.
  // `unsubscribe_drain_state` is read whole by `readDrainCursor` on every drain run, which is an
  // API route (`internal.ts`), so an API deployed ahead of the migration 42703s the drain and the
  // erasure fence rather than degrading. One probe per table on 0083's argument: one migration is
  // one transaction, so a facet's columns arrive together. Deploy order migration → API.
  ["unsubscribe_examined", "message_id"],
  ["unsubscribe_drain_state", "cursor_at"],
  // mail 0117_junk_rescues — one column on the new `junk_rescues` table; probing a column proves
  // the table. Its absence is the loud kind on the write side and the SILENT kind on the read
  // side, which is why it is here: the rescue route INSERTs on every "not junk" press, so a
  // too-early API 42P01s the press and the person is told the move failed — but the WORKER's pass
  // reads the table inside a try/catch per cycle, so an un-migrated database drains nothing while
  // every other pass runs and the mailbox looks healthy. The `/health` refusal is what names the
  // file instead. Deploy order migration → API → worker.
  ["junk_rescues", "folder"],
  // mail 0119_messages_arrived_at — the honest arrival the Ohbox sorts by. The SILENT kind: an
  // API ahead of the migration writes no arrival at ingest and every row it takes in keeps its
  // header position for ever, because the column takes no backfill and NULL means "not
  // recorded". Nothing 42703s and nothing looks wrong — the mailbox just quietly files a batch
  // of mail by a date its sender wrote. Deploy order migration → API.
  ["messages", "arrived_at"],
  // mail 0147_messages_open_read_at — when a message was read in ohmail while it was the open row,
  // which places it at the top of "Earlier". BOTH kinds: whole-row-select on the read side
  // (`select().from(messages)` on the list, the single read, the delta feed and the snapshot — a
  // too-early API 42703s every read surface, the `last_read_at` case above) AND loud on the write
  // side (the stamp's UPDATE 42703s every held read). Deploy order migration → API.
  ["messages", "open_read_at"],
  // mail 0120_held_release_dismissed — the dismissed held-release offer's fingerprint on
  // `account_settings`. The LOUD kind: `GET /screener/held-releases` SELECTs the column on every
  // Screener open, so an API ahead of the migration 42703s the read and the release row
  // disappears from a surface that has mail to release. Deploy order migration → API.
  ["account_settings", "held_release_dismissed"],
  // mail 0121_release_refusal — why a standing stop has not finished. The SILENT kind: the
  // release pass writes the refusal inside its own guarded UPDATE, and against an un-migrated
  // database that write 42703s into the arm's catch — the pass carries on exactly as before the
  // column existed, the pane keeps the ordinary pending sentence, and nothing looks wrong while
  // the one state the column exists to name goes unnamed. Deploy order migration → API/engine.
  ["mailboxes", "release_refusal"],
  // mail 0122_change_log_retention — the retention floor. `seqBounds` reads it on EVERY resuming
  // `/sync`, so an API deployed ahead of the migration answers 42703 on the whole delta surface:
  // every open client's poll loop fails at once. The marker makes that deployment name the
  // missing migration instead of leaving a 500 nobody can attribute. (0123 and 0124 are probed
  // by their CHECK definitions below.) Deploy order migration → API → worker.
  ["account_sync_state", "pruned_through_seq"],
  // mail 0125_message_search — the search document and the backfill's completion marker. The LOUD
  // kind: ingest writes the document in the commit transaction and `GET /search` reads it, so an
  // API ahead of the migration fails every ingest and every search on a missing relation — the
  // marker names the migration instead. Deploy order migration → API → worker.
  ["message_search", "terms"],
  // mail 0126_mailbox_erasure_done — when a per-mailbox erasure finished. The LOUD kind: `GET
  // /mailboxes` filters on it on every poll, so an API ahead of the migration 42703s the list and
  // every pane that reads it goes blank; the worker's erasure pass reads it too. Deploy order
  // migration → API → worker.
  ["mailboxes", "erasure_done_at"],
  // mail 0127_mailbox_signed_out_meta — where a signed-out mailbox lives. `PATCH /mailboxes/:id`
  // reads it on a mailbox with no credential row, so an API ahead of the migration 42703s that
  // write; the local engine's sign-out writes it. Deploy order migration → API → worker.
  ["mailboxes", "signed_out_meta"],
  // mail 0128_rule_person_decided — who made a rule's decision. The unsubscribe drain reads it on
  // every run and the screener decide writes it, so an API ahead of the migration 42703s both.
  // Deploy order migration → API → worker.
  ["rules", "person_decided_at"],
  // mail 0129_profile_import_ask — a press of Import settings the organizer finishes. The POST,
  // the status read and every organizer tick read the row's ask columns, so an API or a worker
  // ahead of the migration 42703s all three. Deploy order migration → API → worker.
  ["mailboxes", "profile_import_ask_fingerprint"],
  // mail 0130_mailbox_sync_soft_states — when a cycle last read a never-completed mailbox. The
  // `sync_lag` rule reads it on every alert pass and the worker writes it, so a host ahead of the
  // migration fails the pass on 42703. Deploy order migration → API → worker.
  ["mailboxes", "sync_progress_at"],
  // mail 0132_mailbox_sent_folder — the mailbox's own Sent folder. The worker's attach writes it
  // and correspondent knowledge reads it in the Screener's routes and passes, so an API or worker
  // ahead of the migration 42703s both. Deploy order migration → API → worker.
  ["mailboxes", "sent_folder"],
  // mail 0133_screener_auto_act — the act on suggestions' own consent and its refusal on the
  // suggestion row. `GET /consent` selects the settings row whole and the suggestion entity selects
  // the refusal, so an API ahead of the migration 42703s both. Deploy order migration → API → worker.
  ["routing_decisions", "act_refusal"],
  ["account_settings", "screener_auto_act_at"],
  // mail 0135_organizer_parked_at — when the wall released a mailbox. The worker's roster reads it
  // every pass and `GET /account/access` writes the resume over it, so a host ahead of the migration
  // 42703s both. Deploy order migration → API → worker.
  ["mailboxes", "organizer_parked_at"],
  // mail 0137_draft_forward_of — the message a draft forwards. Every draft read and write names
  // the column, so a host ahead of the migration 42703s both. Deploy order migration → API.
  ["drafts", "forward_of_message_id"],
  // mail 0138_auto_filing_undone_at — the Screener's automatic filing, put back. The auto-apply
  // candidate statement and the undo both name the column, so a host ahead of the migration 42703s
  // both. Deploy order migration → API → worker.
  ["folder_state", "auto_filing_undone_at"],
  // mail 0145_press_decided_at — when a decision about a message's placement, read state or triage
  // was placed. The state verbs write all three and the stale-press floor reads them, so an API
  // ahead of the migration 42703s every move, delete, read and triage. Deploy order migration → API.
  ["folder_state", "decided_at"],
  ["flag_state", "decided_at"],
  ["message_states", "decided_at"],
  // mail 0148_messages_sender_check — who made a contact (the gate's read of `contacts` selects it)
  // and the identity fact on every message (the ingest commit writes it), so a worker ahead of the
  // migration 42703s on both. Deploy order migration → API → worker.
  ["contacts", "source"],
  ["messages", "sender_check"],
  // mail 0149_messages_sender_check_by — which writer gave the identity fact. The ingest commit and
  // every fact write name it and the Screener's held-claim term reads it, so a worker or an API ahead
  // of the migration 42703s. Deploy order migration → API → worker.
  ["messages", "sender_check_by"],
  // mail 0150_list_addresses — the addresses a mailing list posts as with the brands a press
  // consented there (the gate's `knownSenders` read selects both) and the backfill's stamp (the
  // tail reads it per account), so a worker ahead of the migration fails both reads. Deploy order
  // migration → API → worker.
  ["list_addresses", "consented_brands"],
  // mail 0151_mailboxes_gap_since — the gap window and its offer, one transaction. LOUD: every
  // mailbox read names the columns. Deploy order migration → API → worker.
  ["mailboxes", "gap_since"],
  // mail 0155_outbound_sends_rearm — the re-arm's attempt count and deadline, one transaction. LOUD:
  // every reservation read selects the whole row and the reconcile pass names both. Deploy order
  // migration → API → worker.
  ["outbound_sends", "attempts"],
  // mail 0156_routing_decisions_sender_reason — the fact that capped a stored suggestion. Both
  // suggestion writers (the pressed purchase and the worker's pass) insert it and the act reads it,
  // so an API or worker ahead of the migration 42703s. Deploy order migration → API → worker.
  ["routing_decisions", "sender_reason"],
  // mail 0158_mailboxes_gap_strangers — the gap offer's stranger count. LOUD: every mailbox read
  // names the column. Deploy order migration → API → worker.
  ["mailboxes", "gap_strangers"],
  // mail 0159_rules_settled_press_at — the reader belt's press stamp. LOUD, on 0050's whole-row
  // argument: `materializeRule`, the `/sync` page and `drizzle-repo.ts#listRules` all
  // `select().from(rules)`, so an API ahead of the migration 42703s the rules surface and a worker
  // stops filing mail. Deploy order migration → API → worker.
  ["rules", "settled_press_at"],
  // mail 0162_outbound_sends_offer_state — whether a send attempt may have offered its message;
  // `send()` writes it at the reservation, so an API ahead of the migration 42703s every send.
  // Deploy order migration → API → worker.
  ["outbound_sends", "offer_state"],
  // mail 0164_messages_server_missing — a letter the mail server lost, kept in the mirror. LOUD:
  // `select().from(messages)` on every read surface and in the worker's dedup lookup. Deploy order
  // migration → API → worker.
  ["messages", "server_missing_at"],
  // mail 0166_account_storage_facts — the storage counter's facts. LOUD: the trim, the arrival of a
  // letter withheld for space and the erase write `husked_for_space` with the bytes, and the staff
  // account page reads it. Deploy order migration → API → worker.
  ["account_storage", "husked_for_space"],
  ["account_storage", "blocked_at_cap"],
  // mail 0167_rules_refile — a Rules-page Change's re-filing, two columns added in one entry (one
  // facet). LOUD, on 0159's whole-row argument: every `select().from(rules)` names both, so a worker
  // or an API ahead of the migration 42703s. Deploy order migration → API → worker.
  ["rules", "refile_from"],
  // mail 0168_drafts_forward_parts — a forward's kept files. LOUD: `materializeDraft` and the send
  // select `drafts` whole. Deploy order migration → API → worker.
  ["drafts", "forward_parts"],
  // mail 0169_mailboxes_organized_through — where a hand-back's gap window starts, and the end of a
  // held stretch (`held_elsewhere_until`), one transaction. LOUD: the mailbox reads select the row
  // whole. Deploy order migration → API → worker.
  ["mailboxes", "organized_through"],
  // mail 0170_outbound_sent_copies — a delivered send's Sent copy, owed by the local engine until filed.
  ["outbound_sent_copies", "send_id"],
  // mail 0176_messages_unconfirmed_hold — a letter held because nothing confirmed a company's own
  // address. LOUD: `select().from(messages)` on every read surface and in the ingest's insert. Deploy
  // order migration → API → worker.
  ["messages", "unconfirmed_hold"],
  // mail 0178_rule_removals — the rules a person removed, published beside the rules in the settings
  // copy. A new table: deploy order migration → API → worker.
  ["rule_removals", "rule_key"],
  // mail 0179_scheduled_send_files — a scheduled letter's file count, and its files kept on the
  // desktop's store. LOUD: `select().from(drafts)` on every draft read and in the pass. Deploy order
  // migration → API → worker.
  ["drafts", "send_files"],
  ["scheduled_send_files", "send_key"],
  // mail 0180_scheduled_send_files_sealed — a server's kept piece sealed under its own wrapped key.
  // LOUD: the schedule route writes it and the pass reads it on every letter with files. Deploy order
  // migration → API → worker.
  ["scheduled_send_files", "dek_enc"],
  // mail 0183_outbound_sent_copies_staged_parts — a Cloud copy kept without its uploaded files, until when
  // and when next (`files_until`, `files_next_attempt_at`, the same migration's twins). LOUD: the send door
  // writes all three and the late pass reads them on every claim. Deploy order migration → API → worker.
  ["outbound_sent_copies", "staged_parts"],
  // mail 0184_account_settings_impersonation_filing — the switch for filing a held impersonation to Spam.
  // LOUD: the export and the settings reads select the row whole. Deploy order migration → API → worker.
  ["account_settings", "impersonation_filing_off_at"],
  // mail 0210_account_settings_subject_heading — where a conversation's subject stands, with the instant it
  // was stated. LOUD: the consent read, the export and the organizer's settings copy select the row, so a host
  // ahead of the migration fails at each. The marker probes the second column, so both are there. Deploy order
  // migration → API → worker.
  ["account_settings", "subject_heading_at"],
  // mail 0201_account_on_borrowers — the account on the six tables that borrowed their parent's.
  // LOUD: every insert into them names the column and the two reconcile polls bind it, so a
  // worker or an API ahead of the migration 42703s on every write and every cycle. Deploy order
  // migration → API → worker.
  ["message_bodies", "account_id"],
  ["folder_state", "account_id"],
  ["flag_state", "account_id"],
  ["mailbox_credentials", "account_id"],
  ["mailbox_folders", "account_id"],
  ["pairing_tokens", "account_id"],
  // mail 0203_pass_progress — where each one-time pass stands, one row per pass and subject (the
  // fourteen marks that stood on `mailboxes` and `account_settings`). LOUD: the kickstart's mark
  // rides the mailbox read of every sync visit, search asks the search pass's mark with every
  // answer, and each pass reads its own before it starts, so a worker or an API ahead of the
  // migration 42P01s on all three. Deploy order migration → API → worker.
  ["pass_progress", "job"],
  // mail 0204_message_invitations — the identity of an invitation a letter carried, one row per
  // letter, with the answer on record. LOUD: ingest writes it in the letter's transaction and every
  // message read joins it, so a host ahead of the migration fails on both. The marker probes the
  // last column the entry gained, so a store that ran the entry before it had the letter's stamp
  // reads red. Deploy order migration → API → worker.
  ["message_invitations", "stamped_at"],
  // mail 0205_calendar — the calendar's ten tables, one probe each. LOUD in one place: the key
  // rotation's census counts `cal_credentials` with every other sealed column, at each start of
  // the worker and under `/health`, so a host ahead of the migration 42P01s there. The other nine
  // are the SILENT kind until the calendar's store is built; their markers say the entry ran.
  ["cal_connections", "provider"],
  ["cal_credentials", "secret_enc"],
  ["cal_calendars", "provider_id"],
  ["cal_events", "uid"],
  ["cal_attendees", "address"],
  ["cal_alarms", "minutes_before"],
  ["cal_writes", "idempotency_key"],
  ["cal_links", "uid"],
  ["cal_suggestions", "evidence"],
  ["cal_settings", "enabled_at"],
  // mail 0208_recipient_keys_column — the recipients' key, stored: a column the database generates
  // from mail 0154's function. LOUD: the schema declares it, so every read of whole letters names it
  // (the list, the single read, the delta feed, the snapshot, the ingest's insert) and the search's
  // recipient filter reads it; a host ahead of the migration 42703s on all of them. Deploy order
  // migration → API → worker, which the 2.0 transition's closed window keeps.
  ["messages", "recipient_keys"],
  // mail 0209_app_handoff — a phone app's handoff of its sign-in to its sibling. LOUD: the handoff's mint writes
  // both binding columns and every redeem of the grant asks for them, and a device's take-back reads the lineage,
  // so a host ahead of the migration fails at each. Deploy order migration, then the API.
  ["pairing_tokens", "handoff_from_device_id"],
  ["devices", "handed_off_from"],
  // mail 0212_devices_revoked_at — when a named device was taken back in Devices. LOUD: the settings record counts
  // the column at every read (`materializeSettings`: the snapshot's first page and every settings change of the
  // feed), so a host ahead of the migration 42703s on each. Deploy order migration, then the API.
  ["devices", "revoked_at"],
  // The calendar feed and export read this column to keep availability identities stable.
  ["cal_calendars", "availability_key"],
  // The invitation reader and calendar feed require these fields on the rows they serve.
  ["message_invitations", "proposal"],
  ["cal_events", "removed_occurrences"],
  ["cal_calendars", "native_move"],
  ["cal_events", "portable_copy"],
  ["message_invitations", "hosted_details"],
  // The calendar feed shows the local colour and uses the connection’s organizer identity for invitations.
  ["cal_calendars", "local_color"],
  ["cal_connections", "organizer_addresses"],
  // The calendar feed and sync read the server's automatic scheduling capability.
  ["cal_calendars", "auto_schedule"],
  ["cal_events", "mail_answer"],
  // Calendar moves require the provider to confirm that a Google event is an ordinary event.
  ["cal_events", "google_default_event"],
  ["cal_events", "calendar_organizer"],
  ["cal_calendars", "read_checkpoint"],
  ["cal_events", "seen_in_reading"],
  ["cal_calendars", "read_owner"],
  ["cal_events", "google_exclusion_sources"],
  ["cal_events", "provider_modified_at"],
  // Draft reads select the full row, including the messages to forward.
  ["drafts", "forward_sources"],
  // Reply reads include the version the person did not keep open.
  ["drafts", "reply_alternate"],
  // Draft reads include the picked filenames needed to warn when bytes stayed on another device.
  ["drafts", "attachment_names"],
  ["rules", "by_ohmail"],
  // A provider's notice is spaced from the last reading, whether it changed anything or not.
  ["cal_connections", "last_read_at"],
  ["cal_calendars", "last_read_at"],
  // A Google or Outlook calendar read whole under an older reader is read whole once more.
  ["cal_calendars", "reader_revision"],
  ["cal_calendars", "whole_read_wait"],
  // Rule reads select the conversation a sender was let in through, and the thread admission's undo reads it.
  ["rules", "admitted_thread_id"],
  ["folder_state", "admission_thread_id"],
  ["message_bodies", "remote_content_published"],
  // Mailbox reads include when organizer folder access became blocked.
  ["mailboxes", "organizer_folder_block_since"],
  ["rules", "route_updated_at"],
  // mail 0249_needs_action — every message read joins the open lift, the switch is read per account
  // by the pass, and the Excluded list by the settings. Deploy order migration → API → worker.
  ["needs_action_letters", "verdict"],
  ["needs_action_exclusions", "learned"],
  ["account_settings", "needs_action_at"],
  // mail 0250_needs_action_matter — the pass selects the matter and the signature read at intake, and
  // the settings read the Screened out switch. Deploy order migration → API → worker.
  ["needs_action_letters", "signature"],
  ["account_settings", "needs_action_screened_at"],
  ["account_settings", "needs_action_off"],
  // mail 0252_send_recovery — install the new roster after migration and before starting services.
  ["outbound_sends", "rechecked_at"],
  // mail 0253_account_preferences
  ["account_settings", "ui_preferences"],
  // mail 0254_message_thread_citations
  ["message_thread_citations", "priority"],
  // mail 0255_inbox_checked_at
  ["mailboxes", "inbox_checked_at"],
  ["account_settings", "fault_reports_asked_at"],
  // mail 0257_draft_files
  ["draft_files", "expires_at"],
  // mail 0258_draft_saved_by: every save of a draft writes it
  ["drafts", "saved_by"],
  // mail 0259_mailbox_sender_name_decided: every whole read of a mailbox names it
  ["mailboxes", "sender_name_decided_at"],
  // the same migration: every appointment writes it, and every whole read of a draft names it
  ["drafts", "send_name"],
  // mail 0260_draft_send_clock: the same
  ["drafts", "send_clock"],
] as const;

/**
 * The cloud half of the marker census lives in `./health-cloud.js`. Its entries are Cloud table and
 * column names, and this module ships in the desktop engine through `health.ts`, so they may not
 * live here. A local install declares `schemaTier: "mail"` and is probed against this tier; the
 * hosted set arrives through the census `health-cloud.ts` registers (`health-census.ts`).
 */

/**
 * Index markers — migrations whose whole content is an index, which a column probe cannot see:
 * `information_schema.columns` is blind to indexes, so such a migration used to be invisible to
 * `/health` and the deployment certified `schemaOk: true` on a database the fix was missing from.
 * Not cosmetic: `mailboxes_active_address_uq` is the only thing between `POST /mailboxes` and two
 * rows for one address — `create` performs no pre-check, so its 409 is entirely contingent on the
 * index raising 23505; absent it, the worker rosters two IMAP runtimes for one physical mailbox.
 * Counted into the same `found`/`expected` totals as the column markers: the `/health` body may
 * not gain a key. Probed by DEFINITION (see {@link IndexMarker}), never by name alone.
 */
export const SCHEMA_INDEX_MARKERS: ReadonlyArray<IndexMarker> = [
  ["message_thread_citations_pk", "ON public.message_thread_citations USING btree (account_id, cited_id, message_id)"],
  ["message_thread_citations_order_uq", "ON public.message_thread_citations USING btree (message_id, priority)"],
  ["folder_state_search_folder_idx", "ON public.folder_state USING btree (account_id, desired_folder, message_id)"],
  ["messages_search_native_folder_idx", "ON public.messages USING btree (account_id, ((native_locator ->> 'folder'::text)), id)"],
  // mail 0021_mailbox_address_unique
  ["mailboxes_active_address_uq", "ON public.mailboxes USING btree (account_id, lower(address))"],
  // mail 0034_rule_retro. Listed for the same property as the one above and not for symmetry:
  // its absence is SILENT. Nothing raises, no query is wrong, and every test stays green — the
  // retro pass simply computes each page by a sequential scan of the account's messages, once
  // per page, once per worker cycle, per owed rule, until the cycle stops finishing. There was
  // no index on `messages.from_address` of any kind before this migration.
  ["messages_account_from_addr_idx", "ON public.messages USING btree (account_id, lower(from_address), id)"],
  // mail 0043_ohbox_tidy. Listed for the same property as the two above: its absence is SILENT. The
  // Ohbox backlog re-route pass excludes any message the user has dragged back into the Ohbox with a
  // `NOT EXISTS (move-to-INBOX change row)`, and `change_log`'s only index is its PK `(account_id,
  // seq)`. Without this partial index that `NOT EXISTS` is a full scan of the account's whole change
  // log per candidate, per page, per cycle — no query is wrong, every test stays green, and the only
  // symptom is a worker cycle that stops finishing, which is exactly what this list exists for.
  ["change_log_move_to_inbox_idx", "ON public.change_log USING btree (account_id, entity_id)"],
  // mail 0071_withheld_provenance_index. Listed for the same property as the three above: its
  // absence is SILENT. The worker's `junk_filed` convergence pass (`junk-restore.ts`) walks
  // `message_bodies` by `withheld_reason` once per cycle per mailbox to find the few husks whose
  // message is alive in a watched folder again; without this partial index that read tests the
  // marker on every body of the mailbox, per cycle — no query is wrong, every test stays green,
  // and the only symptom is a worker cycle that stops finishing on a large mailbox.
  ["message_bodies_withheld_idx", "ON public.message_bodies USING btree (withheld_reason, message_id)"],
  // mail 0080_sessions_access_token_hash_idx. Listed for the same property as the four above,
  // and it is the sharpest instance of it yet: `resolveSession` is the FIRST thing every
  // authenticated request does, its predicate is `access_token_hash = $1`, and without this
  // index that is a sequential scan of a table that grows monotonically (sessions are marked
  // revoked, never reaped) and whose row count any caller with one account's credentials can
  // raise at request rate. Absent, nothing raises and every test stays green; the only symptom
  // is every user's every request paying for every session the deployment has ever minted.
  // 0080 is `CREATE INDEX IF NOT EXISTS`, a no-op over any index of that name — hence the needle.
  ["sessions_access_token_hash_idx", "ON public.sessions USING btree (access_token_hash)"],
  // mail 0118_account_isolation. The one entry here whose absence is NOT silent, listed for the
  // OPPOSITE reason to the five above: these fourteen unique indexes exist to be REFERENCED by the
  // composite account keys the same migration adds, so a database without them carries no
  // account-scoped foreign key either and a cross-account parent goes unguarded. The index is this
  // migration's probe; the keys themselves are the subject of the sixth class below
  // (`SCHEMA_FK_MARKERS`), which the CLOUD half of the same change — foreign keys and nothing
  // else — is what forced into existence.
  ["messages_id_account_uq", "ON public.messages USING btree (id, account_id)"],
  // mail 0125_message_search. The SILENT kind, like the first five: without the two word indexes
  // every search is a sequential scan of the account's documents — nothing raises, every test
  // stays green, and the first page stops answering in milliseconds. Mail
  // 0152_search_gin_pending_bounded bounds their pending list (every search read up to 4 MB of every
  // account's) and the needle carries it: ONE marker per index, because the probe counts index rows
  // and a second entry for one index is never found.
  ["message_search_head_tsv_idx", "ON public.message_search USING gin (head_tsv) WITH (gin_pending_list_limit='256')"],
  ["message_search_text_tsv_idx", "ON public.message_search USING gin (text_tsv) WITH (gin_pending_list_limit='256')"],
  // mail 0208_recipient_keys_column, which dropped mail 0154's expression index for this one. The
  // SILENT kind: without it a search by recipient reads every letter of the account, nothing raises
  // and the page stops answering in milliseconds. The needle carries the bounded pending list.
  ["messages_recipient_keys_column_idx", "ON public.messages USING gin (recipient_keys) WITH (gin_pending_list_limit='256')"],
  // mail 0018_login_email_identity, listed last because it was found last. The SILENT kind: the
  // registration's check reads before it inserts, so only this index serializes two registrations
  // of one address, and `register` catches its 23505. Absent, both commit and a login opens
  // whichever row Postgres returns first. `invites.revoked_at` vouched for it while both halves
  // were one migration; since the split they run in separate transactions.
  ["users_email_unique_idx", "ON public.users USING btree (email)"],
  // mail 0136_screener_probe_indexes. The SILENT kind: the Screener passes ask each once per held
  // row, and without them scan approvals and drafts under every page — no query is wrong, every
  // test stays green. (The third, `rules_account_match_key_idx`, repeated `rules_account_key_idx`
  // for enabled rules alone and left with mail 0202.)
  ["approvals_account_message_idx", "ON public.approvals USING btree (account_id, message_id) WHERE (message_id IS NOT NULL)"],
  ["drafts_account_reply_idx", "ON public.drafts USING btree (account_id, in_reply_to_message_id) WHERE (in_reply_to_message_id IS NOT NULL)"],
  // mail 0144_rule_person_decided_backfill. The SILENT kind: the one read of a graduation asks, per
  // learned sender the pipeline meets, whether a person decided under its key, paused rows included,
  // and without this index that is a scan of the account's rules. Committed with 0144's two backfill
  // classes in one transaction, so its presence also says they ran.
  ["rules_account_key_idx", "ON public.rules USING btree (account_id, TRIM(BOTH FROM lower(match)))"],
  // mail 0157_messages_sender_date. The SILENT kind: the Screener cutline probe dates each held
  // sender's mail by this key, and without it reads every message of the sender from the heap.
  ["messages_account_sender_date_idx", "ON public.messages USING btree (account_id, lower(from_address), COALESCE(date, created_at))"],
  // mail 0160_folder_state_outstanding, on the account's own column since mail 0201. The SILENT
  // kind: without it the poll's filing statement reads every outstanding filing of every account.
  ["folder_state_outstanding_idx", "ON public.folder_state USING btree (account_id, message_id) WHERE ((reconcile_status = 'pending'::text) AND (last_set_by = 'us'::text) AND (desired_folder <> observed_folder))"],
  // mail 0161_mailboxes_account_idx. The SILENT kind: without it the list read walks every mailbox.
  ["mailboxes_account_idx", "ON public.mailboxes USING btree (account_id, id)"],
  // mail 0171_messages_arrival_key. The SILENT kind, 0139's on the key every page walks since: a
  // header after its arrival no longer decides. The needle is that clamp arm.
  ["messages_account_arrival_key_idx", "WHEN ((date <= arrived_at) AND ((arrived_at - date) <= '48:00:00'::interval)) THEN date"],
  // mail 0181_reconcile_pending_queue, on the account's own column since mail 0201. The SILENT
  // kind: without them each reconcile poll reads the whole of folder_state or flag_state. Keyed by
  // the account, so no reader walks another account's queue.
  ["folder_state_pending_queue_idx", "ON public.folder_state USING btree (account_id, updated_at, message_id) WHERE (reconcile_status = 'pending'::text)"],
  ["flag_state_pending_queue_idx", "ON public.flag_state USING btree (account_id, updated_at, message_id) WHERE (reconcile_status = 'pending'::text)"],
  // mail 0200_search_one_generation. The SILENT kind: the mailbox's counts read `messages` by
  // account and mailbox, and without it each is a walk of the account's letters. The entry's other
  // statements are drops, which no class probes.
  ["messages_account_mailbox_idx", "ON public.messages USING btree (account_id, mailbox_id)"],
];

/**
 * CHECK-constraint markers — invisible to both probes above, for the reason the index list
 * exists: `information_schema.columns` cannot see a constraint and `pg_indexes` cannot either, so
 * mail 0022, whose entire content is one CHECK, would have been certified applied on a database
 * that never took it. `message_bodies_html_cap` earns its place on what breaks without it: the
 * last of three defences against unbounded stored HTML and the only one living in the database —
 * without it `message_bodies` re-bloats silently under any regression in
 * `html-storage.ts`/`mime.ts`, and the first symptom is Postgres refusing writes for the whole
 * project. Counted into the same totals as the other lists.
 */
export const SCHEMA_CHECK_MARKERS: ReadonlyArray<string> = [
  "message_bodies_html_cap",       // mail 0022_message_body_html_cap
  // mail 0202_retired — the shape behind `mailboxes.disabled_reason` (mail 0027's member list until
  // then). It gets its own marker rather than riding on the column's, because the column and the
  // constraint fail DIFFERENTLY and only one of them is loud: a missing column raises 42703 on the
  // first read, while a column present WITHOUT its CHECK accepts anything the write site lets
  // through and says nothing.
  "mailboxes_disabled_reason_shape",
  // mail 0202_retired — the shape behind `mailboxes.sync_blocked_reason` (mail 0029's member list
  // until then), for the same reason as the line above, and with one more consumer that makes it
  // sharper. The shape is what the operator-console isolation test relies on when it classifies
  // the column as REFUSED_BY_CONSTRAINT rather than tainting it: the argument "no value a mail
  // server chose can reach an operator's screen through this field" is an argument ABOUT THE
  // CHECK. A column present without it silently becomes free text that the worker's own writes
  // would keep filling correctly — so nothing in the product misbehaves, no test notices, and the
  // isolation claim quietly rests on nothing.
  "mailboxes_sync_blocked_reason_shape",
  // mail 0037_draft_html — the 256 KiB ceiling on `drafts.html`. It is listed for
  // `message_bodies_html_cap`'s reason with one difference that argues FOR it rather than
  // against: this is the only column on `drafts` whose size a hostile client chooses directly.
  // Every other composable field is a subject line or an address list the service parses and
  // bounds; `html` is bytes posted verbatim. `DraftsService` refuses above the cap with a 400,
  // and that refusal is code, which can regress — at which point the column silently accepts
  // whatever the write site lets through and nothing raises, which is the exact shape of the
  // 0027 argument on a column that carries more of it.
  "drafts_html_cap",
  // mail 0044_dormancy_days_max — the one-year ceiling on `account_settings.dormancy_days`, and the
  // FIRST CHECK marker that is not about storage size. It is listed on `message_bodies_html_cap`'s
  // rule and it is the sharpest case of it: the migration's ENTIRE content is this constraint (there
  // is no column to add — 0035 created `dormancy_days`), so a database that ran through 0043 but not
  // 0044 has every column marker present and is invisible to the column probe. What that database
  // loses is not a slow path but a LOUD crash the bound exists to prevent — a stored value above the
  // cap makes `cutlineCounts`' `toISOString()` throw `RangeError`, and `GET /consent` 500s for that
  // account on every tab load. `setDormancyDays` refuses >365 with a 400, but that refusal is code and
  // can regress; the CHECK is the one layer that holds for every writer, and this marker is what makes
  // a deploy against a database missing 0044 say `503 schema_incomplete` and name the file to run.
  "account_settings_dormancy_days_max",
  // mail 0050_rule_subject_contains — the constraint making NULL the only representation of "no
  // subject term". Listed on 0027's rule (the column and the CHECK fail differently, only one
  // loud) and its sharpest instance: what the CHECK forbids is an ambiguous value, not an
  // oversized one. Without it `''` and `' '` are storable, and every reader decides independently
  // whether they mean absent — the first one that stops agreeing produces a rule matching every
  // subject while its row reads as specific, and nothing raises. `RulesService` refuses the same
  // shapes with a 400, but that is code and can regress; the CHECK holds for every writer, the
  // retro pass and any future importer included.
  "rules_subject_contains_nonempty",
  // mail 0052_rule_body_contains — the same constraint for the third term, on 0050's argument
  // verbatim: what it forbids is the AMBIGUOUS value, `''` and `'   '`, whose first
  // reader-disagreement is a rule that matches EVERY MESSAGE while its row reads as specific —
  // and for a body term "every message" is literal, since every message has a body to substring.
  // Same predicate, same six-character class, and the pg test pins the two constraints'
  // definitions equal up to the column name. It was the newest entry here until mail 0053's locale
  // set landed below it.
  "rules_body_contains_nonempty",
  // mail 0053_account_locale — the closed set behind `account_settings.locale`. The clearest
  // loud/silent asymmetry in this list: a missing column 42703s the whole consent surface on the
  // next request, while a column present without its constraint accepts any string — and every
  // consumer of a wrong value degrades silently (`loadCatalog` falls back to English, the server
  // render falls back, `normalizeLocale` answers null), so a stored `'fr'` or `''` is a language
  // setting that simply does not work, with nothing to grep for. The service validates the same
  // set with a 400; the CHECK is the layer that holds for a hand-run UPDATE, a future admin tool
  // and any importer.
  "account_settings_locale_supported",
  // mail 0082_theme_face — the closed set behind `account_settings.theme_face`. Listed on
  // 0027's rule (the column and the CHECK fail DIFFERENTLY, and only one is loud), with
  // 0053's silent-degradation shape exactly: a stored face outside the set renders as paper
  // everywhere — `consentSettings` filters it to null on the read side, the client normalises
  // it to null, the Settings row shows the device's own answer — so a setting that "does not
  // work" leaves no error in any log. The service validates the same set with a 400, but that
  // is code and can regress; the CHECK holds for a hand-run UPDATE and any importer.
  "account_settings_theme_face_supported",
  // mail 0210_account_settings_subject_heading — the pair behind `account_settings.subject_heading`, and the
  // rule that the word and its instant are stated together. SILENT without them: a word outside the pair is
  // read as nothing stated everywhere, and a word without its instant never travels. The one writer holds both;
  // the CHECKs hold for a hand-run UPDATE and any importer.
  "account_settings_subject_heading_closed",
  "account_settings_subject_heading_stated",
  // mail 0083_organizer_role — the four closed sets this migration adds, listed on 0027's rule
  // (the column and the CHECK fail differently, only one loud). `mailboxes_organizer_role_closed`
  // is the strongest here: the state it makes unrepresentable is two organizers on one mailbox —
  // a value outside the set is read as `reader` (fail-safe), but nothing stops a hand-run UPDATE,
  // and the CHECK holds when the code does not. `mailboxes_organized_by_kind_shape` (a member
  // list until mail 0202) holds a value derived from another install's claim — a header a foreign
  // writer chose, read by the account's own user — to one lower-case word (`organized_by_name`
  // deliberately has no CHECK: free text closes no set; its bound is at the write site). The other two are 0053's silent-degradation shape: a value
  // outside either set renders as "we have not looked" / the default window — a setting that does
  // not work, with nothing to grep for.
  "mailboxes_organizer_role_closed",
  "mailboxes_organized_by_kind_shape",
  "mailboxes_organizer_state_closed",
  "account_settings_screening_scope_closed",
  // mail 0063_smtp_size_probe_stamp — the closed set behind `mailboxes.smtp_size_probe_code`, and
  // the sharpest origin in this list: the stored value derives from an SMTP AUTH failure, and
  // nodemailer's message embeds the submission server's own response line — third-party text that
  // routinely contains the username and can echo a credential. The code-not-message rule in
  // `SmtpSizeFailure` keeps that off a log drain; this constraint keeps it out of a `mailboxes`
  // row. The write site takes a `SmtpSizeProbeCode`, so the compiler refuses free text today —
  // and that is code, and code regresses: `error_detail` had exactly one write-site guard and a
  // server's bracket atom walked through it.
  "mailboxes_smtp_size_probe_code_closed",
  // mail 0088_symmetric_takeover — the two closed sets on `organizer_requests`, 0053's
  // silent-degradation shape with a sharper edge. `organizer_requests_kind_closed` decides which
  // applier runs on the organizer's side of a handover; the value arrives out of an RFC822 header
  // another install wrote — untrusted by construction — and a member outside the set would be
  // resolved by whichever branch the drain falls through to, and those branches move somebody's
  // mail. `organizer_requests_state_closed` is the queue's own progress: a value outside the set
  // matches none of the four reads, so the request is neither handed over, applied, nor expired —
  // it stops moving, with nothing to grep for.
  "organizer_requests_state_closed",
  "organizer_requests_kind_closed",
  // mail 0091_request_refusal_closed — the closed set behind `organizer_requests.refused_reason`.
  // 0090 added the column as free text and the write path was already closed in code: an
  // acknowledgement is verified under the account's key before it is read, and its parser maps any
  // reason outside the eight-word vocabulary to NULL. That argument is exactly the one 0029's entry
  // above says is not enough on its own — the operator console's isolation sweep can see a
  // constraint and cannot see a parser, so a closed set that lives only in code is classified as
  // free text, correctly. With the CHECK present the column is REFUSED_BY_CONSTRAINT there, and
  // that classification is an argument ABOUT THIS CONSTRAINT: take it away and the line becomes an
  // assertion about free text while nothing in the product misbehaves and no test notices. Which is
  // why the classification and this marker landed in the same commit.
  "organizer_requests_refused_reason_closed",
  // mail 0093_outbound_send_fingerprints — `fingerprint ~ '^[0-9a-f]{64}$'`, and it is here for the
  // silent-degradation property this list exists for rather than for the send path's sake.
  //
  // The column holds a digest this codebase computes and nothing a mail server, a sender or a
  // message body can choose, so the write path is closed in code — which is exactly the argument
  // 0029's and 0091's entries above say is NOT enough on its own. The operator console's isolation
  // sweep can see a constraint and cannot see a write path, and it classifies this column as
  // refused-by-constraint on the strength of this CHECK. Take the CHECK away and that
  // classification becomes an assertion about free text while nothing in the product misbehaves
  // and no test notices. The classification, the migration and this marker are one edit.
  "outbound_send_fingerprints_hex",
  // mail 0137_draft_forward_of — a draft answers one message or forwards one, never both. The
  // service refuses the pair with a 400; this is the same rule where a write site can regress.
  "drafts_reply_xor_forward",
];

/**
 * A CHECK marker probed by its definition, not merely its name: `[conname, definitionSubstring]`
 * — the constraint must exist and `pg_get_constraintdef` must contain the substring. {@link
 * SCHEMA_CHECK_MARKERS} probes names, blind to a constraint replaced under its existing name —
 * the only way PostgreSQL amends a CHECK: both names then exist on a never-migrated database, and
 * the host serves under the old rule while `/health` says `schemaOk: true`. Cloud 0011 is that
 * shape and the reason this list exists. A substring, not the whole definition:
 * `pg_get_constraintdef` is normalized and version-dependent; the added vocabulary survives
 * upgrades and the old definition cannot satisfy it.
 */
export type CheckDefinitionMarker = readonly [conname: string, definitionSubstring: string];

/**
 * An INDEX probed by its definition: `[indexname, definitionSubstring]` against
 * `pg_indexes.indexdef`. `CREATE INDEX IF NOT EXISTS` is a no-op over ANY index of that name, so
 * a name probe certified a same-named index over another table or other columns. The needle is
 * the table and the key as Postgres renders them.
 */
export type IndexMarker = readonly [indexname: string, definitionSubstring: string];

/**
 * A column probed by its TYPE: `[table, column, udt_name]` against `information_schema.columns`.
 * A `(table, column)` pair cannot tell `integer` from `bigint`, so a migration whose whole content
 * is a type change was invisible to every other class. Mail 0131 is why this class exists.
 */
export type ColumnTypeMarker = readonly [table: string, column: string, udtName: string];

/**
 * A FUNCTION marker probed by its body — the fifth marker class, the last catalog the other four
 * cannot reach: `[proname, bodySubstring]` against `pg_proc.prosrc`. A trigger-function
 * replacement is the constraint-replacement defect one catalog over, and worse: `CREATE OR
 * REPLACE FUNCTION` changes no name, no column, no index. Cloud 0013 rode the index it happened
 * to create; cloud 0014's entire content is a replaced function body, so the class has to exist.
 * A missing entry costs the silent direction: every layer reports healthy and the newer body's
 * invariant is not enforced. `prosrc`, not `pg_get_functiondef`: the body exactly as written —
 * pick the predicate the migration added.
 */
export type FunctionDefinitionMarker = readonly [proname: string, bodySubstring: string];

/**
 * A FOREIGN KEY probed by its DEFINITION — the SIXTH marker class: `[conname,
 * definitionSubstring]` against `pg_get_constraintdef` at `contype = 'f'`. The five classes above
 * cannot see one at all: both constraint probes are scoped `contype = 'c'`, and neither
 * `information_schema.columns` nor `pg_indexes` can see a constraint. By DEFINITION rather than by
 * name, because the dangerous shape here is a key recreated under its own name over FEWER columns
 * — the account column dropped out of it — which is the isolation guard gone with every name probe
 * still green. Cloud 0038 is why this class exists; mail 0095 is the shape that predicted it.
 */
export type ForeignKeyMarker = readonly [conname: string, definitionSubstring: string];

/**
 * The MAIL tier's foreign-key markers. Mail 0118 adds the fourteen unique indexes its composite
 * keys reference, and `SCHEMA_INDEX_MARKERS` probes one of those. The forward key is the first
 * probed here: a key recreated over the forward column alone would admit another account's
 * message as the original, with the column and the CHECK still present.
 */
export const SCHEMA_FK_MARKERS: ReadonlyArray<ForeignKeyMarker> = [
  ["drafts_forward_of_message_id_account_fk",
    "FOREIGN KEY (forward_of_message_id, account_id) REFERENCES messages(id, account_id)"],
  // Mail 0153_rule_revoke_keeps_its_decisions — the rule key drops its pointer on a revoke. Against
  // a 0152 database the revoke of a rule that filed a gap batch is refused 23503 and answers 500.
  ["routing_decisions_matched_rule_id_account_fk", "ON DELETE SET NULL (matched_rule_id)"],
  // Mail 0201_account_on_borrowers — a letter's body and its filing hang off the letter's own
  // account. Without the keys a row under another account's letter is accepted.
  ["message_thread_citations_message_fk", "FOREIGN KEY (message_id, account_id) REFERENCES messages(id, account_id) ON DELETE CASCADE"],
  ["message_bodies_message_id_account_fk", "FOREIGN KEY (message_id, account_id) REFERENCES messages(id, account_id)"],
  ["folder_state_message_id_account_fk", "FOREIGN KEY (message_id, account_id) REFERENCES messages(id, account_id)"],
] as const;

/* `EXPECTED_MARKERS` — the BOTH-HALVES count — moved to `./health-cloud.js` with the list it
 * derives from. {@link MAIL_EXPECTED_MARKERS} below is what this module can compute on its own. */

/**
 * The same probe for a host that only ever ran the mail journal. A desktop install migrates
 * `MAIL_JOURNAL` alone — no billing ledger, no passkey challenge store, no staff directory, and
 * it should not have them. Probed against the full set it reports `schema_incomplete` forever,
 * the opposite of what that answer means: not an unmigrated database, a complete one of a
 * different shape. Two lists rather than a flag inside the probe: the honest statement is "this
 * host expects these markers", and the count derives from the list that was asked. The index and
 * check markers are unsplit deliberately — every one names a mail table — and if a Cloud-only
 * entry is ever added, this constant is where the split happens, loudly.
 */
/**
 * The MAIL constraints probed by definition — see {@link CheckDefinitionMarker}.
 * `away_responders_piles_closed` was created by 0096 over two members and replaced by 0101 over
 * four; the name is identical on both databases, so a name probe certifies a 0096 host while the
 * constraint refuses every scope the settings pane offers. The needle is the vocabulary the
 * migration adds, and it moves with each replacement — the newest is strictly the stronger probe,
 * since a database carrying it carries every earlier member too.
 */
export const MAIL_CHECK_DEFINITION_MARKERS: ReadonlyArray<CheckDefinitionMarker> = [
  /* Mail 0123_news_pile_check — `ohmail/News` joins the away scope's members (the 0.22 folder
     rename). The needle MOVED from 0101's `ohmail/Screener`: one constraint, one definition, and against a
     0122 database a 0.22 build's scope save is refused by the old CHECK — the loud direction,
     on a settings pane somebody is using. A database carrying `ohmail/News` carries every
     earlier member too. */
  ["away_responders_piles_closed", "ohmail/News"],
  /* Mail 0202_retired — the three lists that grow keep a SHAPE, not their members: the needle is
     the shape itself. Against a 0201 database a new reason word is refused by the old member
     list, on a mailbox somebody is using; a name probe alone would not tell the two apart had the
     constraints kept their names, and it costs nothing to say what the definition is. */
  ["mailboxes_sync_blocked_reason_shape", "^[a-z][a-z0-9_:]{0,47}$"],
  ["mailboxes_organized_by_kind_shape", "^[a-z][a-z0-9_:]{0,47}$"],
  ["mailboxes_disabled_reason_shape", "^[a-z][a-z0-9_:]{0,47}$"],
  /* Mail 0134_withheld_too_large — `too_large` joins the withheld reasons (0065's constraint,
     replaced under its name). Against a 0133 database every message over the download ceiling is
     refused at ingest by the old CHECK and stays a failure row: invisible, the state it fixes. */
  ["message_bodies_withheld_reason", "too_large"],
  // Mail 0140_body_tsv_bounded — `data_too_large` joins the failure codes (the 0041 constraint,
  // replaced under its name). Against a 0139 database a message past a store limit cannot be
  // recorded as written off, so the cursor of its folder holds and the cycle fails every pass.
  ["message_failures_code_closed", "data_too_large"],
  // Mail 0164_messages_server_missing — `stale_locator` and `unconfirmed` join the filing classes on
  // both tables (0097's and 0117's constraints, replaced under their names). Against a 0163 database
  // the worker's deferral of a letter it lost track of is refused by the old CHECK.
  ["folder_state_last_error_class_check", "stale_locator"],
  ["junk_rescues_error_class_check", "stale_locator"],
  // Mail 0207_request_folder_moves — `message.file` joins the request kinds (0094's constraint) and
  // `no_such_folder` the refusals (0145's), each replaced under its name. The refusal needle MOVED
  // from 0145's `superseded`; a database carrying `no_such_folder` carries every earlier member too.
  // Against a 0205 database a reader's move into a person's own folder is refused at its door by the
  // old kind CHECK, and an organizer's refusal of one cannot be recorded, so the reader's row never
  // settles.
  ["organizer_requests_kind_closed", "message.file"],
  ["organizer_requests_refused_reason_closed", "no_such_folder"],
  // Mail 0209_app_handoff — `app-handoff` joins the pairing grants (0059's constraint, replaced under its name);
  // against an older database the handoff's mint is refused by the old CHECK.
  ["pairing_tokens_grant_check", "app-handoff"],
  // Mail 0227_calendar_session_scope — `calendar` joins the session scopes (0017's constraint, replaced under its
  // name); against an older database the calendar app's pairing is refused by the old CHECK.
  ["sessions_scope_check", "calendar"],
];

/**
 * The MAIL trigger functions probed by BODY — see {@link FunctionDefinitionMarker}. Always probed,
 * like the CHECK-definition list: a local engine runs this journal too.
 */
export const MAIL_FUNCTION_MARKERS: ReadonlyArray<FunctionDefinitionMarker> = [
  // Mail 0163_folder_state_fresh_intent — a new filing's schedule reset. Without it a message filed
  // somewhere new keeps the old refusal's sleep and reason.
  ["folder_state_fresh_intent", "NEW.last_error_class := NULL"],
  // Mail 0154_messages_recipient_keys — the recipients' key function. Since mail 0208 dropped its
  // expression index this body is the one object 0154 leaves, and `messages.recipient_keys` is
  // generated from it (0208's own markers probe the column and its index).
  ["messages_recipient_keys", "account_id::text || ':' || lower(e.addr)"],
];

/**
 * The MAIL columns probed by TYPE — see {@link ColumnTypeMarker}. Always probed, like the index and
 * CHECK lists: every entry names a mail table, so a local engine's store is incomplete without it.
 */
export const MAIL_COLUMN_TYPE_MARKERS: ReadonlyArray<ColumnTypeMarker> = [
  /* mail 0131_uid_bigint — the four IMAP locator columns, `integer` → `bigint`. A UID is unsigned
     32-bit and a server may issue one above 2^31; against an 0128 database the ingest, the failure
     ledger, "Not junk" and the settings cache all answer 22003 for it. The column exists on both
     databases, so only its type tells them apart. */
  ["message_instances", "uid", "int8"],
  ["message_failures", "uid", "int8"],
  ["junk_rescues", "uid", "int8"],
  ["mailbox_profile_mirror", "uid", "int8"],
];

export const MAIL_EXPECTED_MARKERS =
  MAIL_SCHEMA_MARKERS.length + SCHEMA_INDEX_MARKERS.length + SCHEMA_CHECK_MARKERS.length +
  MAIL_CHECK_DEFINITION_MARKERS.length + MAIL_FUNCTION_MARKERS.length + SCHEMA_FK_MARKERS.length +
  MAIL_COLUMN_TYPE_MARKERS.length;

/**
 * The newest entry of the MAIL journal, which {@link MAIL_SCHEMA_MARKERS} is reconciled to; a
 * test asserts the tag is the newest entry in its own journal. The rules (each marker's entry
 * argues its migration): probe the column a query reads, once per table facet; index-only and
 * CHECK-only migrations are probed through their own lists; a replaced definition through the
 * definition markers; a DATA-ONLY migration is unprobeable, gets no marker, and must not move the
 * tag — advancing `through` while probing nothing the migration added is a worse lie than a stale
 * tag, and shipped once (recorded in `SCHEMA_INDEX_MARKERS`' docblock). Add a marker: move this
 * sentence with the tag; a data-only migration leaves both; a type change is a type marker.
 */
// 0067/0068 (the device-sync alert's withdrawn SECURITY DEFINER carrier and its retirement)
// add no column and get no marker: a function's absence is the ALERT RULE's own isolated,
// tolerated state, not a schema fault a serving API should 503 over.
// mail 0146_rule_person_decided_followup (the stamps an older settings copy and a whole-domain spam
// decision left owed) is two UPDATEs and adds no object: no marker.
// mail 0165_account_storage_recount (one recount of the accounts with an erased mailbox) adds no
// object: no marker.
// mail 0220_caldav_host_retry resets poll times without changing the schema.
export const MAIL_SCHEMA_MARKER_JOURNAL_TAG = "0260_draft_send_clock";

/** The whole mail tier, in one frozen record: what a mail-tier Postgres host is probed against. */
export interface MailTier {
  readonly columns: ReadonlyArray<SchemaMarker>;
  readonly indexes: ReadonlyArray<IndexMarker>;
  readonly checks: ReadonlyArray<string>;
  readonly checkDefinitions: ReadonlyArray<CheckDefinitionMarker>;
  readonly functions: ReadonlyArray<FunctionDefinitionMarker>;
  readonly foreignKeys: ReadonlyArray<ForeignKeyMarker>;
  readonly columnTypes: ReadonlyArray<ColumnTypeMarker>;
  /** {@link MAIL_EXPECTED_MARKERS}. */
  readonly expected: number;
  /** {@link MAIL_SCHEMA_MARKER_JOURNAL_TAG}. */
  readonly through: string;
}

const MAIL_TIER: MailTier = Object.freeze({
  columns: MAIL_SCHEMA_MARKERS,
  indexes: SCHEMA_INDEX_MARKERS,
  checks: SCHEMA_CHECK_MARKERS,
  checkDefinitions: MAIL_CHECK_DEFINITION_MARKERS,
  functions: MAIL_FUNCTION_MARKERS,
  foreignKeys: SCHEMA_FK_MARKERS,
  columnTypes: MAIL_COLUMN_TYPE_MARKERS,
  expected: MAIL_EXPECTED_MARKERS,
  through: MAIL_SCHEMA_MARKER_JOURNAL_TAG,
});

/** The one door `health.ts` reads the mail tier through. The phone's twin throws here. */
export function mailTierMarkers(): MailTier {
  return MAIL_TIER;
}

/** Read the deployed schema and its search extension in one statement. */
export async function probePostgres(
  db: ApiDeps["db"],
  census: Pick<SchemaCensus,
    "markers" | "checkDefinitions" | "indexMarkers" | "functionDefinitions" | "foreignKeys"> | undefined,
  started: number,
): Promise<HealthProbe> {
  const tier = mailTierMarkers();
  const columnMarkers = census?.markers ?? tier.columns;
  const checkDefinitionMarkers = census?.checkDefinitions ?? tier.checkDefinitions;
  const functionDefinitionMarkers = census?.functionDefinitions ?? tier.functions;
  const indexMarkers = [...tier.indexes, ...(census?.indexMarkers ?? [])];
  const fkMarkers = [...tier.foreignKeys, ...(census?.foreignKeys ?? [])];
  const expected =
    columnMarkers.length + indexMarkers.length + tier.checks.length +
    checkDefinitionMarkers.length + functionDefinitionMarkers.length + fkMarkers.length +
    tier.columnTypes.length;
  try {
    // scoped-by: reads Postgres catalogs only — schema facts, no account rows
    const result = await db.execute(
      pgOnly(sql`select 1 as one,
                 to_regprocedure('word_similarity(text,text)') is not null as pg_trgm,
                 (select count(*) from information_schema.columns
                   where table_schema = 'public'
                     and (table_name, column_name) in (values ${sql.join(
                       columnMarkers.map(([t, c]) => sql`(${t}, ${c})`),
                       sql`, `,
                     )})) as schema_markers,
                 -- The TYPE half: the same view, asked for udt_name too, because a pair cannot
                 -- tell int4 from int8 (mail 0131). Mail tables only, so always asked.
                 (select count(*) from information_schema.columns
                   where table_schema = 'public'
                     and (table_name, column_name, udt_name) in (${sql.join(
                       tier.columnTypes.map(([t, c, u]) => sql`(${t}, ${c}, ${u})`),
                       sql`, `,
                     )})) as type_markers,
                 -- The index half: pg_indexes, because information_schema has no view of
                 -- indexes at all. Scoped to public, like the column probe above. The list is
                 -- the shared mail markers plus whatever the host registered (see the
                 -- census's indexMarkers). By DEFINITION: the name alone certified a
                 -- same-named index over other columns.
                 (select count(*) from pg_indexes
                   where schemaname = 'public'
                     and (${sql.join(
                       indexMarkers.map(([name, needle]) =>
                         pgOnly(sql`(indexname = ${name} and position(${needle} in indexdef) > 0)`)),
                       sql` or `,
                     )})) as index_markers,
                 -- The CHECK half: a third catalog again, because neither view above can see a
                 -- constraint. contype = 'c' excludes FK/unique/PK constraints, whose names
                 -- share the same namespace, and the join to pg_namespace scopes it to public
                 -- exactly like the other two.
                 (select count(*) from pg_constraint c
                    join pg_class t on t.oid = c.conrelid
                    join pg_namespace n on n.oid = t.relnamespace
                   where n.nspname = 'public' and c.contype = 'c'
                     and c.conname in (${sql.join(
                       tier.checks.map((n) => sql`${n}`),
                       sql`, `,
                     )})) as check_markers,
                 -- The CHECK-DEFINITION half: the same catalog again, asking a different
                 -- question. A migration that REPLACES a constraint under its existing name is
                 -- invisible to the name probe above — both names are present on a database that
                 -- never ran it — so this reads the rendered definition and looks for the
                 -- vocabulary the migration added. A literal FALSE when the list is empty keeps
                 -- the subselect valid and its count at 0 for a host that passes none.
                 (select count(*) from pg_constraint c
                    join pg_class t on t.oid = c.conrelid
                    join pg_namespace n on n.oid = t.relnamespace
                   where n.nspname = 'public' and c.contype = 'c'
                     and (${checkDefinitionMarkers.length > 0
                       ? sql.join(
                         checkDefinitionMarkers.map(([name, needle]) =>
                           pgOnly(sql`(c.conname = ${name} and position(${needle} in pg_get_constraintdef(c.oid)) > 0)`)),
                         sql` or `,
                       )
                       : sql`false`
                     })) as check_def_markers,
                 -- The FUNCTION-BODY half: the FIFTH probe and a fourth catalog, because one whose
                 -- content is a CREATE OR REPLACE FUNCTION changes nothing the four probes
                 -- above can see — not a column, not an index, not a constraint name, and not
                 -- a constraint DEFINITION (a function is pg_proc). prosrc is the body as
                 -- written. Scoped to public like the rest; a literal FALSE when the list is
                 -- empty keeps the subselect valid at 0 for a host that passes none.
                 (select count(*) from pg_proc p
                    join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public'
                     and (${functionDefinitionMarkers.length > 0
                       ? sql.join(
                         functionDefinitionMarkers.map(([name, needle]) =>
                           pgOnly(sql`(p.proname = ${name} and position(${needle} in p.prosrc) > 0)`)),
                         sql` or `,
                       )
                       : sql`false`
                     })) as function_def_markers,
                 -- The FOREIGN-KEY half: a SIXTH question, and the same catalog as the two CHECK
                 -- probes above, which are scoped contype = 'c' and so cannot see a key at all —
                 -- a migration whose whole DDL is foreign keys was invisible to every other
                 -- class. Read by DEFINITION, never by name: a key recreated under its own name
                 -- over fewer columns is the account scope gone with the name still present.
                 -- A literal FALSE when the list is empty, like the two probes above.
                 (select count(*) from pg_constraint c
                    join pg_class t on t.oid = c.conrelid
                    join pg_namespace n on n.oid = t.relnamespace
                   where n.nspname = 'public' and c.contype = 'f'
                     and (${fkMarkers.length > 0
                       ? sql.join(
                         fkMarkers.map(([name, needle]) =>
                           pgOnly(sql`(c.conname = ${name} and position(${needle} in pg_get_constraintdef(c.oid)) > 0)`)),
                         sql` or `,
                       )
                       : sql`false`
                     })) as fk_markers`),
    );
    const dbLatencyMs = Date.now() - started;
    const row = rowsOf<{
      one: number; pg_trgm: boolean; schema_markers: number | string; index_markers: number | string;
      type_markers: number | string;
      check_markers: number | string; check_def_markers: number | string;
      function_def_markers: number | string; fk_markers: number | string;
    }>(result)[0];
    if (!row || Number(row.one) !== 1) return { kind: "empty", dbLatencyMs };
    // One total across all seven probes — see `SCHEMA_INDEX_MARKERS` (`health-markers.ts`) for why
    // they are not seven.
    const markersFound =
      Number(row.schema_markers) + Number(row.index_markers) + Number(row.check_markers) +
      Number(row.check_def_markers) + Number(row.function_def_markers) + Number(row.fk_markers) +
      Number(row.type_markers);
    return {
      kind: "probed",
      dbLatencyMs,
      pgTrgm: Boolean(row.pg_trgm),
      schemaOk: markersFound === expected,
      markersFound,
    };
  } catch (err) {
    return {
      kind: "unreachable",
      dbLatencyMs: Date.now() - started,
      errorCode: staffChannelWord("api_health.error_code", (err as { code?: unknown } | null)?.code),
    };
  }
}

/**
 * Normalize the driver-specific `execute` shape: postgres-js returns an ARRAY, PGlite
 * returns `{ rows }`. Same helper as `search-service.ts` / `kb-service.ts` — and it is
 * not optional here: reading `result[0]` directly makes `/health` report
 * `database_probe_empty` against PGlite, i.e. the endpoint would answer 503 in the very
 * harness that is supposed to prove it answers 200.
 */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}

/** Additional host readings after the catalog probe succeeds. */
async function postgresHealthDetails(injected: ApiDeps["health"]) {
  // A FRESH CONNECTION (`HealthConfig.freshConnect`), asked only now the probe answered on
  // Postgres: the probe rode a held connection, and a pooler at its cap refuses only new ones.
  let fresh: { ok: boolean; ms: number; code: string | null } | null = null;
  if (injected?.freshConnect) {
    try {
      fresh = await injected.freshConnect();
    } catch {
      // Contracted not to throw; a throw anyway is no reading, never a darkened host.
      fresh = null;
    }
  }
  if (fresh && !fresh.ok) return { fresh, kekRetiredFault: null };

  // A RETIRED KEY VERSION STILL NAMED — asked only here, where the database answered, and only on a
  // host that retired one (`HealthConfig.kekRetirement`). Contracted not to throw; a throw anyway is
  // no reading, never a darkened host.
  let kekRetiredFault: { error: string; detail: string } | null = null;
  if (injected?.kekRetirement) {
    try {
      kekRetiredFault = await injected.kekRetirement();
    } catch {
      // Contracted not to throw (the host's own failed reading is a fault it returns); a throw
      // anyway is no reading, and `/health` must never darken on its own capability.
      kekRetiredFault = null;
    }
  }
  return { fresh, kekRetiredFault };
}

/** Optional staff observability supplied by the hosted deployment. */
export async function hostHealthDetails(injected: ApiDeps["health"]) {
  // NOT a `healthFault` — see `HealthConfig.adminError` for why an unarmed staff
  // console must not darken the product host. It is published because with the surface
  // unarmed there is no `/admin/*` endpoint left that could report its own absence.
  const adminError = injected?.adminError ?? null;
  // A SECOND, SEPARATE key, and the separation is the finding. `adminFault` says
  // "the staff console is unarmed"; this says "the pager is configured and has no database,
  // so nothing is watching the worker". The old code could only say the first, and said it
  // about hosts whose real problem was the second. Also 200: an observability fault must
  // never darken the product — see `HealthConfig.alertsError`.
  const alertsError = injected?.alertsError ?? null;
  // RUN THE CONTENT-BLIND ATTESTATION, non-fatally. `adminFault` names the static
  // console refusals; this names the one they cannot see — a plausible over-privileged
  // `DATABASE_URL_ADMIN` — which otherwise surfaced only as a per-request 503. Awaited (the
  // memoised factory pays the round trips once per cold instance), never allowed to throw:
  // a dark console must not take the product host out of rotation. Absent on hosts with no
  // blind connection, so this is a no-op for desktop and unarmed deployments.
  let staffDbFault: string | null = null;
  if (injected?.staffDbAttestation) {
    try {
      staffDbFault = await injected.staffDbAttestation();
    } catch {
      // The capability itself is contracted not to throw; this is belt-and-braces so a
      // future edit to it can never darken `/health`.
      staffDbFault = null;
    }
  }
  // A managed instance must establish its database role and account isolation.
  let lock: LockHealthLine | null = null;
  if (injected?.lock) {
    try {
      lock = await injected.lock();
    } catch {
      // Omit diagnostic details when the catalog cannot be read.
      lock = null;
    }
  }
  const staffFaults = {
    ...(adminError ? { adminFault: adminError } : {}),
    ...(alertsError ? { alertsFault: alertsError } : {}),
    ...(staffDbFault ? { staffDbFault } : {}),
    ...(lock ? { lock } : {}),
    ...(injected?.lock && lock?.verdict !== "locked" ? { lockFault: true } : {}),
  };
  // THE ENTITLEMENTS COMPOSITION MARKER, on dbProvider's exact pattern: a fixed string,
  // injected by the host, never a fault. It is the tripwire for a configuration change whose
  // failure mode is camouflaged — a host that lost its entitlements URL reads as a
  // legitimately unmetered one. Emitted on every branch, like dbProvider and for its reason.
  const entitlements = injected?.entitlements ?? null;
  // The price's source, on the same every-branch terms: a deploy gate reads it, and a host
  // whose database is down is still a host that may or may not be able to quote.
  let aiPricing: "plane" | "unpriced" | "unmetered" | null = null;
  if (injected?.aiPricing) {
    try {
      aiPricing = await injected.aiPricing();
    } catch {
      // Contracted not to throw; a reading that faults is published as no reading, never a 503.
      aiPricing = null;
    }
  }

  // The pager's arms — the worker's boot announcement, in the idiom a serverless host has. A
  // memory read (`HealthConfig.alertSinks` says why it is a capability), so it costs no round
  // trip and is published on every branch below, beside `dbProvider` and `entitlements`: a
  // host that cannot reach its database is exactly when "can this deployment still page
  // anybody?" is worth most. Two keys from one call: `alertSinks` is the same key, shape and
  // closed codes the worker publishes, so the two are a literal JSON diff; `alertPasses` is
  // what stops the counters lying on a cold instance.
  let pager: Record<string, unknown> = {};
  if (injected?.alertSinks) {
    try {
      const summary = injected.alertSinks();
      pager = { alertSinks: summary.arms, alertPasses: summary.passes, pager: summary.pager };
    } catch {
      // Contracted not to throw — it reads memory. Belt-and-braces for the same reason
      // `staffDbAttestation`'s catch exists: an observability surface may never darken the
      // host it reports on, and `raw` means there is no error envelope above this handler.
      pager = {};
    }
  }
  return { entitlements, aiPricing, pager, staffFaults };
}

/** Render the catalog readings and any Postgres connection faults. */
export async function postgresHealthResponse(input: {
  probe: Extract<HealthProbe, { kind: "probed" }>;
  fullCensus: SchemaCensus | null;
  injected: ApiDeps["health"];
  healthFault: typeof healthFault;
  identity: Record<string, unknown>;
  database: Record<string, unknown>;
  host: Record<string, unknown>;
  cookieAuth: boolean;
  kekError: string | null;
  buildError: string | null;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { probe, fullCensus, injected, identity, database, host, cookieAuth, kekError, buildError } = input;
  const { fresh, kekRetiredFault } = await postgresHealthDetails(injected);
  if (fresh && !fresh.ok) {
    return {
      status: 503,
      body: {
        ok: false,
        ...identity,
        error: "database_refusing_new_connections",
        errorCode: staffChannelWord("api_health.error_code", fresh.code),
        ...database,
        ...host,
      },
    };
  }

  const through = fullCensus?.through ?? mailTierMarkers().through;
  const expected = fullCensus?.expected ?? mailTierMarkers().expected;
  const fault = input.healthFault({
    schemaOk: probe.schemaOk, markersFound: probe.markersFound, kekError, kekRetiredFault, buildError, expected, through,
  }) ?? (host.lockFault ? { error: "database_isolation_unavailable" } : null);
  return {
    status: fault ? 503 : 200,
    body: {
      ok: fault === null,
      ...identity,
      ...(fresh ? { dbFreshConnectMs: fresh.ms } : {}),
      pgTrgm: probe.pgTrgm,
      schemaOk: probe.schemaOk,
      schemaMarkers: { found: probe.markersFound, expected, through },
      cookieAuth,
      ...database,
      ...host,
      ...(fault ?? {}),
    },
  };
}
