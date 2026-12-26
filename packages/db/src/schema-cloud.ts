/**
 * The CLOUD-ONLY schema — the tables the hosted service adds, and the half that never ships: the
 * identity ceremony, the money (Stripe customers, subscriptions, the credit ledger), the ops
 * tables and the staff identity. A local install has none of it. Nothing in the desktop engine's
 * import closure may reach this file — the desktop artifact's sources are published, and
 * `password_hash`, `token_hash` and `credit_ledger` are one-way. `test/schema-split.test.ts`
 * checks the closure; `test/desktop-mirror-excludes-the-engine.test.ts` checks what the publisher
 * carries. The reverse direction is fine: a Cloud table may reference a mail table. Per-table
 * placement arguments: `test/journal-split.test.ts`.
 */

import { pgTable, uuid, text, timestamp, date, bigint, bigserial, boolean, jsonb, integer, numeric, real, unique, uniqueIndex, index, primaryKey, check, foreignKey } from "drizzle-orm/pg-core";
import { sql, desc } from "drizzle-orm";
import { accounts, calConnections, sessions, users } from "./schema-mail.js";

export const credentials = pgTable("credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  passwordHash: text("password_hash").notNull(),  // scrypt
  algo: text("algo").notNull().default("scrypt"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** The user's account (cloud 0100), under a key onto `users (id, account_id)`. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id").notNull(),
}, (t) => ({ uqUser: unique("credentials_account_user_unique").on(t.accountId, t.userId) }));

export const webauthnCredentials = pgTable("webauthn_credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  credentialId: text("credential_id").notNull(),  // base64url
  publicKey: text("public_key").notNull(),        // base64url COSE key
  counter: bigint("counter", { mode: "bigint" }).notNull().default(sql`0`),   // signature counter (clone detection)
  transports: jsonb("transports").notNull().default(sql`'[]'::jsonb`),
  label: text("label").notNull().default(""),
  deviceType: text("device_type"),
  backedUp: boolean("backed_up").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  /** The user's account (cloud 0100), under a key onto `users (id, account_id)`. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id").notNull(),
}, (t) => ({
  uqCred: unique().on(t.credentialId),
  ixUser: index("webauthn_credentials_account_user_idx").on(t.accountId, t.userId),
}));

// Short-lived, SINGLE-USE reg/assert challenges, bound to a user (registration)
// or a loginToken (assertion) AND to the origin/RP-ID they were issued for.
export const webauthnChallenges = pgTable("webauthn_challenges", {
  id: uuid("id").defaultRandom().primaryKey(),
  /* Cloud 0038 — the key this column never had, so the parent is no longer merely assumed to be
     there. Still NULLABLE: an assertion ceremony names a login token and no user at all. */
  userId: uuid("user_id").references(() => users.id),
  loginTokenId: uuid("login_token_id"),            // set for assertion ceremonies
  challenge: text("challenge").notNull(),          // base64url
  type: text("type").notNull(),                    // 'registration' | 'authentication'
  rpId: text("rp_id").notNull(),
  origin: text("origin").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),   // single-use marker
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /** The user's account (cloud 0100): known exactly when the user is, which a CHECK holds. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id"),
}, (t) => ({
  // cloud 0034 — the key the retention prune walks (`expires_at < cutoff ORDER BY expires_at`).
  ixExpires: index("webauthn_challenges_expires_idx").on(t.expiresAt),
  // cloud 0035 — the two `consumeChallenge` reads. Exactly one selector is non-null on any row,
  // so one leading column cannot serve both arms; PARTIAL on the `consumed_at IS NULL` every
  // predicate carries, and `created_at` is in the key so the `LIMIT 1` stops at the first tuple
  // rather than sorting however many ceremonies one caller chose to open.
  ixOpenLogin: index("webauthn_challenges_open_login_idx").on(t.loginTokenId, t.type, t.createdAt)
    .where(sql`"consumed_at" is null`),
  ixOpenUser: index("webauthn_challenges_open_user_idx").on(t.accountId, t.userId, t.type, t.createdAt)
    .where(sql`"consumed_at" is null and "user_id" is not null`),
  ckAccount: check("webauthn_challenges_account_iff_user", sql`(${t.userId} is null) = (${t.accountId} is null)`),
}));

export const totpSecrets = pgTable("totp_secrets", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  secretEnc: text("secret_enc").notNull(),         // envelope-encrypted via the KeyProvider
  keyVersion: integer("key_version").notNull(),    // KeyProvider KEK version
  activated: boolean("activated").notNull().default(false),
  lastConsumedStep: bigint("last_consumed_step", { mode: "bigint" }),   // TOTP single-use per timestep
  /** Cloud 0046 — a REPLACEMENT in progress on an activated row. The three are sealed together by a CHECK. */
  pendingSecretEnc: text("pending_secret_enc"),
  /** KEK version for `pending_secret_enc`. Null iff the pending secret is null. */
  pendingKeyVersion: integer("pending_key_version"),
  /** When the replacement began — an activation after `totpPendingTtlMs` is refused. */
  pendingStartedAt: timestamp("pending_started_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** The user's account (cloud 0100), under a key onto `users (id, account_id)`. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id").notNull(),
}, (t) => ({ uqUser: unique("totp_secrets_account_user_unique").on(t.accountId, t.userId) }));

export const recoveryCodes = pgTable("recovery_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  codeHash: text("code_hash").notNull(),           // hash-at-rest, single-use
  usedAt: timestamp("used_at", { withTimezone: true }),   // null = unused
  batchId: uuid("batch_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /** The user's account (cloud 0100), under a key onto `users (id, account_id)`. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id").notNull(),
}, (t) => ({ ixUser: index("recovery_codes_account_user_idx").on(t.accountId, t.userId) }));



// `refresh_tokens` MOVED to `schema-mail.ts` (mail 0060, Phase 3): QR device pairing gives
// the desktop-as-host tier bearer pairs whose refresh families rotate against the local store,
// so the table now lives beside `sessions`/`devices`/`pairing_tokens`. The cloud journal's
// historical CREATE stays byte-frozen in `drizzle-cloud/0000`; `journal-split.test.ts` pins the
// arbitration.

export const loginTokens = pgTable("login_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  // NULL only on a `desktop_approval` row nobody has confirmed yet (cloud 0042); the CHECK below
  // keeps every other purpose bound. Readers of the other purposes filter on purpose first.
  userId: uuid("user_id").references(() => users.id),
  tokenHash: text("token_hash").notNull(),         // the 5-min first-factor token
  methods: jsonb("methods").notNull().default(sql`'[]'::jsonb`),
  // 'login' | 'oauth' | 'email_verify'. The verification flow stores the mailed
  // email-verification token here too — hashed, purpose-scoped, single-use. `peekLoginToken`
  // filters on purpose='login' precisely so a value that was EMAILED can never be presented as
  // a first factor; see mail-service.ts and the test that pins the purpose split.
  purpose: text("purpose").notNull().default("login"),
  // The PKCE commitment a desktop handoff code was minted against, or NULL for a code that was
  // minted without one (cloud 0010). `sha256(verifier)`, base64url — the PUBLIC half, so it is
  // stored as sent rather than hashed again or sealed. NULL means "claimable by whoever holds
  // the code", which is the retype flow; a value means the claim must present the verifier.
  // Decided at mint and never updated, so a bound code cannot become unbound.
  challengeHash: text("challenge_hash"),
  oauthMeta: jsonb("oauth_meta"),                  // client_id/redirect_uri/challenge/state for the OAuth flow
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),   // single-use
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // The desktop approval (cloud 0042): what the confirming page names the computer by, a CLASS of
  // the address it asked from (never the address), the confirm, the denial or wrong-verifier kill,
  // and the wrong-verifier count. Every other purpose leaves them at their defaults.
  label: text("label").notNull().default(""),
  platform: text("platform").notNull().default(""),
  ipClass: text("ip_class").notNull().default(""),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  /** The user's account (cloud 0100): known exactly when the user is, which a CHECK holds. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id"),
}, (t) => ({
  // Unique since cloud 0103: a secret's look-up key answers for one row.
  uqToken: uniqueIndex("login_tokens_token_hash_uq").on(t.tokenHash),
  ixAccount: index("login_tokens_account_idx").on(t.accountId).where(sql`"account_id" is not null`),
  ckAccount: check("login_tokens_account_iff_user", sql`(${t.userId} is null) = (${t.accountId} is null)`),
  ckUnbound: check("login_tokens_unbound_is_approval",
    sql`${t.userId} is not null or ${t.purpose} = 'desktop_approval'`),
}));

export const oauthAuthCodes = pgTable("oauth_auth_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  clientId: text("client_id").notNull(),           // the code is bound to this client_id
  codeHash: text("code_hash").notNull(),
  codeChallenge: text("code_challenge").notNull(), // PKCE S256
  codeChallengeMethod: text("code_challenge_method").notNull().default("S256"),
  redirectUri: text("redirect_uri").notNull(),     // …and to this redirect_uri
  scope: text("scope").notNull().default("full"),
  // The authorizing session's REAL `last_twofa_at`, carried to the session this code establishes
  // (cloud migration 0017; a security-review fix). The exchange asserts no factor of its own, so without this the
  // minted native session was stamped `now` — an authorization laundered into a fresh factor
  // timestamp. NULL means "no factor time to inherit" and the established session gets a NULL
  // `last_twofa_at`, which fails step-up closed. See `authorize` / `establish`.
  twofaAt: timestamp("twofa_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),   // short TTL
  consumedAt: timestamp("consumed_at", { withTimezone: true }),   // single-use
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /** The user's account (cloud 0100), under a key onto `users (id, account_id)`. LAST: `ADD COLUMN` appends. */
  accountId: uuid("account_id").notNull(),
}, (t) => ({
  // Unique since cloud 0103, for `login_tokens.token_hash`'s reason.
  uqCode: uniqueIndex("oauth_auth_codes_code_hash_uq").on(t.codeHash),
  ixAccount: index("oauth_auth_codes_account_idx").on(t.accountId),
}));

