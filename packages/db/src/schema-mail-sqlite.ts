/**
 * The mail schema as SQLite spells it — the same tables, names and constraints. Every identifier
 * here also exists in `schema-mail.ts`, and it is the SAME identifier: services are typed against
 * the Postgres twin, and a device build swaps this module in without changing a line;
 * `schema-twin-parity.test.ts` compares the twins table by table. What changes: ids are text,
 * instants are epoch-millisecond integers, JSON is text, booleans are integers, large counters
 * keep `bigint` through a native 64-bit column. The generated text-search columns have no
 * counterpart: full-text lives in external-content indexes kept current by triggers. MAINTAINED,
 * not generated.
 */
import { sqliteTable, text, integer, real, unique, uniqueIndex, index, primaryKey, customType, check, foreignKey } from "drizzle-orm/sqlite-core";
import { sql, desc } from "drizzle-orm";
import type { SignedOutMeta } from "./schema-mail.js";
import { ruleMatchKeySql } from "./rule-match-sql.js";
import type { ScreenerLearningState } from "./screener-learning-state.js";
import { OUTSTANDING_FILING_WHERE } from "./folder-state-outstanding-where.js";
import type { DraftReplyAlternate, DraftForwardSource } from "@ohmail/wire";

/**
 * A 64-bit counter that stays a `bigint` in TypeScript and a native integer in the store.
 *
 * The query builder's own large-integer column is a blob, and a blob neither compares nor orders
 * — which these columns do, in the sync cursor and in the change log's sequence.
 */
const int64 = customType<{ data: bigint; driverData: string }>({
  dataType() { return "integer"; },

  /**
   * BOUND AS A DECIMAL STRING, not as a bigint.
   *
   * The store's column is a native 64-bit integer either way — a numeric string binds to an
   * INTEGER column exactly, by affinity. What differs is the HOST: the device's SQLite binding
   * accepts a string, a number, null, a boolean or bytes, and NOT a bigint, so passing one through
   * unchanged either fails the bind or is coerced to a double and silently loses bits above
   * 2^53 — which for a UIDVALIDITY or a change-log sequence is a message pointing at the wrong
   * mail. Node's own binding accepts bigints, so a test on this machine cannot see it.
   */
  toDriver(value) { return value.toString(); },

  /**
   * And read back LOUDLY, because the return side cannot be made exact from here.
   *
   * A host that hands back a double for an INTEGER column has already lost the low bits by the
   * time this runs; there is nothing to recover. Refusing names the value and the column instead
   * of returning a number that is quietly one or two away from the one stored.
   */
  fromDriver(value) {
    if (typeof value === "bigint") return value;
    if (typeof value === "string") return BigInt(value);
    const n = value as unknown as number;
    if (!Number.isSafeInteger(n)) {
      throw new Error(
        `this store returned ${n} for a 64-bit column, and a value that large cannot survive a ` +
        "double. The host's binding must return a string or a bigint for these columns.",
      );
    }
    return BigInt(n);
  },
});