export const authEvents = pgTable("auth_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id"),                   // null for pre-account events
  userId: uuid("user_id"),                         // null for unknown-email attempts
  event: text("event").notNull(),                  // AuthAuditEvent["event"] — login|login_failed|2fa_verified|2fa_failed|logout|device_revoked|recovery_used|lockout|enrollment_started|email_verified|desktop_link_issued|refresh_reuse_revoked|refresh_reuse_acknowledged|refresh_recovered|refresh_replayed|refresh_expired|refresh_attempt_revoked|password_changed|password_change_refused
  method: text("method"),                          // webauthn|totp|recovery_code|password
  ip: text("ip"),
  device: text("device"),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ixUserAt: index("auth_events_user_at_idx").on(t.userId, t.at),
  // cloud 0024 — PARTIAL on the reuse-sweep event, so it holds the rare revocation rows and
  // never the login ledger. The `session_reuse_revoked` alert rule (`event + at`, every alert
  // pass) and the admin account view's security row (`account_id + event`) both scan by it;
  // `(user_id, at)` above serves neither predicate.
  ixReuseAccountAt: index("auth_events_reuse_account_at_idx").on(t.accountId, t.at)
    .where(sql`"event" = 'refresh_reuse_revoked'`),
}));

export const authThrottle = pgTable("auth_throttle", {
  id: uuid("id").defaultRandom().primaryKey(),
  // `<prefix><hash>…` or `<prefix><user id>`: an address or client appears only as a keyed hex hash
  // (`services/src/auth/throttle-keys.ts`); rows past retention go in `pruneAuthThrottle`.
  key: text("key").notNull(),
  failures: integer("failures").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).defaultNow().notNull(),
  noticeAccountId: uuid("notice_account_id"),
  noticeUserId: uuid("notice_user_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ uqKey: unique().on(t.key) }));

/**
 * THE COUNTERS THAT NAME A ROW (cloud 0101): `auth_throttle`'s four columns under `(account_id,
 * key)`. A key that names a user, a mailbox or an account lives here, under that row's account, so
 * the counter is isolated and erased like every other row of the account; a keyed hash, a fixed
 * word or a number stays in `auth_throttle` and names nobody. Which table a key belongs to is the
 * family's (`counter-keys.ts`), asked through `counterHome` (`account-counters.ts`).
 */
export const accountCounters = pgTable("account_counters", {
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  key: text("key").notNull(),
  failures: integer("failures").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.key], name: "account_counters_pk" }) }));

// `push_subscriptions` — shaped for Web Push and APNs from day one. `transport` selects which
// identity column is live (endpoint for webpush AND unifiedpush, device_token for apns); the
// coalesced UNIQUE is hand-written in the migration SQL (an expression index the DSL cannot
// express). Payloads are wake-signals only. `unifiedpush` reuses the ENDPOINT column: the
// device's own distributor mints a URL and the organizer POSTs a content-free constant to it.
// `p256dh`/`auth` are OPTIONAL there and stored when a connector offers them — UnifiedPush 3.x
// endpoints are Web Push endpoints — so an encrypting sender needs no migration and no
// re-registration. `device_id` is stamped from the REGISTERING SESSION, never trusted from the
// request body: revoking a device takes its wake registration down with it.


export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  // The key onto `accounts` is cloud 0103's; the column stood without one since 0001.
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  transport: text("transport").notNull(),               // 'webpush' | 'apns' | 'unifiedpush'
  endpoint: text("endpoint"),                            // webpush, unifiedpush
  p256dh: text("p256dh"),                                // webpush
  auth: text("auth"),                                    // webpush
  deviceToken: text("device_token"),                    // apns
  bundleId: text("bundle_id"),                          // apns
  environment: text("environment"),                     // apns: 'sandbox' | 'production'
  deviceId: uuid("device_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // Cloud 0056: the registering session's family, stamped from that session and never from the body.
  sessionFamilyId: uuid("session_family_id"),
});

// Billing + the credit ledger (migration 0018): five additive tables whose purpose is to make
// "revenue precedes token spend" true BY CONSTRUCTION. The constraints that carry the guarantee —
// the sign-reason CHECK, `CHECK (balance >= 0)`, the partial one-live-subscription unique index
// and the append-only trigger — are hand-written in `drizzle/0018_billing.sql` (the DSL cannot
// express them); the doc comments here name each so a reader is never left guessing why an insert
// was refused. `credit_balances` is DELIBERATELY separate from `credit_ledger`: deriving the
// balance from `SUM(delta)` hands two concurrent debits the same starting read and both "succeed"
// — overspend. One row per account means every balance change contends on ONE row lock, so debits
// serialize inside Postgres, and `CHECK (balance >= 0)` is the floor no app-side refactor can buy
// off.

/**
 * The leader's pulse, as a durable row (migration 0019). "No leader lock held for > 2 minutes" is
 * not answerable from the lock: an advisory lock is session-scoped, so a dead worker's lock does
 * not exist, and `pg_locks` can only say "not held right now" — this row says how long, from a
 * single read. Written ONLY by the process holding shard N's lock, which is why the primary key
 * is the shard and not the instance: at most one writer per key by construction, a takeover
 * overwrites, no dead-instance rows accumulate. `last_cycle_at` advances only on a cycle in which
 * work actually succeeded, so a leader alive but syncing nothing is a fresh `beat_at` with a
 * stale `last_cycle_at` — a different fault from a dead worker.
 */
export const workerHeartbeats = pgTable("worker_heartbeats", {
  shardIndex: integer("shard_index").primaryKey(),
  instanceId: text("instance_id").notNull(),
  leader: boolean("leader").notNull().default(true),
  shards: integer("shards").notNull().default(1),
  mailboxes: integer("mailboxes").notNull().default(0),
  expected: integer("expected").notNull().default(0),
  accounts: integer("accounts").notNull().default(0),
  quarantined: integer("quarantined").notNull().default(0),
  awaitingSignIn: integer("awaiting_sign_in").notNull().default(0),
  degraded: boolean("degraded").notNull().default(false),
  /**
   * When this worker's classifier circuit FIRST opened in its current unbroken run of trips
   * (cloud 0030), or NULL while closed. The breaker is in-process state and nothing about it
   * reached this database before, so "the provider has been unavailable for ten minutes" — every
   * customer's mail filing rules-only — was unreportable. It rides the heartbeat because it is
   * what the heartbeat already is: a fact about one worker process, keyed by its shard,
   * overwritten every beat. FIRST open, not last: the cooldown doubles per trip and the breaker
   * half-opens between, so the newest open is always minutes old however long the provider has
   * been down. Cleared to NULL by the first success.
   */
  aiCircuitOpenSince: timestamp("ai_circuit_open_since", { withTimezone: true }),
  /**
   * When this worker FIRST reported itself degraded in the current unbroken run, NULL while
   * healthy. The duration `worker_degraded` measures — a boolean can only answer "right now",
   * and the rule's question is how long. On the ROW rather than in the process so a leader
   * change does not reset the clock on a fault that outlived the worker that first saw it.
   */
  degradedSince: timestamp("degraded_since", { withTimezone: true }),
  stoppingAt: timestamp("stopping_at", { withTimezone: true }),
  lastCycleAt: timestamp("last_cycle_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  beatAt: timestamp("beat_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ ixBeat: index("worker_heartbeats_beat_idx").on(t.beatAt) }));

/**
 * One row per FIRING alert rule (migration 0019), so a fault pages a human once rather than once
 * per poll. `alertKey` is the rule's stable identity, never per-occurrence: an alert is a
 * condition, and "3 events failed" is `detail`, not three rows. `notified_at` + `notify_count`
 * make the repeat interval enforceable; the row is MARKED `resolved_at` when the condition
 * clears, so `selectOpenAlerts` reads a live list of what is currently wrong; resolved rows are
 * kept because the observation write's INSERT branch has nothing to fence against without them.
 * Nothing here can carry mail content — every field is a count, an age, or a rule name produced
 * by `alerts.ts` itself.
 */