/** The current instant, in the milliseconds-since-epoch the timestamp columns store. */
const NOW_MS = sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`;

/**
 * A random identifier, so a row inserted without one still gets one.
 *
 * The application supplies these everywhere it inserts; the default exists for the same reason
 * the Postgres twin's does — so a hand-written statement cannot leave a primary key empty.
 */
const UUID_V4 = sql`(lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
  substr(lower(hex(randomblob(2))), 2) || '-' ||
  substr('89ab', 1 + (abs(random()) % 4), 1) ||
  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))`;

export const mailboxes = sqliteTable("mailboxes", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  provider: text("provider").notNull(),      // 'imap'
  address: text("address").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // ── Migration 0007: real mailbox lifecycle fields. Server defaults so
  // the 0006-era rows stay valid on the additive cutover (no backfill needed). ──
  displayName: text("display_name"),                                       // user-facing label (nullable)
  status: text("status").notNull().default("connected"),                   // connected|error|disabled
  lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),           // last successful worker cycle (nullable)
  authKind: text("auth_kind").notNull().default("password"),               // password|oauth
  // Mail 0023 — WHY a mailbox failed, not merely THAT it did. `status` alone was the whole
  // record, so Settings could only say "something went wrong" — a disk-full incident once stayed
  // opaque for hours. The four columns are evidence, never control flow: nothing reads them to
  // decide, and NULL is "not recorded". `errorDetail` IS NEVER A RAW ERROR STRING: a member of a
  // CLOSED allowlist held by the worker's classifier (an IMAP response code, a Node errno, a TLS
  // constant), checked at the single write site, because a throw out of the sync cycle can embed
  // message bytes and a login failure's server text can echo the credential. MEMBERSHIP, not
  // shape: imapflow derives `serverResponseCode` from the SERVER's own bracket atom, so a hostile
  // endpoint answering `NO [SECRETPASSWORD123]` passed the old regex and reached the Settings
  // pane. An unrecognised token stores NULL.
  errorCode: text("error_code"),                                           // a MAILBOX_ERROR_CODES member, or null
  errorDetail: text("error_detail"),                                       // allowlisted token, or null
  failedAt: integer("failed_at", { mode: "timestamp_ms" }),                // when the CURRENT outage began (COALESCE on write)
  retryCount: integer("retry_count").notNull().default(0),                 // attempts within the current outage
  // Mail 0039 — WHEN the leader may next try this mailbox. The quarantine backoff, made durable:
  // it used to live only in the worker's in-process map, so a parked mailbox had two exits — the
  // ladder expiring, or a restart — and nothing outside that process could release one. NULL
  // means no backoff: never quarantined, cleared by a completed sync, or released by an operator.
  // Written by `markMailboxFailed`; cleared by every writer that makes a backoff untrue and by
  // the admin release. NOT a second `retry_count`: that is the SIZE of the current outage; this
  // is the one fact neither carries — WHEN. The ladder's attempt count stays in memory, so a
  // release does not reset it: freeing a mailbox must not hand a struggling provider a fresh
  // minimum-interval retry loop.
  retryAfter: integer("retry_after", { mode: "timestamp_ms" }),
  // Mail 0027 — the organizer lease. `disabledReason` is WHY this mailbox is `status='disabled'`
  // when the reason is the lease rather than a person. A CLOSED set (`MAILBOX_DISABLED_REASONS`)
  // with a CHECK, because it is read by the account's own user and must never hold a string a
  // mail server chose — the finding that closed `error_detail`, applied before it can happen
  // here. NULL for every non-lease disable, which is what tells "Organized by Cloud" apart from
  // an ordinary disabled mailbox. EVIDENCE plus one decision, and the decision is the user's:
  // nothing re-enables a mailbox except an explicit PATCH — ceasing to organize is always
  // automatic; BECOMING an organizer always requires an explicit human action.
  disabledReason: text("disabled_reason"),
  // When a human explicitly asked THIS organizer to take this mailbox over from another one.
  // Consumed on the first successful gate: it authorizes one BECOMING, never a standing right,
  // or a lapse-then-resubscribe would silently seize a mailbox back from a deliberate local
  // choice (the lease's "No seize-back" rule).
  takeoverAuthorizedAt: integer("takeover_authorized_at", { mode: "timestamp_ms" }),
  // Mail 0104 — WHICH VERB WROTE THE STAMP ABOVE, and therefore whether it may displace a live
  // holder. The press and the fence run in different passes, so the row is the only medium
  // between the verb a person pressed and `decideLease`; a `join` asks for a mailbox nobody is
  // organizing and yields to a live foreign claim however recently it was pressed. DEFAULT
  // `'join'` and not `'takeover'`: a stamp whose verb nobody recorded may take an available
  // mailbox and may NOT take a live holder's, which is the direction that cannot produce two
  // organizers. Every writer names the value explicitly in the same statement as the stamp, so
  // the default is a belt for a writer nobody added, never the ordinary path. Closed by
  // `mailboxes_takeover_intent_closed`; members are `OrganizerIntent` in
  // `packages/core/src/adapters/organizer-lease.ts`.
  takeoverIntent: text("takeover_intent").notNull().default("join"),
  // Mail 0083 — the ORGANIZING ROLE, which is not the connection. A row carries two independent
  // facts and `status` used to hold both: `status` is whether ohmail can REACH this mailbox; this
  // column is whether ohmail ORGANIZES it. Encoding the second in the first was right while the
  // only states were "ours" and "not ours at all", and wrong once "somebody else organizes this"
  // means BE ANOTHER MAIL CLIENT — connected and syncing, so it cannot be `disabled`. NOT NULL
  // with the pre-migration behaviour as default, safe in both deploy directions. `reader` IS the
  // pre-consent state as well as the lost-the-lease one, by design: `POST /mailboxes` creates a
  // consent-less reader, so a fresh connect mirrors at once and moves nothing; what separates the
  // two is {@link organizeConsentedAt}. Closed by `mailboxes_organizer_role_closed`; members are
  // `ORGANIZER_ROLES`, reconciled by a real-Postgres test.
  organizerRole: text("organizer_role").notNull().default("organizer"),
  // WHO holds the lease when we do not — the columns a banner needs, written from
  // `StandDownVerdict.by` at the stand-down and refreshed each reader cycle. `organizedByKind` is
  // the same closed set as `disabledReason`'s suffix, behind a CHECK, for the same reason: read
  // by the account's own user, so it must never hold a string a mail server chose.
  // `organizedByName` is the holder's `X-Ohmail-Display-Name` — a customer's machine name:
  // header-safe and capped at `ORGANIZED_BY_NAME_MAX` at the single write site, and on the admin
  // DTO deny-list (staff see role and kind, never the name). No CHECK — free text closes no set.
  // `organizedSince` is the holder's `X-Ohmail-Claimed-At`: when they BECAME organizer, distinct
  // from when last seen — the heartbeat is deliberately not persisted.
  organizedByKind: text("organized_by_kind"),
  organizedByName: text("organized_by_name"),
  /* WHICH INSTALL, not which kind. `organized_by_kind` is one word about a CATEGORY and answers "what
     sort of thing holds this", which is only the same question as "is this us" when there is one
     install per kind — and the Cloud id is scoped by environment precisely so that two Cloud
     deployments over one mailbox is a designed-for state. NULL means "we cannot say it is ours",
     and every caller must read it as NOT ours: the release matches on this id, so a category
     comparison cleared rows over claims it could not remove. */
  organizedByInstallId: text("organized_by_install_id"),
  organizedSince: integer("organized_since", { mode: "timestamp_ms" }),
  /**
   * The lease's `LeaseOccupancyState` — `'held'` (somebody is renewing) or `'stopped'` (somebody
   * WAS organizing and nothing has renewed since). NULL is "we have not looked". The old argument
   * that this must never be persisted rested on a premise that moved: a stood-down mailbox used
   * to leave the roster, so nothing would refresh the column. A READER stays connected and
   * cycles, so there is a later writer — every reader cycle refreshes this from a `peekLease`
   * read (the APPEND-less IO, so looking costs no claim), and the value is never older than one
   * poll interval. The mailbox with no writer is a tombstone, which nothing displays. Closed by
   * `mailboxes_organizer_state_closed`.
   */
  organizerState: text("organizer_state"),
  /**
   * Mail 0089 — what the holder OFFERS a reader. `X-Ohmail-Capabilities` off the holder's own
   * claim, comma-joined and lowercased ({@link capabilitiesColumn}) — the fifth holder column,
   * refreshed at the same three write sites as {@link organizerState} and for the same reason:
   * the API tier has no live IMAP connection, so whether a reader's decision may become a REQUEST
   * has to be answerable from this row alone. NULL means "we have not looked" OR "the holder
   * advertises nothing" — the same two-fact conflation {@link organizerState}'s NULL carries,
   * safe for the same reason: both read as "do not offer a request", the fail-safe direction. No
   * CHECK — see the migration header for why a closed set is wrong here.
   */
  organizedByCapabilities: text("organized_by_capabilities"),
  /**
   * When a human asked THIS install to organize THIS mailbox — the consent event, per mailbox.
   * NULL means nobody has: the state `POST /mailboxes` creates — the mirror builds, and not one
   * message moves. Written by `MailboxService.organizeHere` (the one ceremony, every door) in the
   * same transaction as `takeoverAuthorizedAt` and as `accountSettings.screeningBaselineAt` while
   * that is still NULL: without a baseline there is no cutoff and the ENTIRE backlog goes to the
   * Screener. `COALESCE(., now())` on write: consent is the FIRST time, and re-running onboarding
   * must not move the record. Backfilled to `created_at` for connected rows: connecting WAS the
   * consent under the old copy.
   */
  organizeConsentedAt: integer("organize_consented_at", { mode: "timestamp_ms" }),
  /**
   * Mail 0088 — when the organizing situation last changed, and when acknowledged. A NOTICE as
   * two instants rather than a flag: a client shows the line iff `organizerEventAt >
   * coalesce(organizerEventSeenAt, -infinity)`. Three properties a boolean loses: once per event
   * on every door at once; two events between two reads collapse to the later one; a dismissal
   * cannot suppress a LATER event. `organizerEventAt` is written by EVERY writer of the (role,
   * state, holder) triple — a census: a writer that changes who organizes and does not stamp this
   * leaves a client showing yesterday's sentence. No kind column beside them: the sentence is
   * derived at read time from facts a stored kind would copy, and a copy drifts.
   */
  organizerEventAt: integer("organizer_event_at", { mode: "timestamp_ms" }),
  organizerEventSeenAt: integer("organizer_event_seen_at", { mode: "timestamp_ms" }),
  /**
   * Mail 0088 — "stop organizing this mailbox, keep my mail", as a REQUEST. The mirror of {@link
   * takeoverAuthorizedAt}, a one-shot for the same reason: it authorizes one CEASING, not a
   * standing refusal. The route that writes it opens no socket — expunging the claim is an IMAP
   * write, and those belong to the process holding the connection. The organizer's next pass
   * honours it FIRST, before it reads the lease: releases the claim, writes the reader role with
   * holder columns cleared, closes the appointments it can no longer keep, clears this column.
   * Written under the same `FOR UPDATE` as `organizeHere` and `delete`, so a release racing a
   * claim-back cannot leave a row both asking to stop and authorized to start.
   */
  releaseRequestedAt: integer("release_requested_at", { mode: "timestamp_ms" }),
  /**
   * Mail 0088 — and the record that the ceasing HAPPENED. {@link releaseRequestedAt} is the ASK,
   * cleared when honoured; this is what the row keeps afterwards, because a release is otherwise
   * INDISTINGUISHABLE from a stand-down whose winner went away — both are `reader` with a consent
   * stamp and four NULL holder columns (the per-cycle peek NULLs them on an empty folder).
   * "Somebody took this mailbox" and "you stopped organizing it here" are different sentences on
   * the claim-back screen, and the first owes a pending scheduled send an ending. {@link
   * standDownMemory} answers `null` for a released row, so neither fires for a ceasing nobody
   * else caused. Cleared by every promotion, so it describes the CURRENT state.
   */
  organizerReleasedAt: integer("organizer_released_at", { mode: "timestamp_ms" }),
  // Mail 0065 — the provider's OWN Junk and Trash folders, as discovered at connect. Canonical
  // `/`-delimited paths, resolved by `ImapAdapter.findSpecialFolders` (SPECIAL-USE first, then
  // the name belts) and re-written on every connect, so a mailbox that gains or renames the
  // folder heals on its next attach. NULL means the mailbox genuinely has neither the flag nor a
  // recognisable name — never "not yet asked" for a mailbox attached since this column landed.
  // They exist because the API may never open IMAP: a delete must be refused UP FRONT when the
  // mailbox has no Trash (`no_trash_folder`), and the reconciler must know where a spam verdict
  // files without a LIST per pending row. Evidence for those two decisions only; the folders they
  // name are never watched.
  junkFolder: text("junk_folder"),
  trashFolder: text("trash_folder"),
  // Mail 0073 — per-mailbox "Use folders", stored as the EXCEPTION (FOLDERS-SPEC.md §17). The
  // account's `folders_enabled_at` stays the master switch; under it every mailbox participates
  // BY DEFAULT, so NULL — and a failed read — mean "this mailbox's folders show", and a timestamp
  // is "when this mailbox was switched OFF" (the support question). The sign is deliberately the
  // master's opposite: the feature defaults closed, but within an opted-in account the
  // per-mailbox default is open, because all-mailboxes-showing is what the account just asked
  // for. Read through the mailbox join `listUserFolders` already makes; written only by
  // `setMailboxFoldersEnabled`, whose transaction also writes the folder change rows so a live
  // rail follows the switch. The worker neither reads nor writes it — the passive read is not
  // consent-gated; SHOWING is.
  foldersDisabledAt: integer("folders_disabled_at", { mode: "timestamp_ms" }),
  // Mail 0075 — the per-mailbox SIGNATURE. The text a compose offers under the message when this
  // mailbox is the sender; NULL is "no signature", the default. STORED TEXT ONLY: whether an
  // outgoing message carries it is the compose surface's decision (the signature is a visible,
  // removable block that serializes into the body at send exactly as shown), so the send path
  // never reads this column. Written by `setMailboxSignature`, whose transaction moves the
  // account-settings stamp and appends the `settings` change row — the same wake the folders dial
  // rides — so open composers everywhere re-read `GET /consent` and swap to the new text live.
  // Bounded at the write site (`MAILBOX_SIGNATURE_MAX_CHARS`, a 400), not by a CHECK: free text
  // closes no set, and a byte bound in the database would answer 23514 to a person typing.
  signature: text("signature"),
  // Mail 0076 — the one-time Quarantine to Junk sweep, recorded as a COMMAND (FOLDERS-SPEC.md
  // §16.1: one press, one direction, then the offer is gone). A doorbell with a name, on
  // `sync_requested_at`'s exact shape: the API stamps it when the user presses the offer, the
  // worker consumes it at the top of the mailbox's serial cycle — runs `junkSweepPass` under the
  // organizer lease, then clears ONLY the value it observed — and NULL is "no sweep owed". A
  // stamp the WORKER serves rather than a move the API performs: the sweep is user-commanded but
  // is a bulk organization act over mirrored rows, and those the API never applies itself. The
  // offer's visibility is the CANDIDATE COUNT (mail still physically in `ohmail/Quarantine`), so
  // "never offered twice" needs no second column — a swept pile has no candidates, and a pile
  // that grows again is offered again honestly.
  junkSweepRequestedAt: integer("junk_sweep_requested_at", { mode: "timestamp_ms" }),
  // Mail 0078 — the forwarding-detection notice's two columns. Born from an incident: a
  // provider-level forward diverted every inbound mail before IMAP storage for weeks — the
  // product was healthy and said nothing. `inboundQuietSince` is EVIDENCE, owned by the worker's
  // inbound-quiet pass: when a connected, fully-imported mailbox's GENUINE inbound (From not its
  // own address) has been zero for the generous window while evidence says mail should arrive,
  // the pass stamps the newest genuine inbound date. NULL is "no quiet episode"; COALESCED for
  // the episode's life, cleared only when genuine inbound RESUMES — several arrivals, so one
  // stray mail neither ends an episode nor re-arms the notice. `inboundQuietDismissedAt` is the
  // user's dismissal; the worker never clears it, and the client shows the notice only while
  // `dismissedAt < since` — an undisturbed episode never re-notifies, a NEW one does.
  inboundQuietSince: integer("inbound_quiet_since", { mode: "timestamp_ms" }),
  inboundQuietDismissedAt: integer("inbound_quiet_dismissed_at", { mode: "timestamp_ms" }),
  // Mail 0029 — WHY a `connected` mailbox is not being synced. The stretch of time a user spent
  // looking at a spinner while the worker knew what was wrong and wrote it ONLY TO A LOG: three
  // branches declined to serve an expected mailbox and left the row pristine
  // (`LeaseUnavailableError`, `awaitingCreds`, the `maxMailboxes` cap). A CLOSED set with a CHECK
  // (`MAILBOX_SYNC_BLOCK_REASONS`): these are the ways OUR OWN infrastructure declines,
  // enumerable by reading the worker. No `no_organizer` member — read the constant's header
  // before adding one. Orthogonal to `status`, which stays `connected`: an `error_code` value is
  // invisible on the wire, a fourth status value breaks the webapp, and the fleet's liveness
  // table cannot answer a per-mailbox question. Not a failure, not a disable: no `error_code`, no
  // backoff; every writer that makes the statement untrue clears BOTH columns in one statement.
  syncBlockedReason: text("sync_blocked_reason"),
  // When the CURRENT block began — `coalesce(sync_blocked_since, now)` on write, exactly as
  // `failed_at` does, so a mailbox blocked for three days reports three days instead of "just
  // now, again" on every roster pass.
  syncBlockedSince: integer("sync_blocked_since", { mode: "timestamp_ms" }),
  // Mail 0049 — enforced sync: "the mailbox owes a reconcile RIGHT NOW", set by the API. The
  // worker's rhythm is a 60 s poll plus IDLE — fine for arriving mail, too slow for a change the
  // USER just made and is watching for: a send whose Sent copy must appear, a move the mirror
  // should reflect. The API stamps this the instant it finalizes such a write; the worker's ~3 s
  // kick scan (`sync-kick.ts`) picks up any stamped mailbox IT SERVES, triggers an out-of-band
  // cycle, and clears the stamp. NULL is the resting state. A REQUEST, not a schedule, and the
  // clear is compare-and-clear: the kick clears ONLY the exact value it observed, so a second
  // stamp landing while the kick runs is not lost — the clear misses and the next scan re-kicks;
  // a burst collapses to at most one extra cycle. Only the API writes it and only the worker
  // clears it; a deploy in either order is safe.
  syncRequestedAt: integer("sync_requested_at", { mode: "timestamp_ms" }),
  // Mail 0055 — what the sending server said it will accept (RFC 1870 `SIZE`). The attachment
  // ceiling used to be one product constant reasoned from the HOSTED API's request-body limit —
  // no fact about a LOCAL install, which hands the message straight to SMTP: it refused
  // attachments the user's own server would have taken. This is the number that governs: the
  // ceiling the submission server announces in its EHLO reply, written by the connect-time SMTP
  // probe. NULL is "not known", read as the STRICT answer: no `SIZE`, bare `SIZE`, and `SIZE 0`
  // all answer "none that I stated", and `SendService` resolves unknown to the product's own 3 MB
  // rather than "unbounded" — an unknown limit read as no limit is a message the user composes
  // and has bounced. `bigint`, not `integer`: the value is an unbounded decimal in somebody
  // else's reply, and an announcement above 2^31 must be storable rather than raise 22003.
  smtpMaxSizeBytes: integer("smtp_max_size_bytes"),
  // Mail 0063 — when the `SIZE` back-fill last asked, and what it heard. The pair that turns the
  // back-fill's selection into a backoff: the column above stays NULL for three outcomes that are
  // not failures (no `SIZE` advertised, a refused login, nothing to dial), so a selection keyed
  // on `IS NULL` alone re-picked exactly those rows on every run, forever — a permanently silent
  // server cost a real login a day. NOT a terminal state: `smtp_size_probed_at` is when we last
  // asked, `smtp_size_probe_code` what came back, and the pass re-asks on an interval chosen from
  // the code (a month for answered-and-named-nothing, a week otherwise). Only the API host writes
  // these: the sync host's platform blocks outbound submission, so a stamp from there would
  // record `unreachable` for every mailbox. The code carries a CHECK (`SMTP_SIZE_PROBE_CODES`):
  // the value derives from an SMTP AUTH failure — a server's own text can echo the credential.
  smtpSizeProbedAt: integer("smtp_size_probed_at", { mode: "timestamp_ms" }),
  smtpSizeProbeCode: text("smtp_size_probe_code"),
  // Mail 0038 — when this mailbox's FIRST IMPORT actually finished. A first import drains
  // newest-first in bounded batches, so the server holds a PARTIAL mailbox for the whole of it.
  // The client watches its own mirror grow and says "still syncing"; what it could not see is the
  // import ENDING for a reason other than completion, so a tab that caught up called the mailbox
  // done and showed a Screener with a hole in it as the whole of it. NOT `last_sync_at`: that
  // column is SHARED (one UPDATE per cycle) and lands EARLY (after every successful cycle,
  // backlog or not). This one is PER-MAILBOX, written ONLY once a cycle completes with
  // `hasBacklog === false`. The client reads it as a FLOOR: `IS NULL` means still importing.
  // Guarded on `IS NULL` so it is a once-per-mailbox event; clearing it back to NULL is the
  // supported way to make the client speak "still importing" again.
  initialImportCompletedAt: integer("initial_import_completed_at", { mode: "timestamp_ms" }),
  // Mail 0098: the HTML signature beside the text one. Nullable, same as its twin.
  signatureHtml: text("signature_html"),
  /** The sign-out fence's durable stamp — see the Postgres twin. An integer, as every timestamp here is. */
  signedOutAt: integer("signed_out_at", { mode: "timestamp_ms" }),
  // DECLARED LAST to match the store: SQLite's ALTER TABLE ADD COLUMN appends, so 0111 puts
  // this column after every column that predates it, and the declaration is compared to the
  // built store column-for-column and in order.
  /**
   * The MAILBOX erasure fence (migration 0111) — `accounts.erased_at`'s twin, one scope down.
   * NULL for a live mailbox and for one removed WITHOUT erasure; the instant of the erasure
   * otherwise, stamped inside `sweepMailboxData`'s own transaction. This row SURVIVES the sweep
   * as a tombstone, so a key to it refuses no late writer. Carried here and not noop'd because
   * the column is on the shared twin: a device whose `mailboxes` lacks it reads through a schema
   * that no longer matches and fails at the first query.
   */
  erasedAt: integer("erased_at", { mode: "timestamp_ms" }),
  /**
   * Mail 0121 — WHY a standing stop has not finished; the pg twin's rule verbatim. Written
   * `sibling_lapse` by the release pass when a fresh claim carries this install's id under a
   * nonce it never wrote (a restored image or clone); NULL everywhere else, cleared wherever
   * {@link releaseRequestedAt} is spent, cancelled or re-made. DECLARED LAST for 0111's
   * reason: SQLite's ADD COLUMN appends, so the newest migration's column sits after every
   * column that predates it, and the declaration is compared to the built store in order.
   */
  releaseRefusal: text("release_refusal"),
  /** Mail 0126 — when the erasure stamped in `erased_at` finished; see the pg twin. LAST for 0111's reason. */
  erasureDoneAt: integer("erasure_done_at", { mode: "timestamp_ms" }),
  /** Mail 0127 — what a sign-out kept of where this mailbox lives; see the pg twin. LAST for 0111's reason. */
  signedOutMeta: text("signed_out_meta", { mode: "json" }).$type<SignedOutMeta>(),
  /** Mail 0129 — a press of Import settings the organizer finishes; see the pg twin. LAST for 0111's reason. */
  profileImportAskFingerprint: text("profile_import_ask_fingerprint"),
  profileImportAskAt: integer("profile_import_ask_at", { mode: "timestamp_ms" }),
  profileImportAskOutcome: text("profile_import_ask_outcome"),
  profileImportAskReason: text("profile_import_ask_reason"),
  /** Mail 0130 — when a cycle last saw the first import still owing mail; see the pg twin. LAST for 0111's reason. */
  syncProgressAt: integer("sync_progress_at", { mode: "timestamp_ms" }),
  /** Mail 0132 — the mailbox's own Sent folder, written at attach; see the pg twin. LAST for 0111's reason. */
  sentFolder: text("sent_folder"),
  /** Mail 0135 — when the wall released this mailbox; see the pg twin. No device writes it. LAST for 0111's reason. */
  organizerParkedAt: integer("organizer_parked_at", { mode: "timestamp_ms" }),
  /** The gap window and its offer; see the pg twins. LAST for 0111's reason. */
  gapSince: integer("gap_since", { mode: "timestamp_ms" }),
  gapLetters: integer("gap_letters"),
  gapPressedAt: integer("gap_pressed_at", { mode: "timestamp_ms" }),
  /** Mail 0158 — the gap offer's stranger count; see the pg twin. LAST for 0111's reason. */
  gapStrangers: integer("gap_strangers"),
  /** Mail 0169 — where a hand-back's gap window starts; see the pg twin. LAST for 0111's reason. */
  organizedThrough: integer("organized_through", { mode: "timestamp_ms" }),
  /** Mail 0169 — the last instant this row said another install held it; see the pg twin. LAST for 0111's reason. */
  heldElsewhereUntil: integer("held_elsewhere_until", { mode: "timestamp_ms" }),
  organizerFolderBlockSince: integer("organizer_folder_block_since", { mode: "timestamp_ms" }),
  inboxCheckedAt: integer("inbox_checked_at", { mode: "timestamp_ms" }), // last completed INBOX check, independent of the full walk
  /** Mail 0259: when a person last said what name this mailbox sends under, none included; NULL where nobody was asked. */
  senderNameDecidedAt: integer("sender_name_decided_at", { mode: "timestamp_ms" }),
}, (t) => ({
  // Mail 0161: the list read, the caller's mailboxes in id order. Prebuilt CONCURRENTLY on a server.
  ixIdAccount: uniqueIndex("mailboxes_id_account_uq").on(t.id, t.accountId),
  ixAccount: index("mailboxes_account_idx").on(t.accountId, t.id),
  // ONE ACTIVE MAILBOX PER ADDRESS (mail 0021). PARTIAL, because `delete` is a soft delete to
  // `status='disabled'` and a plain unique would make reconnecting a disconnected address fail
  // forever against its own tombstone. On `lower(address)` because nothing normalizes this
  // column on write and it doubles as the default IMAP username, so it must not be lowercased
  // in place. Declared here only to keep the TS schema honest — the index is created by the
  // migration, and a test diffs this declaration against the real catalog.
  uqActiveAddress: uniqueIndex("mailboxes_active_address_uq")
    .on(t.accountId, sql`lower(${t.address})`)
    .where(sql`${t.status} <> 'disabled'`),
  /**
   * THREE CLOSED SETS THIS STORE DOES NOT CARRY, AND THAT IS THE DECISION.
   *
   * `disabled_reason`, `sync_blocked_reason` and `organized_by_kind` are WIDENABLE: the server has
   * widened each of them by DROP CONSTRAINT then ADD (mail 0103, 0102, 0103). SQLite has neither
   * statement — a CHECK is part of the table definition — so carrying them here would make every
   * one-word widening a fifty-column table rebuild on a device from the day the baseline ships.
   * They are refused at the write door instead (`closed-sets.ts`), which is the same refusal on
   * both dialects. `closed-set-parity.test.ts` reddens if one reappears here.
   *
   * The three below are IMMUTABLE — added once, closed by an invariant rather than a taxonomy —
   * so they stay, on both twins, with the reason in `CLOSED_SETS`.
   */
  // `organizerRole` has no `is null` arm because the column is NOT NULL — the set really is two
  // members, and spelling a third state that cannot exist would invite a reader to handle it.
  ckOrganizerRole: check(
    "mailboxes_organizer_role_closed",
    sql`${t.organizerRole} in ('organizer', 'reader')`,
  ),
  // `organizerState` is the lease's occupancy as a reader cycle last saw it; NULL is "we have not
  // looked", which is every row until its first cycle.
  ckOrganizerState: check(
    "mailboxes_organizer_state_closed",
    sql`${t.organizerState} is null or ${t.organizerState} in ('held', 'stopped')`,
  ),
  // THE SIXTH . The verb behind `takeoverAuthorizedAt`, closed so a value outside the
  // vocabulary cannot reach the column and be read as one of the two by a `!== 'join'` test.
  ckTakeoverIntent: check(
    "mailboxes_takeover_intent_closed",
    sql`${t.takeoverIntent} in ('join', 'takeover')`,
  ),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Migration 0007 — per-mailbox, per-transport credentials, ALWAYS
// envelope-encrypted at rest. The PK is composite `(mailbox_id, transport)`
// because ONE generic IMAP mailbox needs BOTH an 'imap' and an 'smtp' row (and
// Exchange a single 'graph' row) — a per-mailbox scalar PK could not hold both.
// `secret_enc` is TEXT (KeyProvider emits a base64url string, and the hosted
// second-factor store's encrypted column is TEXT for the same reason — NOT
// bytea). `meta` holds NON-secret connection
// params only (host/port/user/secure). NEVER surfaced by any DTO/route.
// ─────────────────────────────────────────────────────────────────────────────
export const mailboxCredentials = sqliteTable("mailbox_credentials", {
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  transport: text("transport").notNull(),                                  // 'imap'|'smtp'|'graph'
  secretEnc: text("secret_enc").notNull(),                                 // envelope-encrypted, base64url
  keyVersion: integer("key_version").notNull(),                            // KeyProvider KEK version
  meta: text("meta", { mode: "json" }),                                                     // non-secret conn params (host/port/user/secure)
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // The mailbox's account (mail 0201). Nullable here: NOT NULL is a table rebuild on this store.
  accountId: text("account_id"),
}, (t) => ({ pk: primaryKey({ columns: [t.mailboxId, t.transport] }) }));

export const mailboxFolders = sqliteTable("mailbox_folders", {
  id: text("id").default(UUID_V4).primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  folder: text("folder").notNull(),
  uidvalidity: int64("uidvalidity"),
  uidnext: int64("uidnext"),
  highestmodseq: int64("highestmodseq"),
  deltaToken: text("delta_token"),
  /**
   * The folder's `EXISTS`, as the SELECT reported it — the first pull's denominator. No truthful
   * total existed anywhere: this table held cursors only, and the adapter read `mb.exists` off
   * every SELECT and discarded it, so the import progress strip had a numerator (the mirror's row
   * count) and nothing to divide it by — the one number ever shown was a literal multiplier
   * somebody guessed. Remaining is the sum of this column over WATCHED folders minus the mirror
   * count; the ETA is remaining/rate, said as "about", and gone at `initialImportCompletedAt`.
   * Written by every cycle that opens the folder; NULL means "not yet opened under this build" —
   * never zero. A reader writes it exactly like an organizer: counting is a read.
   */
  serverExists: integer("server_exists"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /**
   * WHERE A BUDGETED FIRST SYNC STOPPED — the lowest UID this folder still owed when the pass's
   * byte budget ran out, and the epoch that UID belongs to. At most one row per mailbox carries
   * the pair; NULL is "not where the last pass stopped", which is every other row. The adapter
   * held this in memory, so a restart began again at INBOX and a mailbox whose first folders hold
   * large messages could re-spend the whole budget on them every pass. Two columns and not the
   * row's own `uidvalidity`: the stopped folder's cursor is deliberately not advanced, so that
   * one is last pass's epoch or NULL, never the one the server stated at the stop. DECLARED LAST
   * because they arrive by ALTER: a store built by replaying the journal holds them there.
   */
  budgetStopUid: int64("budget_stop_uid"),
  budgetStopUidvalidity: int64("budget_stop_uidvalidity"),
  // The mailbox's account (mail 0201). Nullable here: NOT NULL is a table rebuild on this store.
  accountId: text("account_id"),
  scanNextUid: int64("scan_next_uid"),
  scanResetAfter: text("scan_reset_after"),
}, (t) => ({
  uq: unique().on(t.mailboxId, t.folder) }));

  /**
   * The folder's `EXISTS`, as the SELECT reported it — the first pull's denominator. No truthful
   * total existed anywhere: this table held cursors only, and the adapter read `mb.exists` off
   * every SELECT and discarded it, so the progress strip had a numerator and nothing to divide it
   * by — the one number shown was a literal multiplier somebody guessed. Remaining is the sum of
   * this column over WATCHED folders minus the mirror count; the ETA is said as "about" and gone
   * at `initialImportCompletedAt`. Written by every cycle that opens the folder; NULL means "not
   * yet opened under this build" — never zero. A reader writes it exactly like an organizer:
   * counting is a read.
   */
export const folderOps = sqliteTable("folder_ops", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  folderId: text("folder_id").notNull().references(() => mailboxFolders.id, { onDelete: "cascade" }),
  op: text("op").notNull(),           // 'create' | 'rename' | 'delete' — CHECK-closed (0074)
  toFolder: text("to_folder"),        // rename target; NULL otherwise — CHECK-paired (0074)
  status: text("status").notNull().default("pending"), // 'pending' | 'failed' — CHECK-closed
  /** Closed refusal code when `status = 'failed'` — a catalogue key, never provider text. */
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ uqFolder: unique().on(t.folderId) }));

/**
 * The junk rescue's desired state (mail 0117) — the server twin's device half. A
 * standalone phone serves `screenerRoutes` through its own local door, so the press records a row
 * here and the engine's sync cycle drains it: the same table, the same pass, one implementation.
 * `uidvalidity` is `int64` for the reason every other epoch here is — it is COMPARED, and a double
 * loses the low bits.
 */
export const junkRescues = sqliteTable("junk_rescues", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  /** `mailboxes.junk_folder` as it stood at the press — the source the move reads. */
  folder: text("folder").notNull(),
  uidvalidity: int64("uidvalidity").notNull(),
  uid: integer("uid").notNull(),
  /** 'pending' | 'refused' — CHECK-closed, and IMMUTABLE: see `CLOSED_SETS`. */
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  /** NULL ⇒ due now. */
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  /** `RECONCILE_REFUSAL_CLASSES` member or NULL — a class, never provider text. */
  lastErrorClass: text("last_error_class"),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  uqLocator: unique("junk_rescues_locator_uq").on(t.mailboxId, t.folder, t.uidvalidity, t.uid),
  // The same CHECK as the server twin, spelled identically — the set is immutable, so it may be
  // on a store that cannot drop one.
  ckStatus: check("junk_rescues_status_closed", sql`${t.status} in ('pending', 'refused')`),
  // The partial due probe is created BY THE MIGRATION, exactly as the server twin's is.
}));

export const messages = sqliteTable("messages", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  messageIdHeader: text("message_id_header"),
  bodyHash: text("body_hash").notNull(),
  dedupKey: text("dedup_key").notNull(),
  subject: text("subject").notNull().default(""),
  fromAddress: text("from_address").notNull().default(""),
  /**
   * The From header's DISPLAY NAME, as the sender wrote it (mail 0057). NULL is both "the header
   * carried no name" and "ingested before the column existed" — deliberately indistinct, because
   * the reader falls back to the address either way. The recipients' names live inside the
   * `to_addresses`/`cc_addresses` jsonb pairs; this is the sender's half, kept as its own column
   * because `from_address` is indexed three ways and the pair is reassembled at the DTO boundary
   * (`materialize.ts`), not stored.
   */
  fromName: text("from_name"),
  date: integer("date", { mode: "timestamp_ms" }),
  nativeLocator: text("native_locator", { mode: "json" }),     // { folder, ref }
  noAi: integer("no_ai", { mode: "boolean" }).notNull().default(false),
  noForward: integer("no_forward", { mode: "boolean" }).notNull().default(false),
  noKb: integer("no_kb", { mode: "boolean" }).notNull().default(false),
  priority: integer("priority", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // ── API display fields + threading (materialized into MessageDTO) ──
  threadId: text("thread_id").references(() => threads.id),
  unread: integer("unread", { mode: "boolean" }).notNull().default(true),
  /**
   * When this message stopped being unread (mail 0047) — STATE, the seen pill; it sorts nothing,
   * and the one read that places a row is `openReadAt`. Written by the same statement that flips
   * {@link unread}: an instant when the flag goes false, NULL when it goes back to true. NULL means
   * "not known". No backfill. No index.
   */
  lastReadAt: integer("last_read_at", { mode: "timestamp_ms" }),
  /**
   * Mail 0065 — when this message left the mirror's living views. Two writers, one meaning: the
   * user DELETED it (it rides to the provider's Trash), or the worker observed it EXPUNGED from
   * every watched folder. Both emit a `change_log` `delete`, so every client tombstones the row.
   * A TIMESTAMP and not a row delete: the row is the message's identity — `dedup_key` recognises
   * the same message if it re-appears, and `change_log`/`message_instances`/threads reference it.
   * The re-appearance path clears this and re-emits the entity — "a LATER create resurrects".
   * Every living-view read excludes `deleted_at IS NOT NULL`; GET-by-id deliberately still
   * answers, for idempotent replay.
   */
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  snippet: text("snippet").notNull().default(""),          // sensitivity-redacted preview (never an OTP)
  toAddresses: text("to_addresses", { mode: "json" }).notNull().default(sql`'[]'`),   // EmailAddress[]
  ccAddresses: text("cc_addresses", { mode: "json" }).notNull().default(sql`'[]'`),   // EmailAddress[]
  hasAttachments: integer("has_attachments", { mode: "boolean" }).notNull().default(false),
  attachmentCount: integer("attachment_count").notNull().default(0),
  sensitivityCategory: text("sensitivity_category"),      // SensitivityResult.category surfaced in the DTO
  /**
   * The offline DKIM verdict for the CLAIMED author — column added by mail 0028, wired later,
   * deliberately: wiring it then needs no DDL and no deploy-ordering exercise. When wired, the
   * union is `aligned | signed_unaligned | unsigned | fail | temperror | unavailable`, computed
   * from `change.raw` plus a DNS TXT lookup of the selector — never from a header anyone wrote.
   * NULL resolves to the PERMISSIVE value, and that is a rule about consent: every row predating
   * the wiring was decided under the old rules, and a missing verdict failing closed would put
   * previously-accepted senders back in the Screener — the one outcome a deploy is rolled back
   * for. No CHECK, on 0023's rule: the vocabulary belongs to the code that computes it.
   */
  authVerdict: text("auth_verdict"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /** The honest arrival (IMAP INTERNALDATE), the pg column's twin — see `schema-mail.ts`.
   *  LAST, where mail 0119's ALTER appends it: the baseline test compares column ORDER. */
  arrivedAt: integer("arrived_at", { mode: "timestamp_ms" }),
  /** The open read, the pg column's twin — see `schema-mail.ts` for the one writer and
   *  the clears. After `arrived_at`, where its migration's ALTER appends it: the baseline test compares column ORDER. */
  openReadAt: integer("open_read_at", { mode: "timestamp_ms" }),
  /** The identity fact (mail 0148), the pg columns' twins — see `schema-mail.ts`. */
  senderCheck: text("sender_check"),
  senderCheckBrand: text("sender_check_brand"),
  /** Which writer gave the fact (mail 0149), the pg column's twin — see `schema-mail.ts`. */
  senderCheckBy: text("sender_check_by"),
  /** Missing on the mail server (mail 0164), the pg column's twin — see `schema-mail.ts`. */
  serverMissingAt: integer("server_missing_at", { mode: "timestamp_ms" }),
  /** Held for want of confirmation (mail 0176), the pg column's twin — see `schema-mail.ts`. */
  unconfirmedHold: integer("unconfirmed_hold", { mode: "boolean" }),
}, (t) => ({
  uqDedup: unique().on(t.mailboxId, t.dedupKey),
  ixThread: index("messages_account_thread_idx").on(t.accountId, t.threadId),
  // ── Mail 0026 — the THREADING key ──
  // `resolveThread` looks a parent up by `WHERE account_id = $1 AND message_id_header = ANY($2)`
  // — the whole of the key, since threading is header-chain-only with no subject fallback.
  // There was no index on this column at all, so every parent lookup was a sequential scan and
  // the backfill over a large mailbox's rows was quadratic. `account_id` LEADS deliberately: a
  // Message-ID is attacker-choosable (anybody can send you mail carrying one), so the account
  // has to be the first key rather than a filter applied to a cross-account result.
  ixMessageIdHeader: index("messages_account_message_id_header_idx").on(t.accountId, t.messageIdHeader),
  ixAccountMailbox: index("messages_account_mailbox_idx").on(t.accountId, t.mailboxId),
  // Mail 0034 — WHO sent it, which nothing could look up. There was no index on `from_address` at
  // all, so every reader — the retro pass, the re-screen's candidate query, `heldRowsForDomain` —
  // was a sequential scan over the account's messages, and the retro pass runs one PER PAGE, per
  // cycle, per owed rule. `lower(from_address)`, not the raw column: every writer and reader of
  // an address in this tree case-folds, so an index on the raw column would be unusable by all of
  // them. `id` is the third column so the pass's `ORDER BY messages.id` keyset page is served by
  // the same index rather than a sort. `account_id` LEADS: a sender address is
  // attacker-choosable, so the account is the first key and never a filter applied to a
  // cross-account result.
  ixFromAddress: index("messages_account_from_addr_idx")
    .on(t.accountId, sql`lower(${t.fromAddress})`, t.id),
  // A SECOND index and not a range scan on the one above, BECAUSE A SUFFIX IS NOT A PREFIX.
  // Addresses at one domain differ in their local part, which sorts first, so they are scattered
  // through `lower(from_address)` rather than adjacent in it; and `like '%@corp.com'` can use no
  // index at all AND matches `evil-corp.com`. FIRST-@ semantics, matching `domainOf` on the
  // client and `heldRowsForDomain` on the server — deliberately not `split_part(…, '@', 2)`,
  // which disagrees on an address holding two `@`. The mail a rule MOVES must be the set the
  // sheet PREVIEWED. Every function here is IMMUTABLE, which is what makes it indexable.
  ixFromDomain: index("messages_account_from_domain_idx").on(
    t.accountId,
    sql`substr(lower(${t.fromAddress}), instr(lower(${t.fromAddress}), '@') + 1)`,
    t.id,
  ),
  ckSenderCheck: check("messages_sender_check_closed", sql`${t.senderCheck} in ('none', 'impersonation')`),
  ckSenderCheckBy: check("messages_sender_check_by_closed", sql`${t.senderCheckBy} in ('ingest', 'backfill')`),
}));

/**
 * DEVICE-ONLY (mail 0154): each message's To and Cc addresses, lowercased, one row per pair — the
 * twin of the server's recipients' key (mail 0154's expression index; since mail 0208 the stored
 * column `messages.recipient_keys` and its GIN, which this store does not carry: `0208.noop`).
 * Written only by the triggers on `messages`; read only by `Dialect.search.recipient`. No foreign
 * key: the delete trigger owns removal, as the full-text tables' triggers do.
 */
export const messageRecipients = sqliteTable("message_recipients", {
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull(),
  address: text("address").notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.messageId, t.address] }),
  ixAccountAddress: index("message_recipients_account_address_idx").on(t.accountId, t.address, t.messageId),
}));

/**
 * Physical identity — every locator one LOGICAL message occupies (mail 0028). `native_locator`
 * names exactly one place, and a message legitimately occupies several: the Sent twin of a
 * self-CC, a list echo, and — the case this table exists for — a SECOND DELIVERY of the same
 * bytes; every other locator was an unknown UID, fetched and declined every cycle. UNIQUE
 * (mailbox, folder, uidvalidity, uid): a UID means nothing outside its epoch. UNIQUE (message_id)
 * WHERE is_primary: one instance mirrors `native_locator`. A row means "this locator is on the
 * server"; absence is the row being gone, written only by the worker consuming the adapter's
 * `deletes` — only the user can make a stored locator disappear.
 */
export const messageInstances = sqliteTable("message_instances", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  messageId: text("message_id").notNull().references(() => messages.id),
  folder: text("folder").notNull(),
  uidvalidity: int64("uidvalidity").notNull(),
  uid: integer("uid").notNull(),
  isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  uqLocator: unique("message_instances_locator_uq").on(t.mailboxId, t.folder, t.uidvalidity, t.uid),
  ixMessage: index("message_instances_message_idx").on(t.messageId),
  // The partial unique on `(message_id) WHERE is_primary` is created BY THE MIGRATION, not here:
  // drizzle's `unique()` has no partial form, and a non-partial unique on `message_id` would
  // refuse the second instance this table exists to hold. A Postgres test asserts that the second
  // instance is accepted while a second PRIMARY is refused, and the catalog diff pins the index
  // the migration created.
}));

/**
 * One message the sync loop could not ingest — durable, content-free, retried by UID. The
 * in-memory ledger moves past a failure; the SENT folder's cursor is a UID WATERMARK, so a
 * skipped UID the watermark crossed is never enumerated again — and `own_copy` mail produces no
 * `messages` row, so nothing else notices: a message the user sent left their view permanently.
 * No subject, sender, Message-ID, bytes or free text: a row is a COORDINATE plus a closed `code`.
 * NEVER granted to the admin console's role: the information is in the row's EXISTENCE, so no
 * projection closes it. The due predicate's version arm makes a deploy carrying a parser fix
 * reach the mail it fixes — self-disarming, once per build.
 */
export const messageFailures = sqliteTable("message_failures", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  folder: text("folder").notNull(),
  uidvalidity: int64("uidvalidity").notNull(),
  uid: integer("uid").notNull(),
  /** `MessageFailureCode`. A CHECK in the migration closes the set — see the file's header. */
  code: text("code").notNull(),
  attempts: integer("attempts").notNull().default(0),
  /** The build that last attempted this UID. `IS DISTINCT FROM` the running one ⇒ due. */
  attemptedVersion: text("attempted_version"),
  firstFailedAt: integer("first_failed_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  lastFailedAt: integer("last_failed_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /** NULL ⇒ no CLOCK-scheduled retry. The version arm still applies. */
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  /** Ingested, or gone from the server, or void under a new epoch. History from here on. */
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
}, (t) => ({
  uqLocator: unique("message_failures_locator_uq").on(t.mailboxId, t.folder, t.uidvalidity, t.uid),
  // The PARTIAL `(mailbox_id, next_attempt_at) WHERE resolved_at IS NULL` retry probe is created BY
  // THE MIGRATION: drizzle's `index()` has no partial form, and a non-partial index would make
  // every cycle walk the whole resolved history of the account.
}));

/**
 * The reconcile backoff pair, on BOTH desired-state tables (mail 0058). When the server refuses
 * one particular mutation, retrying it every cycle costs a round trip forever — and the pending
 * queue is oldest-first under a fixed budget, so immortal rows collect at the HEAD and consume
 * the whole allowance: mail filed a minute ago never reaches the server. The queue must be able
 * to SKIP a row. `attempts` counts refusals; `next_attempt_at` is when to try again — NULL is DUE
 * NOW, what every row is born as and reset to on fresh intent. The row is never dropped: no "gave
 * up" state — a user's move is their state. No error column: what went wrong is free text from
 * someone else's server and belongs in the audit row.
 */
export const folderState = sqliteTable("folder_state", {
  id: text("id").default(UUID_V4).primaryKey(),
  messageId: text("message_id").notNull().references(() => messages.id),
  desiredFolder: text("desired_folder").notNull(),
  observedFolder: text("observed_folder").notNull(),
  lastSetBy: text("last_set_by").notNull(),   // 'us' | 'external'
  reconcileStatus: text("reconcile_status").notNull().default("pending"),
  conflict: integer("conflict", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /** Refusals recorded for this move. See the block above. */
  attempts: integer("attempts").notNull().default(0),
  /** NULL ⇒ due now. See the block above. */
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  // Mail 0097: the class of the last refusal, closed to the same four words as the server.
  lastErrorClass: text("last_error_class"),
  // Mail 0099: the pile a trashed message came from, so an untrash knows where to put it back.
  trashedFrom: text("trashed_from"),
  // Mail 0138: the person put back the Screener's automatic filing; the pass files it never again.
  autoFilingUndoneAt: integer("auto_filing_undone_at", { mode: "timestamp_ms" }),
  // Mail 0141: the auto-apply pass's floor verdict; no device runs that pass.
  // Mail 0145: when a decision about the placement was placed — the stale-press floor's stamp.
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  // Mail 0160: the message's account while the row is outstanding, and since mail 0181 while it is
  // pending, written by the four triggers alone. See the server twin.
  /**
   * The message's account (mail 0201): a row can never hang under another account's letter, and
   * every writer names it. It replaced `outstanding_account_id`, a copy two triggers kept while
   * the row was pending. Nullable here: NOT NULL is a table rebuild on this store.
   */
  accountId: text("account_id"),
  /** Consent source for a placement made through a thread or its generated sender rule. */
  admissionThreadId: text("admission_thread_id"),
  admissionRuleId: text("admission_rule_id"),
}, (t) => ({
  ixOpenAdmissionThread: index("folder_state_open_admission_thread_idx")
    .on(t.accountId, t.admissionThreadId, t.messageId)
    .where(sql`${t.admissionThreadId} is not null and ${t.desiredFolder} = 'INBOX' and ${t.lastSetBy} = 'us' and ${t.decidedAt} is null`),
  ixOpenAdmissionRule: index("folder_state_open_admission_rule_idx")
    .on(t.accountId, t.admissionRuleId, t.messageId)
    .where(sql`${t.admissionRuleId} is not null and ${t.desiredFolder} = 'INBOX' and ${t.lastSetBy} = 'us' and ${t.decidedAt} is null`),
  uqMessage: unique().on(t.messageId),
  // THE DRAIN'S WINDOW, INDEXED (UD-R4-02 / DB-R10-01). Its walk asks `desired_folder IN (…)` and
  // `updated_at >= since` and orders by `(updated_at, message_id)` — the cursor pair. With no
  // covering index the page's construction sorts the whole store's folder state before the LIMIT
  // applies, which is the read that cost the 0.19.0 drain its whole invocation.
  ixDesiredUpdated: index("folder_state_desired_updated_idx")
    .on(t.desiredFolder, t.updatedAt, t.messageId),
  // Mail 0160: the mailbox poll's outstanding filings, by account.
  ixOutstanding: index("folder_state_outstanding_idx")
    .on(t.accountId, t.messageId)
    .where(sql.raw(OUTSTANDING_FILING_WHERE)),
  // Mail 0181: the reconcile poll's pending rows, by account and then in its queue order.
  ixPendingQueue: index("folder_state_pending_queue_idx")
    .on(t.accountId, t.updatedAt, t.messageId)
    .where(sql.raw(`"reconcile_status" = 'pending'`)),
}));

/**
 * Read-state desired state — `folder_state` for the `\Seen` flag (mail 0024): the API may never
 * open IMAP, so a client that marks mail read writes what it WANTS and the worker puts it on the
 * server. The old PATCH wrote `messages.unread` and stopped — the flag never reached the mailbox,
 * and mail read for years came back "New" on first sync. `desired_seen` is what the user asked;
 * `observed_seen` what the server last said (worker-only); `last_set_by` — the reconciler refuses
 * to push a row it did not author, the user-wins rule; `reconcile_status` is DERIVED at every
 * write, so a row cannot claim convergence it does not have. One row per message.
 * `messages.unread` stays the READ model; this is the write intent behind it.
 */
export const flagState = sqliteTable("flag_state", {
  id: text("id").default(UUID_V4).primaryKey(),
  messageId: text("message_id").notNull().references(() => messages.id),
  desiredSeen: integer("desired_seen", { mode: "boolean" }).notNull(),
  observedSeen: integer("observed_seen", { mode: "boolean" }).notNull(),
  lastSetBy: text("last_set_by").notNull(),   // 'us' | 'external'
  reconcileStatus: text("reconcile_status").notNull().default("pending"),
  /** A STORE of ours left and its answer was lost; `observed_seen` is in doubt. */
  conflict: integer("conflict", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /** Refusals recorded for this `\Seen` write — `folder_state`'s pair, same rules. */
  attempts: integer("attempts").notNull().default(0),
  /** NULL ⇒ due now. See the block above `folderState`. */
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  // Mail 0145: when a read-state decision was placed.
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  // Mail 0181: the message's account while the row is pending, written by the two triggers alone.
  // See the server twin.
  /** The message's account (mail 0201): `folder_state.account_id`'s pair. Nullable here: NOT NULL is a table rebuild on this store. */
  accountId: text("account_id"),
}, (t) => ({
  uqMessage: unique().on(t.messageId),
  // Mail 0181: the folder queue's twin.
  ixPendingQueue: index("flag_state_pending_queue_idx")
    .on(t.accountId, t.updatedAt, t.messageId)
    .where(sql.raw(`"reconcile_status" = 'pending'`)),
}));

export const rules = sqliteTable("rules", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  kind: text("kind").notNull(),               // 'sender' | 'domain' | 'header'
  match: text("match").notNull(),
  destination: text("destination").notNull(), // one of the six canonical folders
  priority: integer("priority").notNull().default(0),
  provenance: text("provenance").notNull().default("manual"), // manual | migrated | promoted
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // ── RuleDTO.stats ──
  hits: integer("hits").notNull().default(0),
  lastHitAt: integer("last_hit_at", { mode: "timestamp_ms" }),
  demotions: integer("demotions").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),

  // Mail 0034 — applying a rule to mail that is ALREADY filed. The default: creating a rule
  // applies it to all messages, future and previous. `retro_requested_at` set with
  // `retro_done_at` NULL is the ONE definition of owed work. `retro_done_at` is written LAST
  // (claiming first makes a crash permanent); re-running is safe because the candidate query is
  // the idempotency. `retro_cursor` is the resume point — ACCOUNT-scoped (a rule's scope is the
  // account). Known limit: `messages.id` is a random UUID, monotone only within one run's
  // ordering, so a message ingested after the cursor passed its id is skipped forever —
  // acceptable, since a rule routes new mail at arrival. `retro_moved` is reported, not read.
  // These columns ship to the desktop engine where nothing writes them yet — deliberate
  // (`messages.auth_verdict` landed the same way).
  retroRequestedAt: integer("retro_requested_at", { mode: "timestamp_ms" }),
  retroDoneAt: integer("retro_done_at", { mode: "timestamp_ms" }),
  retroCursor: text("retro_cursor"),
  retroMoved: integer("retro_moved").notNull().default(0),

  // Mail 0050 — a second term on a sender rule: the SUBJECT. One sender sends two kinds of mail
  // (`info@` is the invoice AND the nightly alert), and a sender rule could only file all of it
  // together. NULL is the resting state, "no subject term"; there is no backfill and can never be
  // one: a term invented for an existing rule would NARROW a decision the user made about a whole
  // sender. A CONJUNCTION: `matches` reads it as an extra term, so a present term can only make a
  // rule fire LESS often, and an older engine reading a newer database keeps matching on the
  // sender alone. It changes the ORDER: a subject-carrying rule OUTRANKS a bare rule for the same
  // address — the more specific statement has to win. The CHECK forbids empty and whitespace-only
  // (one representation of "no term"); the 200-char ceiling refuses a haystack as a needle.
  subjectContains: text("subject_contains"),

  // Mail 0052 — the other half of the same requirement: the MESSAGE TEXT. Some senders write the
  // SAME subject on every message and put the distinguishing text in the body; this is the same
  // conjunction one field deeper. Everything the 0050 comment says holds unchanged: NULL is the
  // resting state, no backfill ever, `matches` reads it as an extra term, the CHECK makes NULL
  // the only spelling of "no term". The one new decision is the haystack: the message's canonical
  // PLAIN TEXT — `NormalizedMessage.textBody` on arrival, byte-identical to
  // `message_bodies.text`, which the retro passes read back, so arrival and retro consult the
  // SAME haystack. A body not on disk reads as `""`, which satisfies no term — fail-closed for a
  // narrowing conjunct. Rank: both terms, then subject-only, then body-only, then bare. Same
  // 200-char ceiling.
  bodyContains: text("body_contains"),

  // Mail 0107 — when you pressed to release mail this rule never reached. A narrow
  // licence rather than a flag: `rule-retro` reads it to admit `'external'` rows STILL AT THE
  // GATE, and nowhere else. NULL is the resting state and there is no backfill. LAST, because
  // both stores APPEND an added column and this file's order is read back off
  // `PRAGMA table_info`.
  releaseHeldAt: integer("release_held_at", { mode: "timestamp_ms" }),
  // Mail 0128: when a person made this decision — the automatic unsubscribe pass's licence. LAST.
  personDecidedAt: integer("person_decided_at", { mode: "timestamp_ms" }),
  // Mail 0159: the last reader press the belt settled on this row without writing it; see the pg
  // twin. Written and read by `settleReaderRuleRows` alone. LAST.
  settledPressAt: integer("settled_press_at", { mode: "timestamp_ms" }),
  // Mail 0167: a Rules-page Change's re-filing, its canonical origin and press; see the pg twin. LAST.
  refileFrom: text("refile_from"),
  refileAt: integer("refile_at", { mode: "timestamp_ms" }),
  byOhmail: integer("by_ohmail", { mode: "boolean" }),
  // Mail 0243: the conversation the thread-admission pass let this sender in through; see the pg twin. LAST.
  admittedThreadId: text("admitted_thread_id"),
  // When the current route took effect. Older rows fall back to their last edit.
  routeUpdatedAt: integer("route_updated_at", { mode: "timestamp_ms" }),
}, (t) => ({
  /**
   * The owed-work probe, run once per account per worker cycle. Without it that is a full scan
   * of `rules` on every cycle for every account; partial, so the index holds only the rules that
   * are actually owed — which is zero rows in the steady state.
   */
  ixRetroOwed: index("rules_retro_owed_idx").on(t.accountId)
    .where(sql`${t.retroRequestedAt} is not null and ${t.retroDoneAt} is null`),
  // Mail 0144 — the same key over every row, paused included, as the server twin declares it.
  ixAccountKey: index("rules_account_key_idx").on(t.accountId, ruleMatchKeySql(t.match)),
  ixAdmittedThread: index("rules_account_admitted_thread_idx").on(t.accountId, t.admittedThreadId)
    .where(sql`${t.admittedThreadId} is not null`),
}));

export const contacts = sqliteTable("contacts", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  address: text("address").notNull(),         // lowercased sender address = "known sender"
  // ── Migration 0010: user-editable display name for the reference
  // card (PATCH /contacts/:id { name }). Nullable — a contact begins as a bare
  // address the pipeline recorded; the user may later name it. ──
  name: text("name"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /** Who made the row (mail 0148) — see `schema-mail.ts`. NULL reads as `'person'`. */
  source: text("source"),
}, (t) => ({
  uq: unique().on(t.accountId, t.address) }));

/** The addresses a mailing list posts as (mail 0150) — see `schema-mail.ts`. Brands as JSON text. */
export const listAddresses = sqliteTable("list_addresses", {
  accountId: text("account_id").notNull(),
  address: text("address").notNull(),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  consentedBrands: text("consented_brands", { mode: "json" }).notNull().default(sql`'[]'`),   // string[]
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.address] }) }));

export const auditLog = sqliteTable("audit_log", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  action: text("action").notNull(),
  payload: text("payload", { mode: "json" }),
  inverse: text("inverse", { mode: "json" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixAdmissionThread: index("audit_log_account_action_thread_idx")
    .on(t.accountId, t.action, sql`(${t.payload} ->> 'threadId')`),
  ixAdmissionLetter: index("audit_log_account_action_letter_idx")
    .on(t.accountId, t.action, sql`(${t.payload} ->> 'messageId')`),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Delta change-log. The single mechanism every client-visible
// mutation writes to. Per-account monotonic, gap-free `seq` allocated from a
// counter row locked inside each mutation's transaction.
// ─────────────────────────────────────────────────────────────────────────────

export const accountSyncState = sqliteTable("account_sync_state", {
  accountId: text("account_id").primaryKey(),           // one row per account; the seq source of truth
  nextSeq: int64("next_seq").notNull().default(sql`0`),
  // mail 0122's twin — the retention floor `seqBounds` reads on every resuming /sync. No
  // retention pass runs on a device, so it rests at 0; carried for the reader's arithmetic.
  prunedThroughSeq: int64("pruned_through_seq").notNull().default(sql`0`),
});

export const changeLog = sqliteTable("change_log", {
  accountId: text("account_id").notNull(),
  seq: int64("seq").notNull(),     // assigned via allocateSeq(tx, accountId); PART OF PK
  entityType: text("entity_type").notNull(),            // EntityType (message|thread|routing_decision|approval|…)
  entityId: text("entity_id").notNull(),
  op: text("op").notNull(),                             // create|update|move|delete
  meta: text("meta", { mode: "json" }),                                  // move: {from,to}; else null
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.accountId, t.seq] }),    // covers the `WHERE account_id=$ AND seq>$ ORDER BY seq` scan
  /**
   * THE OHBOX-TIDY USER-WINS PROBE (mail 0043). The backlog re-route pass excludes any message the
   * user has ever moved back INTO the Ohbox — an in-app drag writes exactly this row
   * (`message-service.ts#move`), and it is the only durable record of that intent that survives
   * every prune (the change log never is). Without this partial index that `NOT EXISTS` is a full
   * scan of the account's whole change log PER CANDIDATE, per page, and the failure mode is a
   * worker cycle that quietly stops finishing — the SILENT class `SCHEMA_INDEX_MARKERS` exists for.
   * Partial on `op='move' AND meta->>'to'='INBOX'`, so it holds only the move-to-Ohbox rows.
   */
  ixMoveToInbox: index("change_log_move_to_inbox_idx").on(t.accountId, t.entityId)
    .where(sql`${t.op} = 'move' and ${t.meta} ->> 'to' = 'INBOX'`),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Threads & bodies (bodies in a separate 1:1 table)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The `classid` half of `pg_advisory_xact_lock(int4, int4)`; the second half is
 * `hashtext(account_id)`. Serializes ACCOUNT ERASURE against the THREAD BACKFILL — the only two
 * writers that lock a whole account's `threads`/`messages` in bulk, in OPPOSITE orders: erasure's
 * DELETE order is forced child-before-parent by the FKs, while the backfill locks an unthreaded
 * `messages` row first because there is no `threads` row yet. Interleaved, a genuine lock cycle.
 * Every OTHER thread writer locks `threads` before `messages` and touches only one message or
 * merge group, so none needs this: the risk is a whole-account sweep meeting the one structurally
 * message-first path.
 */