export const alertState = pgTable("alert_state", {
  alertKey: text("alert_key").primaryKey(),
  /**
   * When this alert was resolved, or NULL while it is open (cloud 0030).
   *
   * Resolution MARKS rather than deletes, because an INSERT cannot be fenced against a row that
   * is not there: an older pass paused before its observation write arrives at an empty table,
   * takes the insert branch, and recreates — and pages — an incident a newer pass had just
   * resolved. Every reader meaning "open" goes through one accessor applying
   * `resolved_at IS NULL`, and a source census keeps it that way.
   */
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  kind: text("kind").notNull(),
  severity: text("severity").notNull().default("critical"),
  openedAt: timestamp("opened_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * The LAST CONFIRMATION: when an evaluation last saw this condition firing. Written by the
   * observation upsert alone (`alert-state-writers.test.ts` holds that), read by every close
   * decision and published by the console as `lastConfirmedAt`.
   */
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
  notifyCount: integer("notify_count").notNull().default(0),
  detail: text("detail"),
  /**
   * The condition signature of the last CONFIRMED notification — what "unchanged" means for the
   * renotify policy (cloud 0025). An unchanged standing condition re-pages on a long interval; a
   * differing signature re-pages once the change-arm floor passes. Written ONLY by the guarded
   * confirm, beside `notified_at` — a claim writes nothing but its lease, so a failed delivery
   * and a crashed pass leave the confirmed condition standing and the retry re-fires by
   * construction. Concurrent duplicate claims are `claimed_until`'s job. NULL = never notified
   * with a signature, which reads as "unchanged" — a deploy must not page every standing alert
   * because the column arrived.
   */
  notifiedSignature: text("notified_signature"),
  /**
   * The notify claim's LEASE (cloud 0026): claim-time + claimTtlMs while a pass holds the
   * claim, cleared by its settle (confirm or release), expired by the clock if the pass dies.
   * Every due arm refuses a row whose lease is in the future. Its existence is what lets
   * `notified_at` mean exactly "the last confirmed notification" — the lease used to be
   * encoded there, and the changed-condition arm misread a live lease as an old confirm.
   */
  claimedUntil: timestamp("claimed_until", { withTimezone: true }),
  /**
   * Incident or SIGNAL (cloud 0030) — the class that decides DELIVERY, not merely presentation.
   * An incident is a real application problem and goes to the sinks; a signal is informational —
   * recorded, rendered, never wakes anybody. Severity could not express this: `storage_at_cap`
   * and `sync_lag` are both warnings and only one is a customer being wronged. DEFAULTED to
   * `'incident'`, the safe direction: a row written by an older driver, or a rule whose author
   * forgot the field, pages. The other default turns a new incident into a row that fires,
   * renders, and reaches no human — the exact silence the alert subsystem exists to refuse.
   */
  cls: text("cls").notNull().default("incident"),
  /**
   * How many ACCOUNTS this condition affects, or NULL when the rule does not measure a
   * population. A COUNT and never a list: the console sizes the incident from it, and the
   * accounts themselves are reached through {@link fixHref}'s surface under that surface's own
   * projection rules. NULL is deliberately distinguishable from 0 — "this rule is one
   * deployment-wide fact" is a different statement from "this rule counted, and found none".
   */
  affectedAccounts: integer("affected_accounts"),
  /**
   * The INTERNAL CONSOLE PATH an operator should open to act on this — `/worker`, `/billing`,
   * `/accounts/<uuid>`. Written by the rule that fires, rendered as a link, never fetched
   * server-side. It carries no query string derived from mail and no external origin.
   */
  fixHref: text("fix_href"),
  /**
   * What the rule SAID, persisted so a reader never has to invent it.
   *
   * Nullable on purpose: a row from a driver that predates these columns has no title, and a
   * reader must say so rather than fabricate one out of the detail's first sentence — which is
   * what every surface reading this table used to do, alongside a hardcoded count of 1.
   */
  title: text("title"),
  count: integer("count"),
  /**
   * The account a per-subject alert is about (cloud 0102): the one its key names, or a named
   * device's or session's. A pointer for an erasure and a prune to find the row by; no key, and
   * not called `account_id`, because the table is the operations' own and belongs to no account.
   * NULL for an alert about the service, and for a row whose subject is gone.
   */
  subjectAccountId: uuid("subject_account_id"),
}, (t) => ({
  ixLastSeen: index("alert_state_last_seen_idx").on(t.lastSeenAt),
  ixSubject: index("alert_state_subject_idx").on(t.subjectAccountId).where(sql`${t.subjectAccountId} is not null`),
}));

/**
 * One row per ALERT DRIVER (cloud 0030) — the pulse of the thing that takes everyone else's
 * pulse. Two drivers: the worker's timer and the API host's cron. Until this table neither left a
 * record of having run, so both could stop and the only evidence would be an ABSENCE of pages —
 * indistinguishable from a healthy deployment. `driver` IS the primary key: at most one row per
 * arm, no history for a table nobody queries historically. The rule built on it
 * (`alert_driver_dark`) is evaluated by the OTHER driver: a dead driver cannot report its own
 * death. Content: counts and one timestamp — `failed_sinks` is a COUNT, never sink names; a
 * vendor endpoint's identity belongs in the log line.
 */
export const alertPassRuns = pgTable("alert_pass_runs", {
  /** `'worker'` or `'api'`. CHECK-constrained — see the migration for why the set is closed. */
  driver: text("driver").primaryKey(),
  ranAt: timestamp("ran_at", { withTimezone: true }).defaultNow().notNull(),
  /** Conditions firing on this pass, both classes. */
  firing: integer("firing").notNull().default(0),
  /** Sinks that ACCEPTED on this pass. 0 on a pass with nothing to deliver. */
  delivered: integer("delivered").notNull().default(0),
  /** Sinks that REFUSED on this pass. */
  failedSinks: integer("failed_sinks").notNull().default(0),
  /**
   * Consecutive passes that asked every sink the arm can deliver through and were refused by each,
   * counted in the database by `recordAlertPass` (any acceptance clears it; a pass with no usable
   * sink records 0). Not the in-memory `AlertPassResult.sinkFailureStreak`.
   */
  sinkFailureStreak: integer("sink_failure_streak").notNull().default(0),
  /**
   * How many sinks that arm could deliver through on its last pass (an arm whose build threw is not
   * counted). ZERO means it cannot page anybody,
   * which `sink_failure_streak` cannot express: an arm that never attempts a delivery never
   * fails one, so its streak stays at zero and reads exactly like a healthy arm.
   */
  sinksConfigured: integer("sinks_configured").notNull().default(0),
});

/**
 * Per-driver gap history (cloud 0048): one row per alert driver per UTC day, written in the same
 * statement that stamps `alertPassRuns`. `max_gap_s` is the longest silence a pass of that day
 * ended, `max_gap_at` the pass that ended it. No `account_id`: a fact about a process.
 */
export const alertDriverGaps = pgTable("alert_driver_gaps", {
  driver: text("driver").notNull(),
  day: date("day").notNull(),
  passes: integer("passes").notNull().default(0),
  maxGapS: integer("max_gap_s").notNull().default(0),
  maxGapAt: timestamp("max_gap_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ columns: [t.driver, t.day], name: "alert_driver_gaps_pk" }),
  ckDriver: check("alert_driver_gaps_driver_check", sql`${t.driver} in ('worker', 'api')`),
}));

/**
 * Alert drills (cloud 0051): one row per (run, kind, driver, sink), written by `alert-drill.ts`
 * alone. `sink = '*'` is a worker request still queued (`fired_at` NULL) or a driver with no usable
 * sink; any other row is one message's evidence, its ack token held as a sha256 only. No
 * `account_id`: a fact about the pager. The migration's CHECKs are the full set.
 */
export const alertDrills = pgTable("alert_drills", {
  runId: uuid("run_id").notNull(),
  kind: text("kind").notNull(),
  driver: text("driver").notNull(),
  sink: text("sink").notNull(),
  /** Where the message's ack link points, written by the API that started the run. */
  ackBase: text("ack_base"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
  firedAt: timestamp("fired_at", { withTimezone: true }),
  /** A closed code (`DRILL_OUTCOMES`), never a sink's error text. */
  outcome: text("outcome"),
  ackTokenHash: text("ack_token_hash"),
  ackedAt: timestamp("acked_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ columns: [t.runId, t.kind, t.driver, t.sink], name: "alert_drills_pk" }),
  ckDriver: check("alert_drills_driver_check", sql`${t.driver} in ('worker', 'api')`),
  ackIdx: index("alert_drills_ack_idx").on(t.ackTokenHash).where(sql`"ack_token_hash" is not null`),
}));

/**
 * What the hosting platform served (cloud 0030) — request and error counts per project per
 * window. The API host's 5xx rate is invisible from inside the host: an invocation that returns a
 * 502 and dies writes nothing here; only the platform's own request-log store knows. A
 * five-minute cron polls it; the rule reads three windows. TWO COUNTS, never a stored rate: three
 * five-minute rows must add up to the fifteen minutes the rule is written against, and a stored
 * percentage cannot be re-summed. `window_start` is the window's own start; `fetched_at` is when
 * the poll answered. No `account_id`, and there cannot be one: this is a count of HTTP requests
 * to a deployment.
 */
export const platformSignals = pgTable("platform_signals", {
  /**
   * The platform whose traffic the row counts. Held to a shape since cloud 0103, and no longer to
   * one host's name: which platforms a deployment can poll is the reader's (`SignalProvider`).
   */
  provider: text("provider").notNull(),
  /** The platform's own project name (`ohmail-api`) — an identifier this repository chooses. */
  project: text("project").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  requests: integer("requests").notNull().default(0),
  errors5xx: integer("errors_5xx").notNull().default(0),
  /** Aggregate request classes and registered routes when the source supplies them. */
  traffic: jsonb("traffic"),
  /**
   * TRUE when the poll hit its page budget before reaching the start of the window, so both
   * counts are LOWER BOUNDS over the window's most-recent slice. The walk runs backwards from the
   * window's end, so that slice is contiguous and real — which makes under-reporting the only
   * direction this can be wrong in, and a rule that fires on "≥ 10 errors AND ≥ 2%" can never
   * invent a page from it. The column exists so the board says "sampled" instead of implying a
   * count it does not have.
   */
  truncated: boolean("truncated").notNull().default(false),
  /**
   * WHICH of the seven causes made this bucket a sample, or NULL when it is not one (cloud 0030).
   *
   * `truncated` began meaning "the walk hit its page budget" and grew five more causes, while
   * the console went on naming the first — so an operator was sent to a limit that was not
   * involved. The panel's sentence is keyed on this value, and a cause with no sentence fails a
   * test rather than rendering blank. CHECK-constrained by 0030 to the same closed set the
   * reader names in `SAMPLE_CAUSES`, which a test compares against the migration itself.
   */
  sampleCause: text("sample_cause"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.provider, t.project, t.windowStart], name: "platform_signals_pk" }),
  ixWindow: index("platform_signals_window_idx").on(t.windowStart),
  ckProvider: check("platform_signals_provider_shape", sql`${t.provider} ~ '^[a-z][a-z0-9_-]{0,31}$'`),
}));