export const ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS = 420_727_017;

/**
 * The `classid` for one account's RULE KEYS: the two doors that create a rule (`POST /rules` on an
 * organizing install, the organizer's `rule.create` apply) and the reader's belt take it before
 * they read the key, so two creates under one key cannot both read "no row" and insert twins.
 */
export const ACCOUNT_RULE_KEY_LOCK_CLASS = 420_727_019;

export const threads = sqliteTable("threads", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  subject: text("subject").notNull().default(""),
  participants: text("participants", { mode: "json" }).notNull().default(sql`'[]'`),  // EmailAddress[]
  lastMessageAt: integer("last_message_at", { mode: "timestamp_ms" }),
  muted: integer("muted", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /**
   * The conversation's ROOT Message-ID — the find-or-create conflict anchor (mail 0026). The
   * leftmost (oldest) entry of the arriving message's `References`, else its `In-Reply-To`, else
   * its own Message-ID. Leftmost, not rightmost, is why out-of-order ingest converges: a 4-deep
   * chain arriving as D, B, A, C derives the root from all four, so all four find one row; keyed
   * on the rightmost they would split one conversation into three threads. Before it, `threads`
   * had no natural key and find-or-create was SELECT-then-INSERT — two mailboxes of one account
   * syncing in parallel both miss and both insert. NULL only for a message with no Message-ID at
   * all, and NULLs are DISTINCT in a unique index, so each is its own singleton.
   */
  rootMessageIdHeader: text("root_message_id_header"),
}, (t) => ({
  ix: index("threads_account_last_message_idx").on(t.accountId, t.lastMessageAt),
  // Declared here to keep the TS schema honest; the index is created by mail 0026 and a test
  // diffs this declaration against the real catalog.
  uqRoot: uniqueIndex("threads_account_root_header_uq").on(t.accountId, t.rootMessageIdHeader),
}));

/** A citation follows its message through conversation moves. The cited letter can arrive later. */
export const messageThreadCitations = sqliteTable("message_thread_citations", {
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  citedId: text("cited_id").notNull(),
  priority: integer("priority").notNull(),
}, (t) => ({
  pk: primaryKey({ name: "message_thread_citations_pk", columns: [t.accountId, t.citedId, t.messageId] }),
  order: uniqueIndex("message_thread_citations_order_uq").on(t.messageId, t.priority),
  length: check("message_thread_citations_length", sql`length(cast(${t.citedId} as blob)) between 1 and 998`),
}));

export const messageBodies = sqliteTable("message_bodies", {
  id: text("id").default(UUID_V4).primaryKey(),
  messageId: text("message_id").notNull().references(() => messages.id),  // 1:1
  text: text("text").notNull().default(""),             // the FULL original body text (no redaction)
  html: text("html"),
  headers: text("headers", { mode: "json" }).notNull().default(sql`'{}'`),
  loadedRemoteContent: integer("loaded_remote_content", { mode: "boolean" }).notNull().default(false),
  /**
   * Mail 0062: why this row holds no content — the storage cap's honest marker. NULL for every
   * ordinarily stored body. `'storage_cap'` means the body left the hosted store because of the
   * cap — almost always an EVICTED husk. The row keeps real `headers` (the organizing passes read
   * them), and the message on the IMAP server is UNTOUCHED. A marker and not "no row": no-row is
   * indistinguishable from "not yet mirrored"; the DTO must say WHY the text is empty; a future
   * restore is an UPDATE with this as its predicate. Repair passes SKIP non-null rows. Mail 0065
   * adds `'junk_filed'` and `'expunged'`, mail 0134 `'too_large'` (ingested from its header
   * block); an already-withheld row keeps its first reason.
   */
  withheldReason: text("withheld_reason"),
  // ── Migration 0008: the body-text lexical index lives HERE
  // (on `message_bodies`, not `messages`), over the full stored `text`. Bodies are stored
  // unredacted (the mailbox on the server holds them in full anyway), so search reaches all of
  // the reader's own mail. DB-generated; the app never writes it. ──
  /** The message's account (mail 0201): `folder_state.account_id`'s pair. Nullable here: NOT NULL is a table rebuild on this store. */
  accountId: text("account_id"),
  /** Whether the account’s consent has been published to its cached mirrors. */
  remoteContentPublished: integer("remote_content_published", { mode: "boolean" }).notNull().default(false),
}, (t) => ({
  uqMessage: unique().on(t.messageId),
  /**
   * THE HUSK-PROVENANCE INDEX (mail 0071). The readers that walk withheld bodies BY REASON — the
   * worker's `junk_filed` convergence pass (`junk-restore.ts` → `listJunkFiledHusks`, once per
   * cycle per mailbox, keyset on `message_id`) and the `storage_cap` restore 0062's comment above
   * names for the future — would otherwise test the marker on every body of the mailbox to find
   * the handful that carry one. PARTIAL on the marker being set, so it holds only the husks and
   * no ordinary body write ever touches it; the reason leads, `message_id` follows so the keyset
   * rides the index order. Its absence is SILENT (`SCHEMA_INDEX_MARKERS` lists it for that).
   */
  ixWithheld: index("message_bodies_withheld_idx").on(t.withheldReason, t.messageId)
    .where(sql`${t.withheldReason} is not null`),
  // ── Mail 0022 — the 256 KiB ceiling on one stored html body ──
  // The tripwire for a storage outage, where mailparser's default `cid:` →
  // `data:…;base64,…` rewriting put hundreds of megabytes of ATTACHMENT bytes in this column and
  // filled the database. Three lines defend it and this is the last: `mime.ts` (`keepCidLinks: true`)
  // stops us manufacturing the bloat, `html-storage.ts` strips what a sender authored and caps
  // the rest, and this makes a regression in either LOUD. Declared here so the ORM's view of
  // the table matches the journal; `0022_message_body_html_cap.sql` carries the full argument.
  ckHtmlCap: check("message_bodies_html_cap", sql`octet_length(${t.html}) <= 262144`),
}));

/**
 * Mail 0062: per-account stored-body bytes — the storage cap's ledger. One row per account:
 * `octet_length(text) + octet_length(html)` over `message_bodies`, maintained in the SAME
 * transaction as every body write (ingest, the repair passes, erasure), so the number can never
 * describe a state the table is not in. What does NOT count: `headers` (still written at cap —
 * undeclinable bytes would grow with no remedy), snippets, drafts, attachment metadata, staging —
 * the user-facing sentence is "mail body storage", never "storage". A maintained counter, not an
 * aggregate: the sum has no index over the largest table. Lock order (pinned by a pg test): the
 * `account_storage` row is written BEFORE the first `recordChange` in any transaction.
 */