/**
 * ONE ROW PER 5xx THE API'S OWN ERROR ENVELOPE ANSWERED (cloud 0033) — the first-party half of
 * `platformSignals`, which counts what the PLATFORM served and cannot say which route failed.
 *
 * Every column is a literal this repository chose or an integer: the route PATTERN, never a URL;
 * the thrown value's CLASS, never its message (a driver's message quotes connection strings and
 * an application's quotes what a person typed). Seven-day retention, pruned by a worker pass.
 */
export const apiFaults = pgTable("api_faults", {
  id: uuid("id").defaultRandom().primaryKey(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  /** The MATCHED ROUTE's pattern (`/messages/:id`) — one of a closed set the route table declares. */
  route: text("route").notNull(),
  method: text("method").notNull(),
  /** CHECK-constrained to 500–599: a 4xx is the API working, and would poison every rule's rate. */
  status: integer("status").notNull(),
  /** The thrown value's class name, or `String` for a thrown primitive. Never the message. */
  errorClass: text("error_class").notNull(),
  /** Our own `withRequestId` uuid, so a row and a log line join. NULL when the id was unbound. */
  requestId: text("request_id"),
  /**
   * WHICH ARM ANSWERED — the closed set `alert_pass_runs.driver` uses, and the table's LAST
   * column, which is why `health-cloud.ts`'s marker and `alerts.ts`'s SCHEMA_BEHIND_MARKER both
   * name it. Adding a column after this one means moving both in the same commit.
   */
  arm: text("arm").notNull(),
}, (t) => ({
  ixAtRoute: index("api_faults_at_route_idx").on(t.at, t.route),
  ckStatus: check("api_faults_status_check", sql`${t.status} >= 500 and ${t.status} <= 599`),
  ckLen: check("api_faults_len_check",
    sql`char_length(${t.route}) <= 200 and char_length(${t.method}) <= 20
      and char_length(${t.errorClass}) <= 200 and char_length(${t.requestId}) <= 100`),
  ckArm: check("api_faults_arm_check", sql`${t.arm} in ('api', 'worker')`),
}));

/**
 * Everyone who asked to be let in, from `POST /waitlist` (the landing form). UPSERTed on `email`,
 * never appended: a person who submits the form three times is one entry, one confirmation mail
 * (the mailer's per-recipient limiter handles the rest), and one `updated_at` that moves when
 * they change their mind about the tier. `invited_at` / `registered_at` make the whole funnel
 * readable from this one table — waiting, invited, registered — which is the only reporting the
 * beta needs and is what the operator mint script lists.
 */
export const waitlist = pgTable("waitlist", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** Normalised by `normalizeRecipient` before it gets here, so UNIQUE is real uniqueness. */
  email: text("email").notNull(),
  /** `desktop|solo|plus|pro|undecided` (CHECK in 0020) — mirrors the landing's `SignupTier`. */
  tier: text("tier").notNull().default("undecided"),
  source: text("source").notNull().default("landing"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  invitedAt: timestamp("invited_at", { withTimezone: true }),
  registeredAt: timestamp("registered_at", { withTimezone: true }),
}, (t) => ({
  uqEmail: unique("waitlist_email_unique").on(t.email),
  ixCreated: index("waitlist_created_idx").on(t.createdAt),
  ixInvited: index("waitlist_invited_idx").on(t.invitedAt),
}));

/**
 * Staff identity for the admin console (cloud 0007). One operator, no RBAC. NOT a row in `users`:
 * `users` is the CUSTOMER identity, and a `role='staff'` column there would make one over-broad
 * `OR` a cross-account escalation; a table the product's auth never queries has no code path that
 * can promote anybody. The console's sign-in cannot reuse `AuthService` for the same reason. The
 * blind role sees NOTHING of it: `ohmail_admin` is granted column by column and this table is not
 * on the allowlist. The TOTP secret is sealed, and an enrolment in progress lives in the
 * `totp_pending_*` pair (cloud 0036), so beginning one never touches the authenticator in use.
 */
export const staffUsers = pgTable("staff_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** Lower-cased before it gets here, so UNIQUE is real uniqueness. */
  email: text("email").notNull(),
  /** scrypt, via `scryptHasher` — the same hasher the product's own credentials use. */
  passwordHash: text("password_hash").notNull(),
  /** Envelope-encrypted TOTP secret — the ACTIVE one. Null until the first enrolment confirms. */
  totpSecretEnc: text("totp_secret_enc"),
  /** KeyProvider KEK version for `totp_secret_enc`. Null iff the secret is null. */
  totpKeyVersion: integer("totp_key_version"),
  /** Cloud 0036 — the enrolment IN PROGRESS. Sealed together with its version by a CHECK. */
  totpPendingSecretEnc: text("totp_pending_secret_enc"),
  /** KEK version for `totp_pending_secret_enc`. Null iff the pending secret is null. */
  totpPendingKeyVersion: integer("totp_pending_key_version"),
  /** When the pending enrolment began — a confirm arriving long after it is refused. */
  totpPendingStartedAt: timestamp("totp_pending_started_at", { withTimezone: true }),
  /** False until a code from the pending secret has verified; set as that secret is promoted. */
  totpActivated: boolean("totp_activated").notNull().default(false),
  enrollmentGeneration: uuid("enrollment_generation").defaultRandom().notNull(),
  /** TOTP single-use per timestep. */
  totpLastConsumedStep: bigint("totp_last_consumed_step", { mode: "bigint" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
}, (t) => ({ uqEmail: unique("staff_users_email_unique").on(t.email) }));

/**
 * The staff session (cloud 0007). Opaque, hashed at rest, revocable. A table and not a signed
 * cookie: this credential authorises WRITES (suspending an account, moving credits) and names the
 * person the audit row blames, and a self-verifying token cannot be withdrawn — a laptop lost at
 * 09:00 stays signed in until expiry, and rotating the signing secret signs out everybody. So the
 * row IS the session, and `revoked_at` is a sign-out that actually signs out. `expires_at` is the
 * authority, not the cookie's `Max-Age` — a client controls its own attributes. `token_hash` via
 * `hashToken`: a dump is a list of useless digests; the plaintext exists only in the operator's
 * cookie jar.
 */
export const staffSessions = pgTable("staff_sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUsers.id),
  /** SHA-256 of the opaque token. The plaintext is never stored. */
  tokenHash: text("token_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  /**
   * Cloud 0036 — when the holder last proved a second factor. Stamped at mint (a staff session
   * is only ever minted behind the TOTP wall) and re-stamped by `POST /admin/staff/step-up`. A
   * staff WRITE asks for it to be recent; `expires_at` is untouched by a step-up, so the
   * twelve-hour cap on a stolen cookie is unchanged.
   */
  lastTwofaAt: timestamp("last_twofa_at", { withTimezone: true }).notNull(),
  /** Set by an explicit sign-out. A revoked session is dead before its expiry. */
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => ({
  uqToken: unique("staff_sessions_token_hash_unique").on(t.tokenHash),
  ixUser: index("staff_sessions_user_idx").on(t.staffUserId),
}));

/**
 * What an operator did to a staff account, append-only (cloud 0036). One writer: the second-factor
 * recovery an operator runs against the API with the deployment secret after a lost authenticator.
 *
 * Not `audit_log`: that table's `account_id` is NOT NULL and this is an act about a PERSON, not
 * about a customer's account. Nothing in the console reads or writes it — the recovery is
 * deliberately an operator command and not a second door into the staff surface.
 */
export const staffAuditLog = pgTable("staff_audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUsers.id),
  /** `staff.totp.reset` today; the closed vocabulary of the operator commands. */
  action: text("action").notNull(),
  /** Who is answerable. No staff session is presented here, so it names the command's operator. */
  actor: text("actor").notNull(),
  /** Why, in the operator's own words — required by the command, like every admin write's note. */
  note: text("note").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ixStaffAt: index("staff_audit_log_staff_at_idx").on(t.staffUserId, t.createdAt),
}));

/**
 * Cloud 0047 — which roles a staff member holds. Read live on every staff request (`revoked_at IS
 * NULL`), never cached; a revocation stamps the row and keeps it, so the grant history stays.
 * `owner` implies every other role. The content-blind role holds no grant on this table.
 */
export const STAFF_ROLES = ["support", "billing", "ops", "owner"] as const;

export const staffRoleGrants = pgTable("staff_role_grants", {
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUsers.id),
  role: text("role").notNull(),
  grantedBy: uuid("granted_by").references(() => staffUsers.id),
  grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by").references(() => staffUsers.id),
}, (t) => ({
  pk: primaryKey({ name: "staff_role_grants_pk", columns: [t.staffUserId, t.role, t.grantedAt] }),
  uqLive: uniqueIndex("staff_role_grants_live_uq").on(t.staffUserId, t.role)
    .where(sql`"revoked_at" is null`),
  ckRole: check("staff_role_grants_role_closed", sql`${t.role} in ('support', 'billing', 'ops', 'owner')`),
  ckRevoked: check("staff_role_grants_revoked_together",
    sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
}));

/**
 * Cloud 0047 — every staff read and write the API serves, written BEFORE the answer (a failed
 * insert refuses the request). Append-only by trigger. `target_account_id` has no key on purpose:
 * erasure does not walk this table, so an erased account's rows survive under the id alone.
 * `detail` holds closed-set scalars only, checked per action before the insert; a search term is
 * never stored, only `query_hmac`.
 */
export const staffAuditEvents = pgTable("staff_audit_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  requestId: uuid("request_id").notNull(),
  staffUserId: uuid("staff_user_id").notNull().references(() => staffUsers.id),
  staffSessionId: uuid("staff_session_id"),
  actorLabel: text("actor_label").notNull(),
  roles: text("roles").array().notNull(),
  action: text("action").notNull(),
  targetAccountId: uuid("target_account_id"),
  targetUserId: uuid("target_user_id"),
  targetMailboxId: uuid("target_mailbox_id"),
  outcome: text("outcome").notNull(),
  refusalCode: text("refusal_code"),
  reasonCode: text("reason_code"),
  ticketRef: text("ticket_ref"),
  resultCount: integer("result_count"),
  queryHmac: text("query_hmac"),
  audience: text("audience"),
  detail: jsonb("detail"),
}, (t) => ({
  ixAccountAt: index("staff_audit_events_account_at_idx").on(t.targetAccountId, t.at.desc()),
  ixStaffAt: index("staff_audit_events_staff_at_idx").on(t.staffUserId, t.at.desc()),
  ixRequest: index("staff_audit_events_request_idx").on(t.requestId),
  ckOutcome: check("staff_audit_events_outcome_closed",
    sql`${t.outcome} in ('ok', 'no_change', 'refused', 'failed')`),
  ckReason: check("staff_audit_events_reason_closed", sql`${t.reasonCode} in (
    'customer_request', 'incident', 'billing_dispute', 'fraud_or_abuse', 'ops_maintenance', 'legal')`),
  ckTicket: check("staff_audit_events_ticket_shape", sql`${t.ticketRef} ~ '^[A-Za-z0-9#._:-]{1,64}$'`),
}));