export const accountStorage = sqliteTable("account_storage", {
  accountId: text("account_id").primaryKey(),
  // bigint: a mailbox measured in bytes outruns int4 at 2 GiB, which is an ordinary mailbox.
  bytes: integer("bytes").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // ── Mail 0166: the counter's facts — the pg columns' twins; the month is 'YYYY-MM-01' text. ──
  recountedAt: integer("recounted_at", { mode: "timestamp_ms" }),
  recountDrift: integer("recount_drift"),
  huskedForSpace: integer("husked_for_space").notNull().default(0),
  firstHuskedAt: integer("first_husked_at", { mode: "timestamp_ms" }),
  lastHuskedAt: integer("last_husked_at", { mode: "timestamp_ms" }),
  keptFrom: text("kept_from"),
  withheldOnArrival: integer("withheld_on_arrival").notNull().default(0),
  blockedAtCap: integer("blocked_at_cap"),
}, (t) => ({
  // Declared here so the ORM's view matches the journal; created by mail 0062, which carries
  // the argument. The floor of last resort: no app-side decrement (the repair passes' clamped
  // deltas) can COMMIT a negative byte count.
  ckBytesNonNegative: check("account_storage_bytes_nonneg", sql`${t.bytes} >= 0`),
  ckHuskedNonNegative: check("account_storage_husked_nonneg", sql`${t.huskedForSpace} >= 0`),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Routing / approvals / triage. Delta-visible entity tables that
// SyncService re-materializes at read time.
// ─────────────────────────────────────────────────────────────────────────────

export const routingDecisions = sqliteTable("routing_decisions", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id),
  inputProvenance: text("input_provenance").notNull(),  // 'rule'|'header'|'screener'|'ai'
  matchedRuleId: text("matched_rule_id"),
  destination: text("destination").notNull(),           // a Destination
  confidence: real("confidence"),        // 0..1 (AI) or null (deterministic)
  rationale: text("rationale"),
  spam: integer("spam", { mode: "boolean" }).notNull().default(false),
  status: text("status").notNull(),                     // auto_applied|pending_approval|approved|rejected
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // A refused act on this stored suggestion, when and why. See the server twin.
  actRefusedAt: integer("act_refused_at", { mode: "timestamp_ms" }),
  actRefusal: text("act_refusal"),
  // Mail 0156: the fact that capped a stored suggestion, or `none`. See the server twin. LAST.
  senderReason: text("sender_reason"),
  screenerTopic: text("screener_topic"),
}, (t) => ({
  ix: index("routing_decisions_account_message_idx").on(t.accountId, t.messageId),
  ckActRefusal: check("routing_decisions_act_refusal_closed",
    sql`${t.actRefusal} in ('account_erased', 'not_organizer', 'mailbox_removed', 'store_fault')`),
}));

export const approvals = sqliteTable("approvals", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  kind: text("kind").notNull(),                         // 'routing' (current); draft_send / workflow_action (later kinds)
  messageId: text("message_id"),
  routingDecisionId: text("routing_decision_id"),
  action: text("action").notNull(),
  summary: text("summary").notNull().default(""),
  payload: text("payload", { mode: "json" }),                            // executable payload
  confidence: real("confidence"),
  status: text("status").notNull().default("pending"),  // pending|approved|rejected|expired
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ix: index("approvals_account_status_idx").on(t.accountId, t.status),
  // Mail 0136, as the server twin declares it.
  ixAccountMessage: index("approvals_account_message_idx").on(t.accountId, t.messageId)
    .where(sql`${t.messageId} is not null`),
}));

export const messageStates = sqliteTable("message_states", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id),
  // none|reply_later|set_aside|bubbled_up|muted|resurfaced. `resurfaced` is NOT a bottom pile —
  // it pins the row at the top of the Ohbox, and it is written both by the worker's bubble-up
  // pass when a schedule comes due and directly by "Resurface now". Free text, no CHECK: the
  // closed set lives in `services/src/dto/types.ts#TriageState`.
  state: text("state").notNull().default("none"),
  // Set for state='bubbled_up' and NULL for every other state, including 'resurfaced' — the
  // worker's due-scan selects on this column, so a date left on a resurfaced row is a second
  // flip waiting to happen.
  bubbleUpAt: integer("bubble_up_at", { mode: "timestamp_ms" }),
  setAt: integer("set_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // Mail 0145: when a triage decision was placed.
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
}, (t) => ({
  uqMessage: unique().on(t.messageId),
  ix: index("message_states_account_state_idx").on(t.accountId, t.state),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Graduation seam. Written by LearningService, READ by the
// pipeline via RoutingPort.isGraduated. A table-level seam — no code cycle.
// Counters are advanced with SQL expressions; the `graduated`
// flip is computed/guarded in SQL, never app-side read-modify-write.
// ─────────────────────────────────────────────────────────────────────────────

export const graduations = sqliteTable("graduations", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  patternKey: text("pattern_key").notNull(),       // e.g. "sender:a@b.com→INBOX" | "domain:b.com→Feed"
  action: text("action").notNull().default("route"),
  positives: integer("positives").notNull().default(0),
  negatives: integer("negatives").notNull().default(0),
  graduated: integer("graduated", { mode: "boolean" }).notNull().default(false),
  graduatedAt: integer("graduated_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ uq: unique().on(t.accountId, t.patternKey, t.action) }));

// ─────────────────────────────────────────────────────────────────────────────
// Learning signals. Every learning-relevant action
// (screener yes/no, approval approve/reject, adopted external move) is captured
// here EXACTLY once, deduped by `triggeringActionId`. The UNIQUE
// (accountId, triggeringActionId) + ON CONFLICT DO NOTHING is the dedup gate:
// a graduation counter is advanced only when a signal is NEWLY inserted, so a
// replayed action never double-counts.
// ─────────────────────────────────────────────────────────────────────────────

export const learningSignals = sqliteTable("learning_signals", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  triggeringActionId: text("triggering_action_id").notNull(),  // "screener:<id>" | "approval:<id>" | "move:<msgId>:<seq>"
  kind: text("kind").notNull(),                                // 'screener'|'approval'|'override'|'external_move'
  senderAddress: text("sender_address"),
  senderDomain: text("sender_domain"),
  destination: text("destination"),                            // a Destination
  label: text("label").notNull(),                              // 'positive'|'negative'
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  uqAction: unique().on(t.accountId, t.triggeringActionId),    // deduped by triggering-action id
}));

// ─────────────────────────────────────────────────────────────────────────────
// Accounts & auth / 2FA. Envelope-encrypted TOTP
// secrets, scrypt password hashes, single-use WebAuthn challenges /
// login tokens / OAuth codes / recovery codes, refresh-token families for reuse
// detection, and an auth-throttle/lockout store. None of these tables are
// client-visible `/sync` entities — auth is additive and orthogonal to the
// change-log seam.
// ─────────────────────────────────────────────────────────────────────────────

export const accounts = sqliteTable("accounts", {
  id: text("id").default(UUID_V4).primaryKey(),
  name: text("name").notNull().default(""),
  /**
   * THE AI OFF SWITCH (migration 0022). `false` ⇒ this account spends nothing on AI and
   * calls no model, ever — read by `spendState()` in `ai-gate.ts`, which is the one seam all
   * five AI call sites pass through, so the switch is honoured server-side rather than by any
   * client remembering to ask.
   *
   * Defaults `true`: the switch changes nothing until somebody turns it off. Turning it off is
   * not a plan change — the account keeps its credits and its price, they simply go unspent,
   * and every message is still filed by the deterministic rules.
   */
  aiEnabled: integer("ai_enabled", { mode: "boolean" }).notNull().default(true),
  /**
   * When the AI question was ANSWERED for this account, or NULL for "nobody has been asked"
   * (migration 0084). `accounts.ai_enabled` says whether AI is ON; it cannot say whether anybody
   * was ASKED, because its resting value is `true` and a resting value is indistinguishable from
   * an answer. Onboarding needs both facts — "answered no" and "never asked" select opposite
   * screens — and one boolean cannot carry two independent facts. The measured cost: a fresh
   * hosted account reported `on`, so the AI question was never asked at all, on an account whose
   * AI was already spending its credits. READ AS `IS NOT NULL`, never as a deadline: a skewed
   * clock must not turn it into a different answer.
   */
  aiAnsweredAt: integer("ai_answered_at", { mode: "timestamp_ms" }),
  /**
   * The erasure fence (migration 0079). NULL for every live account; the instant of the account's
   * Art. 17 erasure otherwise — stamped FIRST inside `deleteAccount`'s transaction, with
   * `coalesce` so a retried erasure keeps the first stamp. This row SURVIVES erasure by design
   * (the pseudonymous billing subject), so nothing structural refuses a late writer: without this
   * column, a consent PATCH in flight across the erasure could recreate settings rows a
   * millisecond after the catalog sweep counted zero. Every settings writer opens its transaction
   * by reading this row `FOR SHARE` and refusing on a stamp; the stamp-first order means
   * whichever side wins the row lock, zero rows survive.
   */
  erasedAt: integer("erased_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  erasureProgress: text("erasure_progress", { mode: "json" }),
});

export const users = sqliteTable("users", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  email: text("email").notNull(),                 // lowercased at write
  displayName: text("display_name").notNull().default(""),
  /**
   * When this address was proven real and owned by this account (migration 0023). NULL means
   * unproven; both writers `COALESCE`, so verification is monotonic. `AuthService.register`
   * writes it on the INVITE path — the invite is email-BOUND and was mailed to that address, so
   * consuming it inside the account-creating transaction IS the proof (the unbound bootstrap
   * codes are not covered). `AuthService.verifyEmail` writes it on a token mailed to the address
   * PLUS the account password — both halves required. A timestamp, not a boolean: the column
   * answers "how long has this account been able to spend money". Read by `resolveSession`;
   * enforced by `withVerifiedEmail` on checkout and `POST /mailboxes`.
   */
  emailVerifiedAt: integer("email_verified_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  uqEmail: unique().on(t.accountId, t.email),
  /**
   * The login identity, and the only constraint that actually enforces it (migration 0021).
   * `uqEmail` above cannot: `register` inserts a fresh `accounts` row before the `users` row, so
   * no two registrations ever share an `account_id` and the composite is satisfied whatever the
   * address. Before this index the sole guard was an unlocked SELECT-then-INSERT, which two
   * concurrent registrations for one address both pass; `login` then does `where email = $1 limit
   * 1` with no ORDER BY, so the password opens an arbitrary one of the two accounts. Unique, and
   * it REPLACES the old non-unique single-column index, which could only cost writes.
   */
  uqEmailGlobal: uniqueIndex("users_email_unique_idx").on(t.email),
}));

export const devices = sqliteTable("devices", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  userId: text("user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(),                    // 'web' | 'macos'
  label: text("label").notNull().default(""),
  ip: text("ip").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // mail 0064 — when this device's `/sync` read last reached the horizon (`hasMore: false`).
  // NULL = never completed a drain. Stamped by the API's sync route alone, throttled in the
  // statement; the `device_sync_stale` alert reads it. Never projected into a DTO.
  lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }),
  // mail 0209 — the device whose session handed this one its sign-in; see the Postgres twin.
  handedOffFrom: text("handed_off_from"),
  // mail 0212 — when a person took this device back in Devices; see the Postgres twin.
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
}, (t) => ({
  ixUser: index("devices_user_idx").on(t.userId) }));

export const sessions = sqliteTable("sessions", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  userId: text("user_id").notNull().references(() => users.id),
  deviceId: text("device_id").references(() => devices.id),
  familyId: text("family_id").notNull(),           // refresh-token family (reuse detection)
  accessTokenHash: text("access_token_hash"),
  // Privilege scope: 'full' = a completed two-factor login.
  // 'enrollment' = the short-lived password-only session minted at register (or at
  // a re-entry login by a user with ZERO enrolled 2FA methods). It reaches only the
  // `enrollmentOk` routes and is REVOKED the moment a first factor is enrolled.
  // CHECK-constrained to those two values so an unknown scope cannot exist.
  scope: text("scope").default("full").notNull(),
  accessExpiresAt: integer("access_expires_at", { mode: "timestamp_ms" }).notNull(),
  refreshExpiresAt: integer("refresh_expires_at", { mode: "timestamp_ms" }).notNull(),
  lastTwofaAt: integer("last_twofa_at", { mode: "timestamp_ms" }),   // step-up 5-min window
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // mail 0070 — when this session's `/sync` read last reached the horizon (the empty tail).
  // NULL = never completed a drain. The per-SESSION twin of `devices.last_synced_at` (0064):
  // a deviceless install (the browser-door desktop, a plain web tab) has no device row, so
  // this is the only place its convergence can be recorded. Stamped by the API's sync route
  // alone, throttled in the statement; the `session_sync_stale` alert reads it beside
  // `last_seen_at` (still requesting + not converging = a wedged mirror). Never in a DTO.
  lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }),
}, (t) => ({
  ixUser: index("sessions_user_idx").on(t.userId),
  ixFamily: index("sessions_family_idx").on(t.familyId),
  // mail 0080 — THE AUTHENTICATION LOOKUP. `resolveSession` matches on this column on every
  // authenticated request and had no index to match it with: production answered `Seq Scan on
  // sessions` for the real query, over a table that only grows (sessions are marked revoked,
  // never physically reaped) and whose growth any signed-in caller can drive.
  ixAccessToken: index("sessions_access_token_hash_idx").on(t.accessTokenHash),
}));

/**
 * Refresh tokens (mail 0060 — moved from the Cloud half): the rotating-refresh history per
 * session family. A presented token already `consumedAt` is reuse, and the whole family is
 * revoked (`session-lifecycle.ts`). MAIL-half, not by analogy: QR pairing signs a remote device
 * into the desktop-as-host tier, and that device's bearer pair rotates against the store that
 * serves it — the desktop arm runs the mail journal only. What stays private is the identity
 * CEREMONY; a refresh row proves nothing about identity — it is a digest of a credential this
 * same database minted. The hosted database already has this table from cloud 0000; mail 0060
 * creates it guarded, so either journal order converges on one catalog object.
 */
export const refreshTokens = sqliteTable("refresh_tokens", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  userId: text("user_id").notNull().references(() => users.id),
  sessionId: text("session_id").notNull().references(() => sessions.id),
  familyId: text("family_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /**
   * mail 0112 — WHICH ATTEMPT consumed this token (sha256 of the client's id), or NULL where the
   * presentation named none. When a rotation's response is LOST the client still holds the old
   * token, and its retry is byte-identical to a replayed theft; this tells them apart. The SAME
   * id, while this token's own `expires_at` stands, is that client finishing its own rotation;
   * any other presentation — and any chain that moved on under another attempt — is still reuse
   * and still sweeps. Hashed for the token's reason: a client-chosen string never sits at rest
   * here. It grants nothing alone.
   */
  consumedByAttempt: text("consumed_by_attempt"),
}, (t) => ({
  uqToken: unique().on(t.tokenHash),
  ixFamily: index("refresh_tokens_family_idx").on(t.familyId),
  ixSession: index("refresh_tokens_session_idx").on(t.sessionId),
}));

/**
 * Pairing tokens (mail 0059) — the consumable credential behind every pairing ceremony: the
 * standalone server's first-account setup token, a family invite, QR device pairing. MAIL-half: a
 * pairing token is redeemed against the server that will serve the resulting session, and the
 * desktop-as-host arm runs the mail journal only. Not part of the identity ceremony: its whole
 * authority is its own entropy, single-use + TTL. `tokenHash` is sha256 of a ≥128-bit random
 * returned ONCE at mint; redeem is one atomic guarded `UPDATE … RETURNING`, so the row lock
 * decides a race and a token can only be spent as the grant it was minted with. `createdByUserId`
 * is NULL for exactly one mint — the first-boot setup token — and REQUIRED for `device-pair`.
 */
export const pairingTokens = sqliteTable("pairing_tokens", {
  id: text("id").default(UUID_V4).primaryKey(),
  createdByUserId: text("created_by_user_id").references(() => users.id),
  grant: text("grant").notNull(),                  // 'invite' | 'device-pair' | 'app-handoff' (CHECK in 0059, 0209)
  tokenHash: text("token_hash").notNull(),         // sha256(raw); the raw value is never at rest
  label: text("label").notNull().default(""),      // device-pair: becomes the device row's label
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /**
   * The creator's account (mail 0201); NULL exactly when there is no creator (the first setup
   * token), which a CHECK holds on a server.
   */
  accountId: text("account_id"),
  /** mail 0209 — an `app-handoff` code's binding; see the Postgres twin. */
  challengeHash: text("challenge_hash"),
  handoffFromDeviceId: text("handoff_from_device_id"),
}, (t) => ({
  uqToken: unique().on(t.tokenHash),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Migration 0006 — HTTP API foundation (additive).
//
// `idempotency_keys` — the atomic idempotency store. The response DTO is
// materialized and this row inserted in the SAME mutation tx, so a
// commit-then-crash can never re-execute the handler: the stored response +
// `seq` are replayed verbatim. PK(account_id, key) is the per-account dedup gate.
// ─────────────────────────────────────────────────────────────────────────────

export const idempotencyKeys = sqliteTable("idempotency_keys", {
  accountId: text("account_id").notNull(),
  key: text("key").notNull(),
  requestHash: text("request_hash").notNull(),          // sha256(method\npath\nrawBody) hex
  responseStatus: integer("response_status").notNull(),
  responseJson: text("response_json", { mode: "json" }).notNull(),       // the stored response body, replayed verbatim
  seq: integer("seq"),               // change_log seq to re-emit as X-Sync-Seq (null if none)
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),   // created_at + 24h (lazy cleanup)
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /** When an erasure replaced this row's content — see the server schema's header (0111). */
  erasedAt: integer("erased_at", { mode: "timestamp_ms" }),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.key] }) }));

// ─────────────────────────────────────────────────────────────────────────────
// Migration 0009 — the spy-pixel / tracker blocker's audit trail. One
// row per detected remote-content spy attempt ("who tried to spy on you"):
// the image proxy (GET /img) fetches remote images SERVER-SIDE (hiding the reader's
// IP) and, when the fetched bytes are a 1×1 pixel OR the url/host matches a known
// tracker, records the attempt here. Additive, append-only, account-scoped; NOT a
// `/sync` entity (no change_log wiring) — clients read it via the tracker-events
// feed. `trackerHost`/`url` are nullable (a beacon may carry no resolvable host).
// ─────────────────────────────────────────────────────────────────────────────
export const trackerEvents = sqliteTable("tracker_events", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id),
  kind: text("kind").notNull(),                    // 'pixel'|'remote_image'|'read_receipt'
  trackerHost: text("tracker_host"),               // who tried to spy (nullable)
  url: text("url"),                                 // the original remote url (nullable)
  detectedAt: integer("detected_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixMessage: index("tracker_events_account_message_idx").on(t.accountId, t.messageId),
  ixDetected: index("tracker_events_account_detected_idx").on(t.accountId, t.detectedAt),
}));

// Migration 0010 — reference and compose niceties. Five additive, account-scoped tables served
// purely over REST (no `change_log`/`EntityType` growth — the mailbox/tracker precedent): clients
// refetch rather than sync. `contact_notes`/`thread_notes` are the free-text notes pinned to a
// contact card or a thread (PATCH/DELETE `/notes/:id` resolves an id in either table,
// account-scoped). `snippets` is the compose-time canned-text library. `notify_rules` opts
// specific senders/threads back INTO notifications (off by default). `away_responders` is the
// single per-account autoresponder row (UNIQUE(account_id) means PUT upserts it).

export const contactNotes = sqliteTable("contact_notes", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  contactId: text("contact_id").notNull().references(() => contacts.id),
  body: text("body").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ ix: index("contact_notes_account_contact_idx").on(t.accountId, t.contactId) }));

export const threadNotes = sqliteTable("thread_notes", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  threadId: text("thread_id").notNull().references(() => threads.id),
  body: text("body").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ ix: index("thread_notes_account_thread_idx").on(t.accountId, t.threadId) }));

export const snippets = sqliteTable("snippets", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  shortcut: text("shortcut"),                  // optional typeahead trigger (nullable)
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ ix: index("snippets_account_idx").on(t.accountId) }));

export const notifyRules = sqliteTable("notify_rules", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  target: text("target").notNull(),            // the sender/domain/keyword/thread spec to notify on
  kind: text("kind").notNull().default("sender"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ ix: index("notify_rules_account_idx").on(t.accountId) }));

export const awayResponders = sqliteTable("away_responders", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  subject: text("subject"),
  body: text("body"),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }),
  endsAt: integer("ends_at", { mode: "timestamp_ms" }),
  /**
   * Who gets an automatic reply — `'screened_in'` (default) or `'everyone'` (mail 0051).
   * `screened_in` means only a sender the account has already let past the Screener: a message
   * still HELD gets no reply. That is the default because the Screener is a consent gate in both
   * directions — an away reply tells a stranger somebody is travelling and that the address is
   * live and read by a person. `everyone` is the explicit opposite choice. NOT NULL with a
   * default rather than nullable: this is not an on/off — an absent value would have to mean one
   * of the two members, and a reader guessing differently from the writer would widen an audience
   * nobody widened. The CHECK lives in the migration.
   */
  audience: text("audience").notNull().default("screened_in"),
  /**
   * How often one person may be answered — `'per_day'` by default (mail 0087). `always`: every
   * message. `per_message`: once, until the responder's TEXT changes — keyed by
   * `awayTextHash(body)`, not the row's `updated_at`: a save is not an edit, and keying on the
   * row made switching off and on re-answer everybody. `per_day` (default): one reply per person
   * per 24 h. `per_week`: one per 7 days. NOT NULL with a default: there is no "off" reading of
   * an absent value, and a reader guessing `always` where the writer meant `per_week` would
   * answer a correspondent seven times. The DEFAULT is the middle of the range: `always` is a
   * choice somebody makes, never one they inherit.
   */
  throttle: text("throttle").notNull().default("per_day"),
  /**
   * When the responder was last turned ON — the episode floor's first half. The floor used to be
   * `updated_at`, which every save moved: somebody who fixed a typo mid-trip pushed the floor
   * past mail that had already arrived, and every correspondent behind it was never answered at
   * all. `enabled_at` moves only on the OFF to ON transition (`nextEnabledAt`, one
   * implementation, used by `put` and the profile import), so an edit while away leaves the floor
   * where it was and the backlog inside the window stays answerable. Nullable: a never-enabled
   * responder has no such instant, and the pass reads NULL as "not live". Backfilled to
   * `updated_at` for rows already enabled when 0087 ran — the closest true statement available.
   */
  enabledAt: integer("enabled_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  /* Mail 0096/0101: a text[] on the server, a JSON array of strings here — the ruling for this
     landing. The closed set lives in the migration on both stores (the server CHECKs it with
     `<@`); nothing here reads a pile the phone writes, because the phone writes none today. */
  piles: text("piles", { mode: "json" }).notNull().default(sql`'["INBOX"]'`),
  /* When the away pass last WALKED this responder — the rotation stamp, written on the accounts
     one invocation actually entered. The probe orders by it first, so a served page sorts last
     and the responders behind it come up next; 0 means never walked. NOT `updated_at`, which is
     the away episode key. See the Postgres twin for the whole argument. */
  lastConsideredAt: integer("last_considered_at", { mode: "timestamp_ms" })
    .notNull().default(new Date(0)),
}, (t) => ({ uqAccount: unique().on(t.accountId) }));   // one row per account ⇒ PUT upserts

/**
 * The away reply ledger (mail 0087) — one row per DECIDED candidate, not only the sends: a
 * suppression nobody can attribute is indistinguishable from a pass that never ran — `outcome` +
 * `reason` is the durable answer; a held candidate that wrote nothing stayed a candidate forever,
 * pinning the oldest page of every cycle — a ledger row takes each decided row out of the
 * candidate set, so the window shrinks; and `UNIQUE (account_id, message_id)` is the structural
 * half of at-most-once — two runners race the INSERT, one gets a row. Written BEFORE the send:
 * `pending` commits with the throttle reservation, and the finalize is a compare-and-swap on the
 * row's own `id` and `outcome='pending'`. `message_id` is nullable (0118 SETs it NULL); `sender` stays.
 */
export const awayReplies = sqliteTable("away_replies", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  /** The mailbox the message ARRIVED in — the identity the reply is sent from. */
  mailboxId: text("mailbox_id").notNull(),
  /**
   * The message that triggered it — PROVENANCE, nullable like its Postgres twin so the two stay
   * ONE schema. The sqlite STORE keeps NOT NULL, because SQLite has no `DROP NOT NULL` and a
   * table rebuild is what the sqlite 0118 refuses; nothing can violate it there, measured: this
   * store has no keys to null it, `away_replies` is not a synced entity so no mirrored row
   * carries one, and both writers supply the id.
   */
  messageId: text("message_id"),
  /** The lowercased envelope author. Never a display name. */
  sender: text("sender").notNull(),
  /**
   * What was decided; the CHECK (a closed five-member enum) lives in the migration. `pending` —
   * reserved, not yet sent; terminal only in the crash case, never retried, and DELETED when the
   * lease refuses at the dial, which sent nothing. `sent` — SMTP accepted it. `unverified` —
   * SMTP threw: the delivery is AMBIGUOUS (it may have reached the server), so the claim is KEPT
   * and no second copy is ever offered; the interactive send path answers the same ambiguity the
   * same way. `throttled` — the per-sender reservation refused:
   * this person was answered recently enough. `suppressed` — an eligibility guard held; `reason`
   * names which.
   */
  outcome: text("outcome").notNull(),
  /** The suppression member, or the throttle setting that refused. Null for `sent`/`pending`. */
  reason: text("reason"),
  /**
   * The responder text this decision was made against — `awayTextHash(body)`. Stored on the
   * DECISION and not only on the sender state so that "why was this throttled" is answerable from
   * the ledger alone, without reconstructing what the responder said at the time.
   */
  textHash: text("text_hash"),
  /** The minted `<uuid@domain>` of the reply, so a Sent-folder copy is attributable. */
  mintedMessageId: text("minted_message_id"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
}, (t) => ({
  // THE RESERVATION. Not an index for speed — the ON CONFLICT target that makes "one automatic
  // reply per message" structural. Named explicitly because the migration creates it by name.
  uqMessage: uniqueIndex("away_replies_message_uq").on(t.accountId, t.messageId),
  // The "why was this person not answered" read, and the throttle's own diagnostic.
  ixSender: index("away_replies_sender_idx").on(t.accountId, t.sender, t.decidedAt),
}));

/**
 * The per-sender throttle state (mail 0087) — one row per correspondent, and its `ON CONFLICT DO
 * UPDATE … WHERE` IS the throttle. A query over the ledger would be a READ: two runners can both
 * read "no" before either writes, and the correspondent gets two replies; serialising needs a row
 * to lock, and a row that does not exist cannot be locked. An upsert against a PRIMARY KEY has no
 * such gap: the two arms are one statement, the key serialises them, and the `WHERE` decides —
 * zero rows returned means the throttle refused, a decision, not a race. Not per-mailbox: the
 * throttle is a promise to a PERSON. Not shared across installs: a handover mid-window may cost
 * one duplicate per sender — filed rather than defended.
 */
export const awaySenderState = sqliteTable("away_sender_state", {
  accountId: text("account_id").notNull(),
  /** The lowercased envelope author. Half of the primary key, and the throttle's subject. */
  sender: text("sender").notNull(),
  /** When this person was last answered. NOT NULL: a row exists only because a reply was reserved. */
  lastRepliedAt: integer("last_replied_at", { mode: "timestamp_ms" }).notNull(),
  /** The `awayTextHash` of what they were told — what `per_message` compares against. */
  lastTextHash: text("last_text_hash").notNull(),
  // Mail 0096: the instant a reply came back undeliverable.
  undeliverableAt: integer("undeliverable_at", { mode: "timestamp_ms" }),
}, (t) => ({
  // THE SERIALISER. The upsert's conflict target, so it is the primary key rather than a unique
  // index beside one: there is no other identity for this row.
  pk: primaryKey({ columns: [t.accountId, t.sender] }),
}));

/**
 * A decision made where the mailbox is READ, waiting for the install that ORGANIZES it (0.14.1).
 * The row is not the record: the IMAP mailbox is the only medium two installs share, so the thing
 * an organizer acts on is a message the reader appends to `ohmail/_meta` — this table is the
 * READER'S OWN BOOKKEEPING. Four states: `pending` (not yet appended), `sent` (in the mailbox),
 * `applied` (the organizer took it), `expired` (still there 24 h later — the sender returns to
 * the queue with a sentence saying so). Only the READER advances them, by LOOKING at the folder —
 * never by hearing from the organizer, which would need a channel neither side has. NO foreign
 * keys: the record must outlive the message and the mailbox row; erasure deletes by `account_id`.
 */
export const organizerRequests = sqliteTable("organizer_requests", {
  /** Also the `X-Ohmail-Request-Id` of the appended record — the two identities are one. */
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  /** The mailbox the decision is about. NO foreign key — see the header. */
  mailboxId: text("mailbox_id").notNull(),
  /**
   * WHICH APPLIER RUNS on the organizer side. Closed by `organizer_requests_kind_closed`, for the
   * reason every closed set in this file is closed: an unhandled member is resolved by whichever
   * branch the drain falls through to, and here that branch moves somebody's mail.
   */
  kind: text("kind").notNull(),
  /**
   * THE DECISION ITSELF, and it is UNTRUSTED INPUT on the organizer's side of the handover — it
   * arrives through an RFC822 header written by another install. It is validated by the same
   * function the organizer's own door validates with, before anything is applied, and bounded at
   * the write site.
   */
  payload: text("payload", { mode: "json" }).notNull(),
  /**
   * WHEN THE PERSON DECIDED, by the deciding door's clock. The drain applies in this order, so two
   * doors deciding one sender within one cycle land in the order the human made them rather than
   * in the order the IMAP server happens to list them.
   */
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }).notNull(),
  /** One of the FIVE states. Closed by `organizer_requests_state_closed`. */
  state: text("state").notNull().default("pending"),
  /** When it was appended to the mailbox. NULL while `pending`. */
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  /** When it became `applied`, `refused` or `expired`. NULL before that. */
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  /**
   * What the organizer said NO to, carried back on its ack record and shown to the person (mail
   * 0090). NULL in every state but `refused`. It exists because the four states could not tell a
   * person the one thing they need after pressing: a reader inferred `applied` from the record's
   * ABSENCE from the folder, and a record the organizer REFUSED and expunged is absent in exactly
   * the same way — the two mean opposite things, so absence stopped being evidence and an ack
   * carries the outcome. A CLOSED vocabulary this install defines, not free text and not a
   * stranger's: chosen by the drain from `RequestRefusal`, travelling through a header the same
   * drain writes — never a sentence a payload supplied.
   */
  refusedReason: text("refused_reason"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  // THE DRAIN'S OWN READ — "what of mine is still outstanding on this mailbox", once per cycle.
  // Without it that is a sequential scan of every request the install has ever made, per mailbox,
  // per cycle: no query is wrong and every test stays green, which is why the index census lists
  // it rather than trusting the shape.
  ixMailboxState: index("organizer_requests_mailbox_state_idx").on(t.mailboxId, t.state),
  // THE SCREENER LIST'S OWN READ (mail 0090). `listOutstandingForAccount` runs on every
  // `GET /screener` and asks by ACCOUNT, so the index above does not serve it — a different
  // leading column is a different index, and the miss is invisible to every test.
  ixAccountState: index("organizer_requests_account_state_idx").on(t.accountId, t.state),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Migration 0011 — attachment METADATA only. The BLOB bytes are NEVER
// stored server-side: this table holds filename/contentType/size
// + the IMAP `part_id` the on-demand fetch uses, and the bytes are streamed live
// from IMAP (`GET /attachments/:id`). Rows are written in the SAME transaction as
// their `messages` row at ingest (atomic — no orphan attachment without its
// message). `inline` marks a `related` (cid:) embedded image vs a real file.
// ─────────────────────────────────────────────────────────────────────────────
export const attachments = sqliteTable("attachments", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id),
  filename: text("filename"),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  partId: text("part_id"),                                  // IMAP MIME body-part number (on-demand fetch key)
  contentId: text("content_id"),                            // for inline (cid:) parts
  inline: integer("inline", { mode: "boolean" }).notNull().default(false),
  /**
   * `sha256(decoded bytes)`, hex — mail 0028. Computed in `mime.ts#toAttachmentMeta`, the one
   * moment the bytes are resident: the privacy rules forbid persisting them, and no later job can
   * recover them. The attachment half of {@link messageFingerprint}: without it, two messages
   * identical in every header and body but carrying DIFFERENT files of the same name, type and
   * size share one logical identity, and the second is filed as a duplicate and never shown.
   * NULLABLE and NOT backfilled: every row written before this migration has no digest and none
   * can be invented — the bytes are gone. That is exactly why the fingerprint is never computed
   * from stored columns.
   */
  contentSha256: text("content_sha256"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixMessage: index("attachments_account_message_idx").on(t.accountId, t.messageId),
}));

// Migration 0012 — Knowledge Base + manual drafts (the no-AI foundation; the AI drafter and gated
// send land later). `kb_entries` is the account's knowledge base: free-text title/content the
// drafter will retrieve over. A DB-managed `kb_tsv` generated column plus its GIN index back
// `KbService.retrieve` — the KB has its OWN lexical retrieval, not routed through SearchService.
// Core Postgres, no CREATE EXTENSION, so it replays into PGlite. REST-only: no
// `change_log`/`EntityType` growth; clients refetch. `drafts` is a STORED, never-auto-sent reply:
// `mailboxId` is NOT NULL (send must pick the identity/SMTP); `status`
// (draft|sending|sent|unverified) is the send-progress state a `draft` change row surfaces;
// `to`/`cc` are `EmailAddress[]` JSON.
export const kbEntries = sqliteTable("kb_entries", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  tags: text("tags", { mode: "json" }).notNull().default(sql`'[]'`),   // string[]
  // ── Migration 0015: the per-step crash-resume dedup key. When a
  // workflow `add_kb_entry` step writes this row it stamps `${runId}:${stepIndex}`
  // here; the UNIQUE (nullable ⇒ many NULLs allowed) + ON CONFLICT DO NOTHING means a
  // re-drain of the SAME run never inserts a second KB entry. NULL for user-authored
  // entries (the common case). ──
  workflowDedupKey: text("workflow_dedup_key"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // DB-generated lexical index over title + content (regconfig LITERAL pinned so the
  // generation expression is IMMUTABLE, like 0008). The app NEVER writes it.
}, (t) => ({
  ixAccount: index("kb_entries_account_idx").on(t.accountId),
  uqWfDedup: unique("kb_entries_workflow_dedup_key_unique").on(t.workflowDedupKey),   // per-step idempotency
}));

export const drafts = sqliteTable("drafts", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),   // the mailbox this draft sends from
  threadId: text("thread_id").references(() => threads.id),                  // reply target thread (nullable)
  inReplyToMessageId: text("in_reply_to_message_id").references(() => messages.id),  // nullable
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  // ── Migration 0037: the RICH half. NULL means "this draft is plain text", which is the
  // truth for every draft written before rich compose and for every one a client that does not
  // send html writes afterwards. `body` is never derived away — when `html` is present it holds
  // the text/plain alternative derived from it, so the two parts of the multipart cannot drift
  // and a code path that predates this column still sends the right words. Sanitized by
  // `sanitizeOutboundHtml` before it is written; capped at 256 KiB by `drafts_html_cap`. ──
  html: text("html"),
  to: text("to", { mode: "json" }).notNull().default(sql`'[]'`),   // EmailAddress[]
  cc: text("cc", { mode: "json" }).notNull().default(sql`'[]'`),   // EmailAddress[]
  // Migration 0045. Bcc rides the SMTP ENVELOPE ONLY — `SendService.reserve` copies it into
  // `OutboundMessage.bcc` and nodemailer never writes a Bcc header into the message or the Sent
  // copy. Stored here (not just on the create request) because the send is a second, recipient-less
  // request that reads this row to build the envelope. ──
  bcc: text("bcc", { mode: "json" }).notNull().default(sql`'[]'`),   // EmailAddress[]
  rationale: text("rationale"),                          // AI drafter's reasoning (3b); null for manual compose
  status: text("status").notNull().default("draft"),     // draft|scheduled|sending|sent|unverified
  // ── Migration 0015: the per-step crash-resume dedup key — see
  // `kb_entries.workflow_dedup_key`. A workflow `draft_reply` step stamps
  // `${runId}:${stepIndex}`; UNIQUE + ON CONFLICT DO NOTHING means a re-drain never
  // stores a second draft. NULL for manual/AI-route drafts. ──
  workflowDedupKey: text("workflow_dedup_key"),
  // Mail 0077 — send later: the draft carries WHEN it should leave. `send_at` + `status =
  // 'scheduled'` are written together by `ScheduleService.schedule`; the worker's scheduled-send
  // pass claims due rows and runs the ordinary gated send. `send_key` is the send's
  // Idempotency-Key, minted AT SCHEDULE TIME so a crashed claim retries with the same key and
  // replays instead of re-delivering; both survive the claim and are cleared on a terminal
  // outcome or a cancel. `send_error` is the failure sentence from an appointment that could not
  // be kept, cleared by the next edit. The appointment lives HERE and never on `outbound_sends`,
  // whose `pending` rows mean "an invocation is live right now, OR one died holding this" — the
  // reconciling pass tells the two apart, and the stuck-send alarm reads the residue: a row still
  // `pending` past its threshold is one the reconciler has not drained.
  sendAt: integer("send_at", { mode: "timestamp_ms" }),
  sendKey: text("send_key"),
  sendError: text("send_error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // The message this draft forwards, last because a device's ADD COLUMN appends it.
  forwardOfMessageId: text("forward_of_message_id").references(() => messages.id),
  // Mail 0168, the pg column's twin — see `schema-mail.ts`.
  forwardParts: text("forward_parts", { mode: "json" }).$type<string[]>(),
  // Mail 0179, appended last — see `schema-mail.ts`.
  sendFiles: integer("send_files").notNull().default(0),
  forwardSources: text("forward_sources", { mode: "json" }).$type<DraftForwardSource[]>(),
  replyAlternate: text("reply_alternate", { mode: "json" }).$type<DraftReplyAlternate>(),
  attachmentNames: text("attachment_names", { mode: "json" }).$type<string[]>(),
  // Mail 0258: whose save the content is, `<version>.<digest of the save's key>` (`draftSavedAs`); NULL where no key was given.
  savedBy: text("saved_by"),
  /** Mail 0259: the sender name an appointment was made under, behind its key and mailbox (`sendNameFor`); NULL where none was stated. */
  sendName: text("send_name"),
  /** Mail 0260: the reader's zone and language at an appointment's press, behind its key (`sendClockFor`); NULL where none was stated. */
  sendClock: text("send_clock"),
}, (t) => ({
  ixAccount: index("drafts_account_updated_idx").on(t.accountId, t.updatedAt),
  uqWfDedup: unique("drafts_workflow_dedup_key_unique").on(t.workflowDedupKey),   // per-step idempotency
  // Mail 0077 — the worker's due scan (`status = 'scheduled' AND send_at <= now()`), partial so
  // it holds only live appointments and ordinary draft churn never touches it.
  ixScheduledDue: index("drafts_scheduled_due_idx").on(t.sendAt)
    .where(sql`${t.status} = 'scheduled'`),
  // Mail 0136, as the server twin declares it.
  ixAccountReply: index("drafts_account_reply_idx").on(t.accountId, t.inReplyToMessageId)
    .where(sql`${t.inReplyToMessageId} is not null`),
  ckReplyXorForward: check(
    "drafts_reply_xor_forward",
    sql`${t.inReplyToMessageId} IS NULL OR ${t.forwardOfMessageId} IS NULL`,
  ),
}));