/**
 * The mailbox OAuth2 ceremony (cloud 0009) — a redirect consent flow in flight, hosted-only. A
 * row lives between "Connect Outlook" and the redirect back; it holds the PKCE verifier and the
 * owning account, consumed exactly once. `state` is the PRIMARY KEY because it is the consumption
 * key: 256 bits of `randomBytes`, the redirect's CSRF token and the key the single-use UPDATE
 * turns on. The verifier is envelope-encrypted; both columns NOT NULL together, so the
 * half-sealed state is unrepresentable. The mailbox written is always the one the `id_token`'s address
 * resolves to; `mailbox_id` only narrows it: a sign-in started for a mailbox finishes for that one or
 * for none.
 */
export const mailboxOauthCeremonies = pgTable("mailbox_oauth_ceremonies", {
  /** 256-bit random, base64url. The CSRF token of the redirect AND the single-use consumption key. */
  state: text("state").primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  /** Today only `"microsoft"`. Stored so a second provider needs no column. */
  provider: text("provider").notNull(),
  /** What the ceremony connects (cloud 0105): `mailbox` for every flow there is; a calendar's sign-in says its own word. */
  purpose: text("purpose").notNull().default("mailbox"),
  /** The KEK envelope of the PKCE `code_verifier`. */
  codeVerifierEnc: text("code_verifier_enc").notNull(),
  /** NOT NULL beside the ciphertext: `decrypt(ct, keyVersion)` cannot be called without it. */
  codeVerifierKeyVersion: integer("code_verifier_key_version").notNull(),
  /** Where to send the browser afterwards. Validated as a SAME-SITE relative path by the reader. */
  returnTo: text("return_to"),
  /** The mailbox whose form started it (cloud 0115); null for a new connection. */
  mailboxId: uuid("mailbox_id"),
  /** The session that started it (cloud 0115): the finish asks that it is the one finishing, and that it still lives. */
  sessionId: uuid("session_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * When this ceremony was spent. A timestamp and not a boolean: a replay attempt is worth being
   * able to date. Presence is the state — the predicate is `IS NULL` and there is no second flag.
   */
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (t) => ({
  ixCreated: index("mailbox_oauth_ceremonies_created_idx").on(t.createdAt),
}));

/**
 * The device-code ceremony (cloud 0027). A SEPARATE table from `mailbox_oauth_ceremonies`:
 * opposite consumption disciplines — the redirect ceremony is spent by ONE request with
 * `code_verifier_enc` NOT NULL, and the device grant has no PKCE arm; this one is READ REPEATEDLY
 * and consumed once, on a TERMINAL verdict only. Two disciplines in one table is one `WHERE` away
 * from the poll consuming the ceremony it polls for. `device_code_enc` is the bearer credential,
 * KEK-enveloped, never rendered or logged; `user_code`/`verification_uri` are what the person is
 * SHOWN, in clear so a reload does not strand a live grant. `poll_interval_ms`/`last_polled_at`
 * protect the SHARED client id. No `mailbox_id`.
 */
export const mailboxOauthDeviceCeremonies = pgTable("mailbox_oauth_device_ceremonies", {
  /** Digest of the browser handle, account and session. The provider code stays sealed separately. */
  state: text("state").primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  /** Today only `"microsoft"`. Stored so a second provider needs no column. */
  provider: text("provider").notNull(),
  /** What the ceremony connects (cloud 0105), as on the redirect ceremony. */
  purpose: text("purpose").notNull().default("mailbox"),
  /** The KEK envelope of the `device_code`. SECRET — never rendered, never logged. */
  deviceCodeEnc: text("device_code_enc").notNull(),
  /** NOT NULL beside the ciphertext: `decrypt(ct, keyVersion)` cannot be called without it. */
  deviceCodeKeyVersion: integer("device_code_key_version").notNull(),
  /** The short code the person types. On screen by design; useless without a Microsoft session. */
  userCode: text("user_code").notNull(),
  /** Where the person goes — typically `https://microsoft.com/devicelogin`. On screen by design. */
  verificationUri: text("verification_uri").notNull(),
  /** The interval currently in force, already including every `slow_down` increment so far. */
  pollIntervalMs: integer("poll_interval_ms").notNull(),
  /** Microsoft's own `expires_in`, clamped and absolute. The hard deadline for polling this grant. */
  grantExpiresAt: timestamp("grant_expires_at", { withTimezone: true }).notNull(),
  /** When this ceremony was last polled, or NULL before the first poll. The early-poll fence. */
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * When this ceremony reached a TERMINAL verdict and was claimed. A pending poll never writes it.
   * Presence is the state, exactly as on the redirect ceremony — the predicate is `IS NULL`.
   */
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (t) => ({
  ixCreated: index("mailbox_oauth_device_ceremonies_created_idx").on(t.createdAt),
}));

/**
 * The operator's OAuth application registration (cloud 0009) — the Entra app the hosted
 * deployment signs with. One row per provider, `provider` as the PRIMARY KEY: two live
 * registrations is a state no reader could resolve. A table, with env as the BOOTSTRAP: a secret
 * rotated in Azure must be replaceable without redeploying two apps; `resolveOAuthProviderConfig`
 * prefers the row and drops to env, and both hosts call that one resolver. The secret never comes
 * back out: the admin read projects `secretSet: boolean`; both secret columns are nullable
 * TOGETHER, with a CHECK. `enabled` defaults FALSE. `updatedBy` is the `staff_users` actor — no
 * `audit_log` row exists for a change here, so the actor and note live on the row.
 */
export const oauthProviderConfig = pgTable("oauth_provider_config", {
  provider: text("provider").primaryKey(),
  clientId: text("client_id"),
  /** KEK envelope of the confidential client's secret. NEVER projected to any client. */
  clientSecretEnc: text("client_secret_enc"),
  clientSecretKeyVersion: integer("client_secret_key_version"),
  /** The Azure AD tenant SEGMENT. Validated against `MS_TENANT_RE` before it reaches a URL. */
  tenant: text("tenant"),
  redirectUris: jsonb("redirect_uris").$type<string[]>().default([]).notNull(),
  scopes: jsonb("scopes").$type<string[]>().default([]).notNull(),
  enabled: boolean("enabled").default(false).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  updatedBy: uuid("updated_by").references(() => staffUsers.id),
  note: text("note"),
});

/**
 * Staged attachment bytes — the ticket half of the hosted send's direct-upload transport,
 * hosted-only. Bytes used to ride the send request base64-encoded under the platform's ~4.5 MB
 * body limit; now they go to object storage on a signed URL and the send carries a REFERENCE —
 * this row: account-scoped, size-bounded, expiring. Cloud, not mail: a local install sends beside
 * its own SMTP dial — nothing to stage around. `object_path` is UNIQUE because it is also the
 * delete key. `size_bytes` is the client's DECLARATION, refused against before download; the
 * bytes are measured again after. No `consumed_at`: a send reads the bytes and leaves the row to
 * expire — a retry under the same idempotency key must find the same bytes.
 */
export const attachmentStaging = pgTable("attachment_staging", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** WHOSE. Every read is account-scoped; a ticket from another account is a 404, never bytes. */
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  /** Where the bytes live in the staging bucket. The delete key, hence UNIQUE. */
  objectPath: text("object_path").notNull(),
  /** What the file is called on the outgoing message. Never used to build the object path. */
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  /** The DECLARED size the mint refused against. Re-measured after download; see the header. */
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  /**
   * WHAT THE BYTES WERE DECLARED TO BE — `sha256(content)` as 64 lowercase hex (cloud 0041).
   * NULL and a value are different states, not one: NULL is a client that stated no digest (every
   * client predating the column), and the send then checks only the size it always checked; a
   * value is a promise the download is hashed against, and a mismatch refuses the send.
   */
  contentSha256: text("content_sha256"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /** The retention promise. The sweep's whole predicate, and what the privacy copy states. */
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (t) => ({
  uqPath: unique("attachment_staging_object_path_unique").on(t.objectPath),
  ixAccount: index("attachment_staging_account_idx").on(t.accountId),
  ixExpires: index("attachment_staging_expires_idx").on(t.expiresAt),
  /* The shape, in the database: a malformed digest cannot be stored and then fail to match for
     the wrong reason. Mirrors cloud 0041, which adds it NOT VALID (a growth table); 0045 validates it. */
  ckDigest: check(
    "attachment_staging_content_sha256_hex",
    sql`${t.contentSha256} is null or ${t.contentSha256} ~ '^[0-9a-f]{64}$'`,
  ),
}));

/**
 * A consumable, expiring, EMAIL-BOUND beta invite. Three properties the `AuthConfig.inviteCodes`
 * `Set` structurally cannot have: hashed (`code_hash = sha256(raw)`) — a database dump is not a
 * list of working invites; single-use — consumption is one `UPDATE … WHERE code_hash = $1 AND
 * consumed_at IS NULL AND expires_at > now RETURNING id` inside the registering transaction, so
 * two concurrent redemptions produce exactly one account; email-bound (`email` NOT NULL) — the
 * register endpoint's 201-vs-409 is an account-existence oracle for whatever address the caller
 * types, and binding the code to one address reduces that to "the inbox you already control"
 * (0020's header has the full argument).
 */
export const invites = pgTable("invites", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** `hashToken(raw)`. The raw code exists only in the operator's terminal and the inbox. */
  codeHash: text("code_hash").notNull(),
  /** THE BINDING. NOT NULL by schema: an unbound invite re-opens the oracle. */
  email: text("email").notNull(),
  issuedBy: text("issued_by").notNull().default("operator"),
  note: text("note"),
  /**
   * Does redeeming this invite PROVE its holder controls `email`? (migration 0018). Register's
   * invite path stamps `users.email_verified_at` only when this is true. TRUE for mailed invites
   * (receipt is the proof — the same argument a mailed verification link stands on) and for the
   * invite minted by a server's first-boot setup token (control of the box is the proof). FALSE
   * for invites minted by a pairing-token redeem, where the redeemer typed the address and
   * nothing was mailed: those accounts register fine and verify later through the ordinary flow.
   * The writer decides from its own record — the pairing redeem reads the consumed token row,
   * never a caller-supplied flag.
   */
  confersVerified: boolean("confers_verified").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /** No default: an invite that never expires must not be creatable by forgetting an argument. */
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  /** Deliberately no FK: Art. 17 erasure must not have to choose between the two. */
  consumedByUserId: uuid("consumed_by_user_id"),
  /**
   * TAKEN BACK (migration 0021). The third way an invite can end, and the only one an
   * operator controls on the day it is needed: a code mailed to the wrong address, forwarded,
   * or pasted into a support ticket. Before this column the documented remedy was
   * `invite mint --force`, which issued a second code and left the leaked one working for the
   * rest of its 14 days — two live keys to one account.
   *
   * It is part of `consumeInvite`'s single consumption statement, exactly like `consumed_at`,
   * so revocation is enforced in the same place as single-use rather than in a second check.
   */
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  /** Who revoked it. Free text like `issued_by`; a staff identity once revocation has a console screen. */
  revokedBy: text("revoked_by"),
  /** Why — asked once, months later, by someone who was not there. */
  revokedReason: text("revoked_reason"),
}, (t) => ({
  uqCode: unique("invites_code_hash_unique").on(t.codeHash),
  ixEmail: index("invites_email_idx").on(t.email),
  ixExpires: index("invites_expires_idx").on(t.expiresAt),
}));

/**
 * A SPEND THAT BOUGHT NOTHING, AS A ROW THAT OUTLIVES THE REQUEST (cloud 0036).
 *
 * The refund used to be a call and nothing else: AI drafting charged, the drafter failed, the
 * reversal was attempted, the entitlements program was unreachable, and the debt existed nowhere.
 * The person had paid for a draft they never got. This table is the memory — written by the
 * transaction that OBSERVES the failure, before any reversal is tried, so a crash between the two
 * leaves the obligation standing rather than nothing.
 *
 * `UNIQUE (account_id, attempt)` is the whole idempotency story on this side: one charged attempt
 * owes at most one reversal, so recording the same failure twice is one row and a drain that
 * replays cannot pay twice. The far side holds the other half — the program's own
 * `refund:<attempt>` uniqueness — which is what makes it safe to re-send a release whose answer
 * was lost.
 *
 * NOTHING OF THE PROGRAM'S INTERNALS IS HERE. The columns are the release this server would make:
 * the action, the bare attempt key, the attempt id the program itself returned, and the same
 * `meta` the spend carried. No balance, no price, no ledger row id — this server does not know
 * what a credit is worth and this table must not imply that it does.
 */
export const creditRefundObligations = pgTable("credit_refund_obligations", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  /** The `SpendAction` the charge was taken under — what the reversal must name. */
  action: text("action").notNull(),
  /** The BARE attempt key, never a composed ledger source: the port composes it on the way out. */
  attemptKey: text("attempt_key").notNull(),
  /** What `spend` answered as `attempt` for a `charged: true` verdict. The reversal's identity. */
  attempt: text("attempt").notNull(),
  /** The spend's own provenance, carried through unchanged — ids we minted and counts. */
  meta: jsonb("meta"),
  /** Why this spend bought nothing. A closed set, with a CHECK behind it. */
  reason: text("reason").notNull(),
  owedAt: timestamp("owed_at", { withTimezone: true }).defaultNow().notNull(),
  /** When the program took the reversal. NULL is the debt; it is the only pending marker. */
  settledAt: timestamp("settled_at", { withTimezone: true }),
  /** How many times the drain has tried. Diagnostic, and the ordering a stuck row falls behind. */
  tries: integer("tries").notNull().default(0),
  /** A drain's lease, so two drains cannot dial for one row. NULL or past ⇒ claimable. */
  claimedUntil: timestamp("claimed_until", { withTimezone: true }),
  /**
   * The LAST attempt's fault, as one of this repository's own words — never a body and never a
   * message. `api_faults.error_class`' rule: a driver's message can quote a connection string.
   */
  lastFault: text("last_fault"),
}, (t) => ({
  uqAttempt: unique("credit_refund_obligations_attempt_unique").on(t.accountId, t.attempt),
  ixPending: index("credit_refund_obligations_pending_idx").on(t.settledAt, t.owedAt),
}));

/**
 * The Cloud-only half as one object, for `drizzle(client, { schema })`.
 *
 * Spread into `schema` by `./schema.js` for every consumer that wants both halves. A local
 * install passes THIS one and nothing else — see `apps/sidecar/src/db.ts`.
 */
/**
 * AN ACCOUNT OWED A SUGGEST VISIT — the mark ingest writes when it HOLDS a first-contact sender
 * on an opted-in account, and the worker's cycle reads to serve that account FIRST (cloud 0039).
 * Scheduling priority only: the 60 s cycle remains the backstop, so a lost row costs latency and
 * never a suggestion, and none of the pass's four spend bounds lives here. CLOUD because it is
 * the HOSTED worker's queue — a standalone install's pass runs at its drain tail, already
 * ingest-driven, and the device store has no cycle to prioritise. `ON CONFLICT DO NOTHING` keeps
 * the FIRST unserved hold's instant, so the owed order is arrival order.
 */
export const screenerSuggestOwed = pgTable("screener_suggest_owed", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  owedAt: timestamp("owed_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * WHICH LIFECYCLE NOTICE AN ACCOUNT HAS BEEN SENT (cloud 0040, the wall). Idempotency is the
 * PRIMARY KEY: `anchor` is the plane's ISO fact the notice is about (trialEndsAt, closedAt,
 * erasureAt — never a clock read here), so a re-run inserts nothing and a NEW closure is a new
 * anchor with its own notice. No state machine, no closure table. The `reopened` kind is the
 * catch-up banner's row, in one of two states with one writer each: UNTOLD (`sent_at = anchor`),
 * planted by the hosted worker before its roster pass clears the facts it is dated from; TOLD, by
 * `GET /account/access` on the first open read, which also inserts it when it reads first
 * (`reopen-catch-up.ts`). For the pass's three kinds `sent_at` is the claim and `delivered_at`
 * (cloud 0052) the provider's acceptance; a retention erasure keeps its delivered `erasure_week` row.
 */
export const accountLifecycleNotices = pgTable("account_lifecycle_notices", {
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  anchor: timestamp("anchor", { withTimezone: true }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ name: "account_lifecycle_notices_pk", columns: [t.accountId, t.kind, t.anchor] }),
  // The closed set, at rest — the four kinds the pass and the access route write, the staff billing
  // link (cloud 0050) and the connect reminder (cloud 0053). Declared here to keep the TS schema
  // honest; the migrations create it.
  ckKind: check(
    "account_lifecycle_notices_kind_closed",
    sql`${t.kind} in ('trial_two_days', 'closed', 'erasure_week', 'reopened', 'billing_link', 'connect_reminder')`,
  ),
}));

/**
 * THE TOKENS OF AN ERASED ACCOUNT, BY HASH (cloud 0043). `deleteAccount` copies the access and
 * refresh token hashes here before it deletes the rows (`recordErasedBearers` says which, and for
 * how long), so the session door can tell a client that asks `410 account_erased` rather than
 * answering a stranger's 401. Written only by the erasure; read only on a token that resolved to
 * nothing; inert past `expires_at`.
 */
export const erasedBearers = pgTable("erased_bearers", {
  tokenHash: text("token_hash").primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * HOW CONNECTING A MAILBOX ENDED (cloud 0054): one row per Test, Connect and Microsoft sign-in start
 * or finish on the managed deployment, written by `recordConnectAttempt` alone. Closed words and an
 * instant: no address, host, server text, IP or mailbox id. The migration's CHECKs are the full set.
 */
export const connectAttempts = pgTable("connect_attempts", {
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  id: uuid("id").defaultRandom().notNull(),
  door: text("door").notNull(),
  preset: text("preset").notNull(),
  outcome: text("outcome").notNull(),
  reason: text("reason"),
  transport: text("transport"),
}, (t) => ({
  pk: primaryKey({ name: "connect_attempts_pk", columns: [t.accountId, t.at, t.id] }),
  ckDoor: check("connect_attempts_door_closed", sql`${t.door} in ('test', 'connect', 'oauth_start', 'oauth_complete')`),
  ckPreset: check("connect_attempts_preset_word", sql`${t.preset} ~ '^[a-z]{1,16}$'`),
  ckOutcome: check("connect_attempts_outcome_closed", sql`${t.outcome} in ('ok', 'refused')`),
  ckReason: check("connect_attempts_reason_word", sql`${t.reason} is null or ${t.reason} ~ '^[a-z][a-z_]{0,31}$'`),
  ckReasonIff: check("connect_attempts_reason_iff_refused", sql`(${t.outcome} = 'refused') = (${t.reason} is not null)`),
  ckTransport: check("connect_attempts_transport_closed", sql`${t.transport} is null or ${t.transport} in ('imap', 'smtp')`),
}));

/**
 * A LOWER STORAGE LIMIT, HELD (cloud 0055): the plan's own limit as last seen and, for 14 days after
 * it drops, the previous one. Written only by `heldStorageLimitOf`, through the erasure fence.
 */
export const accountStorageHolds = pgTable("account_storage_holds", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  seenBytes: bigint("seen_bytes", { mode: "number" }).notNull(),
  heldBytes: bigint("held_bytes", { mode: "number" }),
  heldUntil: timestamp("held_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ckSeen: check("account_storage_holds_seen_nonneg", sql`${t.seenBytes} >= 0`),
  ckPair: check("account_storage_holds_held_pair", sql`(${t.heldBytes} is null) = (${t.heldUntil} is null)`),
  ckAbove: check("account_storage_holds_held_above_seen", sql`${t.heldBytes} is null or ${t.heldBytes} > ${t.seenBytes}`),
}));

/**
 * THE STORAGE ESTIMATE'S SNAPSHOT (cloud 0057), one row per mailbox: what ohmail holds of it and the
 * server's folder counts and first import as they stood. Counts and instants only; written whole per
 * account by the worker (`storage-stats.ts`), read by the request and, granted, by the console.
 */
export const mailboxStorageStats = pgTable("mailbox_storage_stats", {
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  mailboxId: uuid("mailbox_id").notNull(),
  letters: integer("letters").notNull(),
  textLetters: integer("text_letters").notNull(),
  emptied: integer("emptied").notNull(),
  textBytes: bigint("text_bytes", { mode: "number" }).notNull(),
  instances: integer("instances").notNull(),
  serverLetters: integer("server_letters"),
  counted: boolean("counted").notNull(),
  imported: boolean("imported").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull(),
  // Cloud 0058: the account's committed next_seq and last trim when the count began, and when the
  // last full read began.
  throughSeq: bigint("through_seq", { mode: "bigint" }),
  huskedAt: timestamp("husked_at", { withTimezone: true }),
  walkedAt: timestamp("walked_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ name: "mailbox_storage_stats_pk", columns: [t.accountId, t.mailboxId] }),
  ckCounts: check("mailbox_storage_stats_counts", sql`${t.letters} >= 0 and ${t.textLetters} >= 0 and ${t.emptied} >= 0 and ${t.textBytes} >= 0 and ${t.instances} >= 0 and (${t.serverLetters} is null or ${t.serverLetters} >= 0)`),
  ckWithin: check("mailbox_storage_stats_within", sql`${t.textLetters} + ${t.emptied} <= ${t.letters}`),
}));

/**
 * A MAILBOX'S REFUSED SIGN-IN (cloud 0114), one row per mailbox and refusal: when its provider first and last
 * refused a try, each at the try's own time, when the first mail and the reminder named the mailbox, and when a
 * completed sync ended it. `refused-sign-in.ts` writes the tries, the lifecycle pass the mails.
 */
export const mailboxSignInRefusals = pgTable("mailbox_sign_in_refusals", {
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  mailboxId: uuid("mailbox_id").notNull(),
  firstRefusedAt: timestamp("first_refused_at", { withTimezone: true }).notNull(),
  lastRefusedAt: timestamp("last_refused_at", { withTimezone: true }).notNull(),
  mailedAt: timestamp("mailed_at", { withTimezone: true }),
  remindedAt: timestamp("reminded_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ name: "mailbox_sign_in_refusals_pk", columns: [t.accountId, t.mailboxId, t.firstRefusedAt] }),
  uqStanding: uniqueIndex("mailbox_sign_in_refusals_standing").on(t.mailboxId).where(sql`${t.endedAt} is null`),
  ckOrder: check("mailbox_sign_in_refusals_in_order", sql`${t.lastRefusedAt} >= ${t.firstRefusedAt}`),
  ckReminded: check("mailbox_sign_in_refusals_reminded_after", sql`${t.remindedAt} is null or ${t.mailedAt} is not null`),
}));

/**
 * THE PERSON'S STORAGE CHOICES (cloud 0057): the card they dismissed, with the cap, the emptied
 * count and the drop's date it was dismissed at, and when they turned the storage mails off.
 */
export const accountStoragePrefs = pgTable("account_storage_prefs", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  cardDismissedLevel: text("card_dismissed_level"),
  cardDismissedCap: bigint("card_dismissed_cap", { mode: "number" }),
  cardDismissedEmptied: integer("card_dismissed_emptied"),
  cardDismissedDropsAt: timestamp("card_dismissed_drops_at", { withTimezone: true }),
  cardDismissedAt: timestamp("card_dismissed_at", { withTimezone: true }),
  mailOffAt: timestamp("mail_off_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ckLevel: check("account_storage_prefs_level_closed", sql`${t.cardDismissedLevel} is null or ${t.cardDismissedLevel} in ('near', 'full', 'drop')`),
  ckWhole: check("account_storage_prefs_dismissal_whole", sql`(${t.cardDismissedLevel} is null) = (${t.cardDismissedAt} is null) and (${t.cardDismissedLevel} is null) = (${t.cardDismissedCap} is null) and (${t.cardDismissedLevel} is null) = (${t.cardDismissedEmptied} is null)`),
}));

/**
 * ONE STORAGE MAIL PER (ACCOUNT, LEVEL, CAP) (cloud 0057): the pass claims the row before it sends,
 * and `delivered_at` says the provider took it. The newest `sent_at` is the week between two mails.
 */
export const storageMailSent = pgTable("storage_mail_sent", {
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  level: text("level").notNull(),
  capBytes: bigint("cap_bytes", { mode: "number" }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ name: "storage_mail_sent_pk", columns: [t.accountId, t.level, t.capBytes] }),
  ckLevel: check("storage_mail_sent_level_closed", sql`${t.level} in ('near', 'full')`),
  ckCap: check("storage_mail_sent_cap_positive", sql`${t.capBytes} > 0`),
}));