// Migration 0013 — the gated idempotent send state machine. ONE row per (accountId,
// idempotencyKey): the UNIQUE is the reservation gate SendService inserts through with `ON
// CONFLICT DO NOTHING` BEFORE any SMTP call (no network in a transaction). `minted_message_id`
// (`<uuid@domain>`) is minted UP FRONT and passed to SMTP as the Message-ID, so a crashed attempt
// is later VERIFIED by searching the Sent folder for exactly that id rather than blindly resent.
// `pending → sent` is a delivered send; `unverified` is the terminal AMBIGUOUS outcome (SMTP
// result unknown, id not in Sent), surfaced to the user and NEVER auto-resent; `failed` is
// definitively undelivered. A domain state machine the generic `idempotency_keys` cache cannot
// model (no `pending` state), so `/drafts/:id/send` is not idempotent-marked — SendService owns
// this reservation itself.
export const outboundSends = sqliteTable("outbound_sends", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  /* Mail 0095: nullable, and the reference clears rather than blocks — a send outlives the draft
     it came from, and the server made the same change in the same migration. */
  draftId: text("draft_id").references(() => drafts.id, { onDelete: "set null" }),
  mintedMessageId: text("minted_message_id").notNull(),      // `<uuid@domain>` minted up front
  providerMessageId: text("provider_message_id"),            // the delivered Message-ID (null until sent)
  status: text("status").notNull().default("pending"),       // pending|sent|failed|unverified
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // Mail 0095: who resolved this send, and when.
  resolvedBy: text("resolved_by"),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  // Mail 0155: the re-arm (see the server twin).
  attempts: integer("attempts").notNull().default(1),
  retryUntil: integer("retry_until", { mode: "timestamp_ms" }),
  retryRefusal: text("retry_refusal"),
  // Mail 0162: how far this attempt's upload got — unoffered|uploading|complete, older offered|unknown (see the server twin).
  offerState: text("offer_state").notNull().default("unknown"),
  // The migration appends the sender-private audience to the completed attempt.
  sentBcc: text("sent_bcc", { mode: "json" }),
  heldAt: integer("held_at", { mode: "timestamp_ms" }),
  recheckedAt: integer("rechecked_at", { mode: "timestamp_ms" }),
}, (t) => ({
  ixIdAccount: uniqueIndex("outbound_sends_id_account_uq").on(t.id, t.accountId),
  uqKey: unique().on(t.accountId, t.idempotencyKey),         // the per-account idempotency reservation gate
}));

// Migration 0014 — workflow automation storage. Two additive, account-scoped, REST-only tables:
// neither writes `change_log` nor grows `EntityType` — clients refetch; the workflow EFFECTS (a
// `file_message` move, a `draft_reply` draft) still sync as their own changes. `workflows` is a
// user-authored automation: `trigger`/`steps` are jsonb (the only tools a step may declare are
// file_message/draft_reply/add_kb_entry — send/forward are rejected at the service boundary);
// `enabled` defaults FALSE (enabling IS the consent to auto-apply); `deletedAt` is a soft delete
// so `workflow_runs` history survives. `workflow_runs` is one row per enqueued run: a retried
// Idempotency-Key replays the same runId (row + verbatim response commit in one transaction);
// `workflowId` is nullable; `stepCursor` is the durable per-run resume cursor.
export const workflows = sqliteTable("workflows", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  name: text("name").notNull(),
  trigger: text("trigger", { mode: "json" }).notNull().default(sql`'{}'`),   // WorkflowTrigger {kind:'manual'|'time'|'event', nextRunAt?, match?}
  steps: text("steps", { mode: "json" }).notNull().default(sql`'[]'`),       // WorkflowStep[]
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),            // enabling IS the consent
  provenance: text("provenance").notNull().default("user"),        // proposed|user|graduated
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),      // soft-delete marker
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixAccount: index("workflows_account_idx").on(t.accountId) }));

export const workflowRuns = sqliteTable("workflow_runs", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  workflowId: text("workflow_id").references(() => workflows.id),   // NULLABLE — retain runs past a soft-delete
  status: text("status").notNull().default("pending"),             // pending|running|awaiting_approval|succeeded|failed|undone
  trigger: text("trigger", { mode: "json" }).notNull().default(sql`'{}'`),   // snapshot of the workflow trigger at enqueue
  log: text("log", { mode: "json" }).notNull().default(sql`'[]'`),           // per-step convenience index (canonical inverse = audit_log)
  stepCursor: integer("step_cursor").notNull().default(0),         // durable resume cursor
  reason: text("reason"),                                          // failure/skip reason (nullable)
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  // Mail 0033 — when the `running` claim was made. Written once, by the drain's guarded `pending
  // → running` UPDATE, read only by the reaper that requeues a run whose worker died holding it.
  // Neither existing column answers "how long unattended": `createdAt` dates the ENQUEUE,
  // `finishedAt` is what a stranded row lacks. NULLABLE with no default: a default would stamp
  // every `pending` row with a claim no worker made; NULL means "claimed by code predating this
  // column", resolved through `createdAt`. WRITE IT ONLY FROM A JS `Date` — never `defaultNow()`
  // or `sql`now()``: the reaper's guarded requeue re-asserts the stamp it observed, round-tripped
  // through a millisecond `Date`, and a value carrying microseconds can never be matched again —
  // selected as stale on every pass, requeued on none, silently. Migration 0033 names the
  // measurement.
  claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
}, (t) => ({ ixAccountStatus: index("workflow_runs_account_status_idx").on(t.accountId, t.status) }));

// Migration 0016 — AI workflow PROPOSALS. The proposer reads NON-SENSITIVE pattern metadata only
// (sender/domain/destination/count/provenance from learning signals, routing decisions and rules
// — never bodies or snippets) and stores suggested automations here. A proposal is INERT: never a
// workflow until the user explicitly materializes it (`POST /workflows { fromProposalId }`),
// which creates a `provenance='proposed', enabled=false` row — never auto-enabled. REST-only: no
// `change_log`/`EntityType` growth; clients refetch. `sourcePattern` records the redacted
// metadata the suggestion was derived from (audit/UI only). `status` open|materialized|dismissed.
export const workflowProposals = sqliteTable("workflow_proposals", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  name: text("name").notNull(),
  rationale: text("rationale").notNull().default(""),
  trigger: text("trigger", { mode: "json" }).notNull().default(sql`'{}'`),   // WorkflowTrigger
  steps: text("steps", { mode: "json" }).notNull().default(sql`'[]'`),       // WorkflowStep[] (allowlisted tools only)
  sourcePattern: text("source_pattern", { mode: "json" }),                          // redacted WorkflowPattern metadata (nullable)
  status: text("status").notNull().default("open"),                // open|materialized|dismissed
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ ixAccountStatus: index("workflow_proposals_account_status_idx").on(t.accountId, t.status) }));

// Migration 0031 — TAGS. Ours, never IMAP. A tag is a row in OUR store, keyed by message — never
// an IMAP folder: ohmail organizes the mailbox in place with exactly the fixed `ohmail/*` set
// plus INBOX, and a tag is a cross-cutting dimension OVER those places, not a seventh place; tags
// as folders would also mean a per-message IMAP COPY, which leave-anytime refuses. The honest
// consequence, stated in the UI: a tag lives only here, so it survives a disconnect (a soft
// delete, reversible) but not account erasure, and it does not outlive its message. NO
// `class_name` column: a CSS class is not account data and a server has no business minting one —
// `hue` is the stored dimension and the client maps it.
export const tags = sqliteTable("tags", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  name: text("name").notNull(),
  hue: text("hue").notNull().default("moss"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  // ONE TAG PER NAME PER ACCOUNT, case-insensitively. On `lower(name)` and not on
  // `name`, because nothing lowercases this column on write — it is the label the
  // user typed and it is shown back to them verbatim — so "Invoices" and "invoices"
  // must collide without either being mangled at rest. The contacts/mailboxes
  // precedent (`mailboxes_active_address_uq`). There is NO partial predicate here:
  // tags have no soft-delete state, a delete is a real delete, so there is no
  // tombstone for a re-created name to collide with. Declared here to keep the TS
  // schema honest — the index is created by the migration and a test diffs this declaration
  // against the real catalog.
  uqAccountName: uniqueIndex("tags_account_name_uq").on(t.accountId, sql`lower(${t.name})`),
}));

/**
 * The assignment. PK `(message_id, tag_id)` — the natural key, and what makes a double-assign a
 * no-op instead of a duplicate row: `INSERT … ON CONFLICT DO NOTHING` on this PK carries two
 * concurrent toggles of the same tag on the same message, with no read-modify-write and no lost
 * update. `account_id` is DENORMALIZED deliberately: every read is account-scoped and the
 * materialize path fetches labels for a page of messages at once, so the lookup is one index scan
 * on `(account_id, message_id)` instead of a join back through `messages` on every page of every
 * sync drain.
 */
export const messageTags = sqliteTable("message_tags", {
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id),
  tagId: text("tag_id").notNull().references(() => tags.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.messageId, t.tagId] }),
  // The materialize lookup: "every label on these messages, for this account".
  ixAccountMessage: index("message_tags_account_message_idx").on(t.accountId, t.messageId),
  // The delete sweep: `DELETE /tags/:id` clears assignments before the parent.
  ixTag: index("message_tags_tag_idx").on(t.tagId),
}));

/**
 * Auto-unsubscribe leaves a list ONCE — one row per (mailbox, list) the account has asked to
 * leave. `uqMailboxList` IS the concurrency design: the claim is `INSERT … ON CONFLICT DO NOTHING
 * RETURNING id`; two workers racing the same list both attempt it, one gets a row, the loser
 * sends nothing — the unique index IS the mutual exclusion. `listKey` is the RFC 2919 `List-ID`
 * when published, else `lower(from_address)` — NOT the unsubscribe URL (its per-message token
 * would send once per message, the exact defect this prevents) and not `from_address` alone
 * (senders vary the address per send; the user experiences one list). Scoped to the MAILBOX: two
 * mailboxes subscribed to one newsletter are two subscriptions with two tokens.
 */
export const unsubscribeRecords = sqliteTable("unsubscribe_records", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id),
  listKey: text("list_key").notNull(),
  /** 'claimed' | 'sent' | 'refused' | 'failed' — closed by a CHECK in the migration. */
  state: text("state").notNull(),
  /** Which refusal, when `state='refused'`: `list_refused` (the list said no) or `ssrf_gate`. Null otherwise. */
  refusal: text("refusal"),
  /** The list's HTTP status whenever it answered: a 2xx on `sent`, its refusal or failure otherwise. */
  httpStatus: integer("http_status"),
  /** The message that supplied the URL — evidence for why this list was left. */
  messageId: text("message_id").notNull().references(() => messages.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  uqMailboxList: uniqueIndex("unsubscribe_records_mailbox_list_uq").on(t.mailboxId, t.listKey),
  ixAccount: index("unsubscribe_records_account_idx").on(t.accountId),
}));

/**
 * ONE ROW PER MESSAGE THE AUTOMATIC PASS HAS ALREADY LOOKED AT, beside the list-keyed record it
 * was judged against. `unsubscribe_records` is keyed `(mailbox, list)`, so the SECOND message of
 * a list already left has no row of its own: the drain re-read it, re-wrote its author verdict
 * and re-attempted its claim at every tick, and counted it as still owed. This is the per-message
 * half of that key. The absence of a row means "not yet considered", exactly as it does over
 * there. Deleted with its record by both erasure sweeps.
 */
export const unsubscribeExamined = sqliteTable("unsubscribe_examined", {
  messageId: text("message_id").primaryKey().references(() => messages.id),
  /** The list record this message was judged against — evidence for why it is not looked at again. */
  recordId: text("record_id").notNull().references(() => unsubscribeRecords.id),
  accountId: text("account_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixRecord: index("unsubscribe_examined_record_idx").on(t.recordId),
}));