/**
 * AN ACCOUNT CLOSED BY STAFF (cloud 0104). A row stands while the account is closed: its sign-in is
 * refused and every session and device was signed out; nothing is deleted, and reopening removes
 * the row. A Cloud table and not a column on `accounts`, which every desktop and phone holds and
 * which no staff can close there. `closedByStaffId` is a pointer with no key, as the staff audit's
 * are; `requestId` joins the row to the request that closed it. Nothing writes it yet.
 */
export const accountClosures = pgTable("account_closures", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id),
  closedAt: timestamp("closed_at", { withTimezone: true }).defaultNow().notNull(),
  closedByStaffId: uuid("closed_by_staff_id"),
  requestId: text("request_id").notNull(),
});

/**
 * A CHANNEL A CALENDAR'S PROVIDER NOTIFIES ON (cloud 0105). The service opens it; a notice then
 * names it before any account is known, so the row is found by `(provider, channel_id)`, which is
 * unique. The word a notice must carry is kept as a hash. The row carries its account and hangs
 * off its connection under the connection's `(id, account_id)`. Servers only: a desktop reads a
 * calendar itself. Polling stays the floor; a channel only shortens the wait. Written by the worker's
 * notice pass and by nothing else; the API's notice door reads it by the channel's id as its key.
 */
export const calPushChannels = pgTable("cal_push_channels", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  calendarId: uuid("calendar_id"),
  provider: text("provider").notNull(),
  channelId: text("channel_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  resourceId: text("resource_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  fkConnection: foreignKey({
    name: "cal_push_channels_connection_id_account_fk",
    columns: [t.connectionId, t.accountId], foreignColumns: [calConnections.id, calConnections.accountId],
  }).onDelete("cascade"),
  uqChannel: uniqueIndex("cal_push_channels_channel_uq").on(t.provider, t.channelId),
  ixAccount: index("cal_push_channels_account_idx").on(t.accountId, t.connectionId),
  ixExpires: index("cal_push_channels_expires_idx").on(t.expiresAt),
}));

export const workerTopology = pgTable("worker_topology", {
  singleton: boolean("singleton").primaryKey().default(true),
  shards: integer("shards").notNull(),
});

/** Coalesced hourly counters. No per-account dimension. */
export const clientReports = pgTable("client_reports", {
  bucket: timestamp("bucket", { withTimezone: true }).notNull(),
  app: text("app").notNull(),
  surface: text("surface").notNull(),
  os: text("os").notNull(),
  version: text("version").notNull(),
  lang: text("lang").notNull(),
  kind: text("kind").notNull(),
  code: text("code").notNull(),
  screen: text("screen").notNull(),
  timing: text("timing").notNull(),
  count: integer("count").notNull(),
}, (t) => ({
  pk: primaryKey({ name: "client_reports_pk", columns: [t.bucket, t.app, t.surface, t.os, t.version, t.lang, t.kind, t.code, t.screen, t.timing] }),
  ckApp: check("client_reports_app", sql`app in ('ohmail', 'ohcal')`),
  ckSurface: check("client_reports_surface", sql`surface in ('web', 'desktop', 'ios', 'android')`),
  ckOs: check("client_reports_os", sql`os in ('linux', 'macos', 'windows', 'ios', 'android', 'other')`),
  ckVersion: check("client_reports_version", sql`version ~ '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}$'`),
  ckLang: check("client_reports_lang", sql`lang in ('en', 'de')`),
  ckKind: check("client_reports_kind", sql`kind in ('start', 'start_failed', 'error', 'action_failed', 'stuck', 'layout')`),
  ckCode: check("client_reports_code", sql`(kind = 'start' and code in ('cold', 'warm', 'resume')) or
    (kind = 'start_failed' and code in ('chunk', 'engine', 'bridge', 'store', 'session', 'unknown')) or
    (kind = 'error' and code in ('TypeError', 'RangeError', 'SyntaxError', 'ChunkLoadError', 'AbortError', 'QuotaExceededError', 'SecurityError', 'NetworkError', 'Error', 'other')) or
    (kind = 'action_failed' and code in ('send', 'archive', 'move', 'trash', 'open_letter', 'search', 'pull', 'attach', 'screener_decide', 'draft_save', 'draft_conflict', 'cal_save', 'cal_delete', 'cal_refused', 'settings_save')) or
    (kind = 'stuck' and code in ('pending_old', 'activity_60s', 'count_mismatch', 'cursor_reset', 'open_timeout', 'switch_timeout', 'outbox_old')) or
    (kind = 'layout' and code in ('primary_hidden', 'row_overflow'))`),
  ckScreen: check("client_reports_screen", sql`screen in ('ohbox', 'folder', 'reader', 'composer', 'screener', 'needs_action', 'search', 'calendar_agenda', 'calendar_grid', 'event_form', 'settings', 'onboarding', 'other')`),
  ckTiming: check("client_reports_timing", sql`timing in ('lt250', 'lt500', 'lt1s', 'lt2s', 'lt5s', 'lt10s', 'gte10s', '')`),
  ckCount: check("client_reports_count", sql`count >= 1`),
}));

export const cloudSchema = {
  credentials, webauthnCredentials, webauthnChallenges, totpSecrets, recoveryCodes, loginTokens,
  oauthAuthCodes, authEvents, authThrottle, accountCounters, pushSubscriptions,
  workerHeartbeats, workerTopology, alertState, alertPassRuns, alertDriverGaps, alertDrills, platformSignals, apiFaults, clientReports,
  waitlist, staffUsers, staffSessions, staffAuditLog, staffRoleGrants, staffAuditEvents,
  mailboxOauthCeremonies, mailboxOauthDeviceCeremonies,
  oauthProviderConfig, attachmentStaging, invites,
  creditRefundObligations, screenerSuggestOwed, accountLifecycleNotices, erasedBearers, connectAttempts,
  accountStorageHolds, mailboxStorageStats, accountStoragePrefs, storageMailSent,
  accountClosures, calPushChannels, mailboxSignInRefusals,
};