/** The progress of the one-time passes (mail 0203): the server twin's table, instants in epoch ms. */
export const passProgress = sqliteTable("pass_progress", {
  accountId: text("account_id").notNull(),
  job: text("job").notNull(),
  subjectId: text("subject_id").notNull(),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  doneAt: integer("done_at", { mode: "timestamp_ms" }),
  cursor: text("cursor"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({ pk: primaryKey({ name: "pass_progress_pk", columns: [t.accountId, t.job, t.subjectId] }) }));

/**
 * THE IDENTITY OF AN INVITATION, kept at ingest (mail 0204). A letter that carries a calendar
 * invitation gets one row: which event it speaks of, which revision, what it asks, when the event
 * starts, who organizes it and which of the account's addresses was invited. No calendar bytes.
 *
 * A child of its letter: the row goes with it (ON DELETE CASCADE; the composite key
 * `(message_id, account_id)` is in the journal). `mailboxId` is a plain column, with no key into
 * `mailboxes`; the removals delete by it. `method` is iTIP's list, held at the write door.
 */
export const messageInvitations = sqliteTable("message_invitations", {
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  mailboxId: text("mailbox_id").notNull(),
  /** The event's UID as the invitation spelled it, and the instance it names ('' for the series). */
  uid: text("uid").notNull(),
  recurrenceId: text("recurrence_id").notNull().default(""),
  sequence: integer("sequence").notNull().default(0),
  method: text("method").notNull(),
  /** The start as the invitation wrote it, and the instant it means where one can be told. */
  startRaw: text("start_raw"),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }),
  organizer: text("organizer"),
  invitedAddress: text("invited_address"),
  /** The answer on record (a REQUEST) or carried (a REPLY), and when. */
  answer: text("answer"),
  answeredAt: integer("answered_at", { mode: "timestamp_ms" }),
  /** The letter's DTSTAMP: it orders one revision's letters. */
  stampedAt: integer("stamped_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  proposal: text("proposal", { mode: "json" }).$type<import("@ohmail/wire").InvitationProposal>(),
  // Cloud holds the event identity and may know of an earlier revision that is absent here.
  hostedDetails: text("hosted_details", { mode: "json" }).$type<Pick<import("@ohmail/wire").MessageInvitationDTO, "calendarEventId" | "previous">>(),
}, (t) => ({
  pk: primaryKey({ name: "message_invitations_pk", columns: [t.accountId, t.messageId] }),
  byUid: index("message_invitations_account_uid_idx").on(t.accountId, t.uid, t.recurrenceId),
}));

/**
 * WHERE THE DRAIN'S WINDOW WALK STOPPED, so the next run resumes there instead of at the head.
 * One row per named pass. A NULL pair means "start at the head" — the state after a lap that
 * reached the end of the window, and the state of every store before this table existed.
 * `cursorMessageId` is a POSITION in the walk's `(updated_at, message_id)` order and not a row
 * this table is about: the message it names may since have been deleted, and the comparison then
 * skips nothing. No foreign key for that reason, and no account — the pass is store-wide.
 */
export const unsubscribeDrainState = sqliteTable("unsubscribe_drain_state", {
  pass: text("pass").primaryKey(),
  cursorAt: integer("cursor_at", { mode: "timestamp_ms" }),
  cursorMessageId: text("cursor_message_id"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  // Half a cursor is a position in nothing: both sides of the pair, or neither.
  ckPair: check("unsubscribe_drain_state_cursor_pair",
    sql`(${t.cursorAt} is null) = (${t.cursorMessageId} is null)`),
}));

/**
 * One row per account that has CHANGED something — and no row for anyone who has not. Absence is
 * a legal state meaning "all defaults": every reader treats a missing row that way, nothing is
 * backfilled, and the row is created lazily on first write (mail 0035). Deliberately GENERAL:
 * preferences arrive one feature at a time, and a new per-account setting is a column here.
 * `dormancyDays` NULL means "use the product default" rather than storing it, so changing the
 * default moves every account that never touched the dial. `seedConfirmedAt` is NOT derivable
 * from "does a seeded rule exist": unchecking every row and confirming is a real answer, and the
 * derived form reads it as "never asked", so onboarding would offer the seed forever.
 */
/**
 * THE SEARCH DOCUMENT's twin (mail 0125) WITHOUT the two word vectors: this store's word index is FTS5 over the
 * rows themselves, so the row carries the substring corpus and the provenance the backfill's
 * progress reads. See the server twin.
 */
export const messageSearch = sqliteTable("message_search", {
  messageId: text("message_id").primaryKey().references(() => messages.id),
  accountId: text("account_id").notNull(),
  terms: text("terms").notNull().default(""),
  source: text("source").notNull(),
  builtAt: integer("built_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixAccount: index("message_search_account_idx").on(t.accountId, t.messageId),
  ckSource: check("message_search_source_closed", sql`${t.source} in ('text', 'html', 'headers_only')`),
}));

export const accountSettings = sqliteTable("account_settings", {
  accountId: text("account_id").primaryKey(),
  /** Cutline dial, in days. NULL = the product default. CHECK (> 0) lives in the migration. */
  dormancyDays: integer("dormancy_days"),
  /** When the sent-mail seed review was confirmed. THE consent event of onboarding. */
  seedConfirmedAt: integer("seed_confirmed_at", { mode: "timestamp_ms" }),
  /** Senders that confirm covered, and how many were unchecked first. Reported, never read. */
  seedConfirmedCount: integer("seed_confirmed_count").notNull().default(0),
  seedDeclinedCount: integer("seed_declined_count").notNull().default(0),
  /** When screening state was last wiped. A supported operation, so it is account state. */
  screeningResetAt: integer("screening_reset_at", { mode: "timestamp_ms" }),
  /**
   * Auto-suggest for new senders — when the account opted in, or NULL for off (mail 0040). ON
   * means: while the Screener is open, ohmail buys a classifier suggestion for the senders at the
   * front of the queue, so each stranger arrives with a verdict and a reason. It does NOT decide
   * — no rule, no move, no `change_log` row; a stranger still waits for a human. The opt-in
   * exists because a suggestion is a METERED action: this flag authorises spending the account's
   * credits without a per-batch click, nothing else. NULL, "no row", and a FAILED settings read
   * must all read as OFF — defaulting the other way would spend money on a fetch error. A
   * timestamp, read as `IS NOT NULL`, never as a deadline.
   */
  autoSuggestAt: integer("auto_suggest_at", { mode: "timestamp_ms" }),
  /**
   * WHO REACHES THE OHBOX — the account's posture (mail 0042). NULL / `'people_and_replied'` =
   * today's lenient behaviour; `'people_only'` = demote automated mail from inferred-admission
   * senders out of the Ohbox. The CHECK (enum, closed) lives in the migration. **NULL reads
   * LENIENT** at every layer — the engine resolves absent config to `DEFAULT_OHBOX_POLICY`, so
   * shipping the column demotes nobody until they opt in. See `packages/core/src/rules.ts`.
   */
  ohboxPolicy: text("ohbox_policy"),
  /**
   * The plain-language Ohbox bar in the account owner's own words (mail 0042). NULL = show the product
   * default; readers fall back to the default constant. It is threaded into the classifier's USER
   * turn, never routing itself. Length-capped at 2 KiB by the migration's CHECK.
   */
  ohboxBar: text("ohbox_bar"),
  /**
   * "Use folders" — when the account turned the optional folders feature on, or NULL for off
   * (FOLDERS-SPEC.md §6). ON means: the mailbox's OWN folders — the passive inventory minus the
   * organized six, Sent and the `ohmail` namespace — are materialized as `folder` entities on
   * /sync. It moves NO mail and issues NO IMAP command: first render on a fifteen-year-old
   * mailbox is a read-only act. The WRITE transition appends the matching `change_log` rows
   * (creates on enable, delete tombstones on disable) so a live mirror follows without a
   * re-bootstrap — see `setFoldersEnabled`. Read as `IS NOT NULL`; NULL, no row, and a failed
   * read all mean OFF — off is the pre-feature interface byte for byte.
   */
  foldersEnabledAt: integer("folders_enabled_at", { mode: "timestamp_ms" }),
  /**
   * When this account FINISHED screening its backlog — the instant the dormancy window is
   * measured back from, instead of from `now()`. With a baseline the cutoff STOPS SLIDING: mail
   * older than the cutoff can never make an undecided sender active, not even unread; a stranger
   * who wrote AFTER the baseline never goes dormant. NULL is exactly the pre-0056 behaviour; the
   * narrowing is gated on the baseline being PRESENT, never a `?? now()` default — the second
   * program empties a live Screener queue on deploy. Read as an INSTANT. Written once, by the
   * first screener decide, only while NULL; never derived from `min(rules.created_at)` — rules
   * are deletable, and a baseline travelling backwards would re-open the queue.
   */
  screeningBaselineAt: integer("screening_baseline_at", { mode: "timestamp_ms" }),
  /**
   * Remote images — the OPT-OUT (mail 0048). NULL (and no row) = the default: remote images load
   * automatically through `GET /img`, which fetches server-side so the sender never learns the
   * reader's address. NOT NULL = this account asked to keep the per-message "Show images" consent
   * flow. Stored as the opt-out so the default moves with the product. The ONE flag on this row
   * whose failed read defaults to the NON-null branch: "off" is what loads remote content, so an
   * unknown answer resolves to MANUAL — a client that could not ask must never load trackers for
   * somebody who opted out. Row-absent is NOT that case: a real answer meaning auto. A tracking
   * pixel is unaffected in either mode.
   */
  blockRemoteImagesAt: integer("block_remote_images_at", { mode: "timestamp_ms" }),
  /**
   * Tracking pixels — the OPT-OUT of a protection; the sign is the opposite of the column above
   * (mail 0072). NULL (and no row) = the default: a beacon, a 1×1 or a zero-dimension image is
   * never fetched, in either images mode. NOT NULL = this account asked for pixels to load. Two
   * opt-out columns whose NULLs mean OPPOSITE postures: {@link blockRemoteImagesAt} NULL is
   * permissive, this NULL is protective — a reader must not assume the two agree. The failed-read
   * direction equals the row-absent direction here, unlike its neighbour: unknown means blocked,
   * because loading a beacon for somebody who never asked is the one outcome this column may not
   * produce. Governs only the sanitizer's pixel override.
   */
  loadTrackingPixelsAt: integer("load_tracking_pixels_at", { mode: "timestamp_ms" }),
  /**
   * Auto-unsubscribe on screen-out — the OPT-OUT (mail 0054). NULL (and no row) = the default:
   * screening a sender out hands the re-routed mail to the RFC 8058 one-click path — one request
   * per list per mailbox, `List-Unsubscribe-Post` only, sent server-side. NOT NULL = this account
   * asked it to stop. Opt-out because the behaviour is ALREADY ON everywhere — an opt-in column
   * would have turned it off for everyone on deploy. The reader is
   * `UnsubscribeService.onScreenOut`, the AUTOMATIC entry point, nothing else: the manual button
   * is a person pressing unsubscribe on mail in front of them. A failed CLIENT read resolves to
   * ON: the client's use is deciding whether to DISCLOSE a request the server will make anyway.
   */
  blockAutoUnsubscribeAt: integer("block_auto_unsubscribe_at", { mode: "timestamp_ms" }),
  /**
   * The account's chosen interface language, including explicit English. The client adopts the
   * preference from `GET /consent`. NULL leaves each device's language in use.
   */
  locale: text("locale"),
  /**
   * The appearance FACE — `'paper' | 'ohmarchy'`, or NULL for "nobody has chosen" (mail 0082);
   * light/dark stays device-local. Like {@link locale}, an explicit default choice is stored.
   * `setThemeFace('paper')` persists `'paper'`, because NULL and "asked for paper" remain
   * distinguishable for wire compatibility. This column is the "apply for
   * all devices" half; "only this device" never reaches the server — it is the device's
   * `localStorage` pin, which outranks this column there.
   */
  themeFace: text("theme_face"),
  /**
   * When this account finished (or cancelled) the first-run flow. Onboarding state is DERIVED
   * from truth-conditions, never a step counter: the current step is the first UNMET of consent,
   * screening baseline, import complete, AI answered, this. Every other condition has a witness
   * in the schema; this one has none, because "done with the flow" is not a fact about mail.
   * CANCEL AND FINISH BOTH STAMP IT: cancel means "stop asking me", and a cancel that left the
   * column NULL would re-open the flow on every launch forever. Re-running from Settings
   * re-stamps, so the value is the LAST completion. Read as `IS NOT NULL`, like every stamp on
   * this row bar {@link screeningBaselineAt}.
   */
  onboardingCompletedAt: integer("onboarding_completed_at", { mode: "timestamp_ms" }),
  /**
   * Screening scope — `'window'` (the default) or `'all_time'` (mail 0083). "All time" is a MODE,
   * not a window value, and there was no way to spell it: `dormancyDays` is bounded 1–365 and
   * NULL means the product default, so no number there says "no cutoff at all". `'all_time'`
   * means NO cutoff and NO dormancy in BOTH readers — `resolveScreeningCutoff` on the server and
   * `consent-cutline.ts` on the client, held in step by a parity test: nothing is filed to
   * History unscreened, and no sender ages out unanswered. NOT NULL with the default stored,
   * unlike {@link dormancyDays}: no device-local default to defer to, so storing 'window' removes
   * a three-valued read.
   */
  screeningScope: text("screening_scope").notNull().default("window"),
  // NO request-key column here, and the absence is the design (mail 0090). A reader's decision
  // record is signed so an organizer can tell this account's own install from anything else with
  // write access to `ohmail/_meta`. A per-account key stored here and fetched over the hosted API
  // was withdrawn: a LOCAL install talks only to the mail server and has no authenticated call to
  // fetch one on — giving it one would give the sealed local artifact a session it deliberately
  // does not have. The key is HKDF-SHA256 over the MAILBOX PASSWORD instead — the one secret both
  // installs already hold and the attacker in question (folder rights via an ACL or sieve rule)
  // does not — computed at use, never stored (`deriveRequestKey`). No rotation column: changing
  // the password changes the key, which is exactly when older records should stop verifying.
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // The wall clock resurfaced mail comes back at (mail 0110) — the twin of the server column,
  // TEXT on both stores because it holds `'HH:MM'` and not an instant. NULL is the built-in
  // 09:00. LAST in the declaration because `ALTER TABLE … ADD COLUMN` appends, and
  // `sqlite-baseline.test.ts` compares the store's PRAGMA order with this one.
  resurfaceTime: text("resurface_time"),
  /**
   * The dismissed held-release offer (mail 0120) — the pg column's twin; the held-releases door
   * runs against this store on a device. NULL = never dismissed; the value is the fingerprint of
   * the exact offer dismissed, written only by this install's own dismiss door. LAST in the
   * declaration because `ALTER TABLE … ADD COLUMN` appends, and `sqlite-baseline.test.ts`
   * compares the store's PRAGMA order with this one.
   */
  heldReleaseDismissed: text("held_release_dismissed"),
  /** The act on suggestions' own consent. See the server twin. LAST. */
  screenerAutoActAt: integer("screener_auto_act_at", { mode: "timestamp_ms" }),
  /** Mail 0184 — the impersonation filing switch, off when set. See the server twin. LAST. */
  impersonationFilingOffAt: integer("impersonation_filing_off_at", { mode: "timestamp_ms" }),
  /** Mail 0210 — where a conversation's subject stands, and when it was stated. See the server twin. LAST. */
  subjectHeading: text("subject_heading"),
  subjectHeadingAt: integer("subject_heading_at", { mode: "timestamp_ms" }),
  draftReplies: integer("draft_replies", { mode: "boolean" }).notNull().default(true),
  screenerAcknowledgements: integer("screener_acknowledgements").notNull().default(0),
  /** Mail 0249 — "Needs action" on since, or NULL for off. See the server twin. LAST. */
  needsActionAt: integer("needs_action_at", { mode: "timestamp_ms" }),
  /** Mail 0250 — "Also check Screened out" on since, or NULL for off. See the server twin. LAST. */
  needsActionScreenedAt: integer("needs_action_screened_at", { mode: "timestamp_ms" }),
  needsActionOff: text("needs_action_off", { mode: "json" }).$type<{ settledAt: string; since: string; screenedSince: string | null }>(),
  uiPreferences: text("ui_preferences", { mode: "json" }),
  faultReportsAt: integer("fault_reports_at", { mode: "timestamp_ms" }),
  faultReportsAskedAt: integer("fault_reports_asked_at", { mode: "timestamp_ms" }),
});

/** Mail 0249 — one row per letter the needs-action check judged. See the server twin. */
export const needsActionLetters = sqliteTable("needs_action_letters", {
  messageId: text("message_id").primaryKey().notNull().references(() => messages.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  domain: text("domain").notNull(),
  verdict: text("verdict").$type<"pending" | "yes" | "no" | "skipped">().notNull(),
  reason: text("reason"),
  deadline: text("deadline"),
  outcome: text("outcome").$type<"done" | "not_action" | "off" | "moved">(),
  place: text("place"),
  openedAt: integer("opened_at", { mode: "timestamp_ms" }),
  attempts: integer("attempts").notNull().default(0),
  checkedAt: integer("checked_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  matter: text("matter"),
  signature: text("signature"),
}, (t) => ({
  accountDomain: index("needs_action_letters_account_domain_idx").on(t.accountId, t.domain, t.resolvedAt),
  accountMatter: index("needs_action_letters_account_matter_idx").on(t.accountId, t.matter),
}));

/** Mail 0249 — the senders the needs-action check leaves alone. See the server twin. */
export const needsActionExclusions = sqliteTable("needs_action_exclusions", {
  accountId: text("account_id").notNull(),
  value: text("value").notNull(),
  learned: integer("learned", { mode: "boolean" }).notNull().default(false),
  learnedBy: text("learned_by"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  pk: primaryKey({ name: "needs_action_exclusions_pk", columns: [t.accountId, t.value] }),
}));

export const screenerLearning = sqliteTable("screener_learning", {
  mailboxId: text("mailbox_id").primaryKey().notNull(),
  accountId: text("account_id").notNull(),
  data: text("data", { mode: "json" }).$type<ScreenerLearningState>().notNull(),
}, (t) => ({
  mailbox: foreignKey({
    name: "screener_learning_mailbox_account_fk",
    columns: [t.mailboxId, t.accountId],
    foreignColumns: [mailboxes.id, mailboxes.accountId],
  }).onDelete("cascade"),
  account: index("screener_learning_account_idx").on(t.accountId),
}));

/**
 * Mail 0094: the organizer profile as last read from the mailbox, cached per mailbox.
 *
 * `uidvalidity` is a 64-bit counter for the reason every other one here is — it is compared, and a
 * double loses the low bits. `doc` is the profile document, JSON text read through the JSON
 * functions, exactly as its twin stores jsonb.
 */
export const mailboxProfileMirror = sqliteTable("mailbox_profile_mirror", {
  mailboxId: text("mailbox_id").primaryKey(),
  accountId: text("account_id").notNull(),
  uidvalidity: int64("uidvalidity"),
  uid: integer("uid"),
  doc: text("doc", { mode: "json" }).notNull(),
  readAt: integer("read_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  ixAccount: index("mailbox_profile_mirror_account_idx").on(t.accountId),
}));

/**
 * Mail 0093: one row per reserved send content, so a retry cannot send twice.
 *
 * THE HEX CHECK IS SPELLED DIFFERENTLY AND MEANS THE SAME THING. The server writes a POSIX regex
 * (`~ '^[0-9a-f]{64}$'`); this store has no regex operator, and the only door to one is a
 * host-registered `REGEXP` function — a CHECK that depends on one makes the file unopenable by a
 * host that lacks it, which is the failure this schema refuses elsewhere by capability. The pair
 * is recorded in `schema-twin-parity.test.ts` so neither half can drift alone.
 */
export const outboundSendFingerprints = sqliteTable("outbound_send_fingerprints", {
  id: text("id").default(UUID_V4).primaryKey(),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  sendId: text("send_id").notNull().references(() => outboundSends.id, { onDelete: "cascade" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  uqContent: unique("outbound_send_fingerprints_content_uq").on(t.accountId, t.mailboxId, t.fingerprint),
  ckFingerprint: check(
    "outbound_send_fingerprints_hex",
    sql`length(${t.fingerprint}) = 64 and ${t.fingerprint} not glob '*[^0-9a-f]*'`,
  ),
}));

/** Mail 0170: a delivered send's Sent copy, owed until filed — the pg table's twin; 0183's three columns too. */
export const outboundSentCopies = sqliteTable("outbound_sent_copies", {
  sendId: text("send_id").notNull().references(() => outboundSends.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull().default(0),
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull(),
  rawB64: text("raw_b64").notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  stagedParts: text("staged_parts"),
  filesUntil: integer("files_until", { mode: "timestamp_ms" }),
  filesNextAttemptAt: integer("files_next_attempt_at", { mode: "timestamp_ms" }),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.sendId, t.seq] }) }));

/** Mail 0178: the rules a person removed, one row per rule key — the pg table's twin. */
export const ruleRemovals = sqliteTable("rule_removals", {
  accountId: text("account_id").notNull(),
  ruleKey: text("rule_key").notNull(),
  kind: text("kind").notNull(),
  match: text("match").notNull(),
  subjectContains: text("subject_contains"),
  bodyContains: text("body_contains"),
  removedAt: integer("removed_at", { mode: "timestamp_ms" }).notNull(),
  removedBy: text("removed_by"),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.ruleKey] }) }));

/** Mail 0179: a scheduled letter's files, one row per piece — the pg table's twin. */
export const scheduledSendFiles = sqliteTable("scheduled_send_files", {
  accountId: text("account_id").notNull(),
  mailboxId: text("mailbox_id").notNull(),
  draftId: text("draft_id").notNull(),
  sendKey: text("send_key").notNull(),
  fileNo: integer("file_no").notNull(),
  seq: integer("seq").notNull().default(0),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256").notNull(),
  rawB64: text("raw_b64").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
  // Mail 0180: a server's sealed piece; NULL on a device.
  dekEnc: text("dek_enc"),
  dekKeyVersion: integer("dek_key_version"),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.draftId, t.fileNo, t.seq] }) }));

/** Mail 0257: the files of a draft — the pg table's twin. */
export const draftFiles = sqliteTable("draft_files", {
  accountId: text("account_id").notNull(),
  id: text("id").notNull(),
  draftId: text("draft_id").notNull(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256").notNull(),
  pieces: integer("pieces").notNull(),
  received: integer("received").notNull().default(0),
  dekEnc: text("dek_enc"),
  dekKeyVersion: integer("dek_key_version"),
  readyAt: integer("ready_at", { mode: "timestamp_ms" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(NOW_MS).notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.accountId, t.id] }),
  ixDraft: index("draft_files_account_draft_idx").on(t.accountId, t.draftId),
  ixExpires: index("draft_files_expires_idx").on(t.expiresAt),
}));

/**
 * The mail-domain half as one object, for `drizzle(client, { schema })`.
 *
 * Spread into `schema` by `./schema.js` for every consumer that wants both halves. A local
 * install passes THIS one and nothing else — see `apps/sidecar/src/db.ts`.
 */
export const mailSchema = {
  mailboxes, mailboxCredentials, mailboxFolders, messages, messageInstances, messageFailures, folderState, flagState, rules, contacts, auditLog, accountSyncState, changeLog, threads, messageThreadCitations, messageBodies, routingDecisions, approvals, messageStates, graduations, learningSignals, accounts, users, devices, sessions, refreshTokens, pairingTokens, idempotencyKeys, trackerEvents, contactNotes, threadNotes, snippets, notifyRules, awayResponders, attachments, kbEntries, drafts, outboundSends, workflows, workflowRuns, workflowProposals, tags, messageTags, unsubscribeRecords, unsubscribeExamined, unsubscribeDrainState, passProgress, messageInvitations, accountSettings, messageSearch,
};
