/**
 * The mail-domain schema — the tables a mailbox needs, and the only half that ships. The count's
 * authority is the schema-split test, which asserts it as a literal against this file's
 * declarations. Separate from its Cloud sibling because the journal was split first — a Stripe
 * migration is Cloud logic in SQL and could not stay in a journal that ships — and the one-file
 * TypeScript had a cost no test could see: the local engine imported the whole schema object,
 * carrying credential-hash and billing-ledger columns into a published artifact. The partition is
 * the journal's partition. THE DIRECTION RULE: this file may not import `./schema-cloud.js`,
 * asymmetric on purpose — the mail half must stand alone; the reverse is legal.
 */

import { pgTable, uuid, text, timestamp, date, bigint, bigserial, boolean, jsonb, integer, real, unique, uniqueIndex, index, primaryKey, customType, check, foreignKey } from "drizzle-orm/pg-core";
import { shapeCheck } from "./closed-set-shape.js";
import { sql, desc } from "drizzle-orm";
import { ruleMatchKeySql } from "./rule-match-sql.js";
import type { ScreenerLearningState } from "./screener-learning-state.js";
import { OUTSTANDING_FILING_WHERE } from "./folder-state-outstanding-where.js";
import type { DraftReplyAlternate, DraftForwardSource } from "@ohmail/wire";

// ─────────────────────────────────────────────────────────────────────────────
// Migration 0008 — full-text `tsvector`. A DB-MANAGED
// `GENERATED ALWAYS AS (…) STORED` column: Postgres computes it, the app NEVER
// writes it (no `.default`, no insert). We model it as a custom type so TS
// compiles and Drizzle knows the column exists; the generation expression + GIN
// index are core Postgres (safe in PGlite — no CREATE EXTENSION). The
// `to_tsvector('english', …)` regconfig LITERAL is REQUIRED: the default-config
// `to_tsvector(text)` is not IMMUTABLE and a generated column would be rejected.
// ─────────────────────────────────────────────────────────────────────────────
const tsvector = customType<{ data: string; driverData: string }>({
  dataType() { return "tsvector"; },
});

/**
 * THE NEVER SENTINEL — the instant a "has this ever happened" column carries until it has.
 *
 * A shared value rather than a literal per column: the two stores spell the epoch differently in
 * SQL and this module is conveyed to both, so the instant is written here and each migration
 * writes its own store's form of it.
 */
const EPOCH = new Date(0);

/** One transport's server coordinates, as a sign-out keeps them — see `mailboxes.signed_out_meta`. */
export interface SignedOutTransportMeta {
  host?: string;
  port?: number;
  secure?: boolean;
  user?: string;
}

/** `mailboxes.signed_out_meta` (mail 0127): the non-secret half of the rows a sign-out removed. */
export interface SignedOutMeta {
  imap?: SignedOutTransportMeta;
  smtp?: SignedOutTransportMeta;
}

export const mailboxes = pgTable("mailboxes", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  provider: text("provider").notNull(),      // 'imap'
  address: text("address").notNull(),
  /**
   * The MAILBOX erasure fence (migration 0111) — `accounts.erased_at`'s twin, one scope down.
   * NULL for a live mailbox and for one removed WITHOUT erasure; the instant of the erasure
   * otherwise, stamped inside `sweepMailboxData`'s own transaction with `coalesce`. This row
   * SURVIVES the sweep as a tombstone, so a NOT NULL key to it refuses no late writer — a write
   * past its eligibility read lands afterwards and recreates correspondents and decisions under a
   * mailbox somebody removed. Its own column and not a reading of `status`: `disabled` is also
   * what a stand-down writes, and those mailboxes are still in use.
   */
  erasedAt: timestamp("erased_at", { withTimezone: true }),
  /**
   * Mail 0126 — when the erasure stamped in {@link erasedAt} finished. The request stamps and the
   * worker's `mailbox_erasure` pass sweeps in bounded steps (`mailbox-erasure.ts`); NULL beside a
   * stamp means a sweep is still owed, and that pair is the whole resume point. Set in the same
   * transaction as the sweep's last step, so a listed row is either being erased or erased.
   */
  erasureDoneAt: timestamp("erasure_done_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // ── Migration 0007: real mailbox lifecycle fields. Server defaults so
  // the 0006-era rows stay valid on the additive cutover (no backfill needed). ──
  displayName: text("display_name"),                                       // user-facing label (nullable)
  status: text("status").notNull().default("connected"),                   // connected|error|disabled
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),           // last successful worker cycle (nullable)
  inboxCheckedAt: timestamp("inbox_checked_at", { withTimezone: true }), // last completed INBOX check, independent of the full walk
  authKind: text("auth_kind").notNull().default("password"),               // password|oauth
  // Mail 0023 — WHY a mailbox failed, not merely THAT it did. `status` alone was the whole
  // record, so Settings could only say "something went wrong" — a disk-full incident once stayed
  // opaque for hours. The worker reads the code and failure time to stop retrying stale
  // sign-ins. `errorDetail` IS NEVER A RAW ERROR STRING: a member of a
  // CLOSED allowlist held by the worker's classifier (an IMAP response code, a Node errno, a TLS
  // constant), checked at the single write site, because a throw out of the sync cycle can embed
  // message bytes and a login failure's server text can echo the credential. MEMBERSHIP, not
  // shape: imapflow derives `serverResponseCode` from the SERVER's own bracket atom, so a hostile
  // endpoint answering `NO [SECRETPASSWORD123]` passed the old regex and reached the Settings
  // pane. An unrecognised token stores NULL.
  errorCode: text("error_code"),                                           // a MAILBOX_ERROR_CODES member, or null
  errorDetail: text("error_detail"),                                       // allowlisted token, or null
  failedAt: timestamp("failed_at", { withTimezone: true }),                // when the outage or current sign-in rejection began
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
  retryAfter: timestamp("retry_after", { withTimezone: true }),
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
  takeoverAuthorizedAt: timestamp("takeover_authorized_at", { withTimezone: true }),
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
     install per kind — and `packages/organizer/src/lease.ts` scopes the Cloud id by environment precisely
     so that two Cloud deployments over one mailbox is a designed-for state. NULL means "we cannot
     say it is ours", and every caller must read it as NOT ours: the release matches on this id
     (`lease.ts`), so a category comparison cleared rows over claims it could not remove. */
  organizedByInstallId: text("organized_by_install_id"),
  organizedSince: timestamp("organized_since", { withTimezone: true }),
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
  organizeConsentedAt: timestamp("organize_consented_at", { withTimezone: true }),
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
  organizerEventAt: timestamp("organizer_event_at", { withTimezone: true }),
  organizerEventSeenAt: timestamp("organizer_event_seen_at", { withTimezone: true }),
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
  releaseRequestedAt: timestamp("release_requested_at", { withTimezone: true }),
  /**
   * Mail 0121 — WHY a standing stop has not finished (mail 0121). The release pass writes
   * `sibling_lapse` when the server holds a fresh claim under this install's id and a nonce it
   * never wrote — a restored image or clone — so the pane can say the doc's sentence instead of
   * rendering the refusal as an ordinary pending confirm for ever. The set is closed at the
   * writer; NULL everywhere else, and every site that spends, cancels or re-makes
   * {@link releaseRequestedAt} clears it in the same statement.
   */
  releaseRefusal: text("release_refusal"),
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
  organizerReleasedAt: timestamp("organizer_released_at", { withTimezone: true }),
  /**
   * Mail 0135 — when the WALL released this mailbox (`markMailboxReleased`, cause `account_parked`).
   * A person's release writes NULL, so this is the one fact that tells the two apart: the account
   * reading open again stamps a `join` over a marked reader (`organizer-park.ts`), and the promotion
   * or stand-down that spends the stamp clears it. Every writer of {@link organizerReleasedAt} names
   * this column too.
   */
  organizerParkedAt: timestamp("organizer_parked_at", { withTimezone: true }),
  /**
   * WHEN THIS INSTALL, READING, FIRST SAW NOBODY ORGANIZING THE MAILBOX — the start of the gap it
   * is looking at now, on the store's own clock (`coalesce`, so the earliest instant stands). A
   * look that finds a live holder clears it and so does a stand-down: the window is only ever the
   * current gap. `packages/organizer/src/gap-catchup.ts` counts it and files it only on a press.
   */
  gapSince: timestamp("gap_since", { withTimezone: true }),
  /** The letters in that window the person's rules would file, counted once; shown, never acted on alone. */
  gapLetters: integer("gap_letters"),
  /** The person pressed "File them" for the count in {@link gapLetters}; the next pass files that set or re-offers. */
  gapPressedAt: timestamp("gap_pressed_at", { withTimezone: true }),
  /**
   * Mail 0158 — the letters in that window from senders the gate does not know, which the same
   * press puts in the Screener. Written beside {@link gapLetters} (0 when none), cleared with it.
   */
  gapStrangers: integer("gap_strangers"),
  /**
   * Mail 0169 — the server's stamp (INTERNALDATE) on this install's claim at the start of its last
   * organizing drain that took mail in and finished the inbound backlog: where a hand-back's gap
   * window starts. Written by that drain, cleared with every role change; NULL = unknown.
   */
  organizedThrough: timestamp("organized_through", { withTimezone: true }),
  /**
   * Mail 0169 — the last instant this row said another install held the mailbox, on the store's
   * clock: written by every write that ends that held stretch (a look that finds the holder gone or
   * stopped, a promotion over it, a release past it, a stand-down to a verdict that is not `held`).
   * A letter this store took in by then was taken in while held, so a gap window never reaches it
   * by its clock allowance, nor a hand-back's start with no server stamp. NULL = never seen held.
   */
  heldElsewhereUntil: timestamp("held_elsewhere_until", { withTimezone: true }),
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
  foldersDisabledAt: timestamp("folders_disabled_at", { withTimezone: true }),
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
  // Mail 0098 — the signature's MARKUP half (0.16: Settings gained the compose editor's basic
  // formatting). THE AUTHORITY, and `signature` above is DERIVED from it: when this is non-NULL
  // the server wrote both columns in one statement from one value — `prepareOutboundBody` reduces
  // the posted markup to the compose grammar and renders the text half from what survives, the
  // same pair a `multipart/alternative` promises. Nothing writes `signature` by hand while this
  // is set, so the two cannot drift. NULL is "no markup in this signature" — every pre-column
  // row, and every signature typed without pressing a formatting control; those rows take the
  // pre-0.16 path unchanged, which is what lets every reader of `signature` (the phone's
  // plain-text composer among them) keep working with no knowledge of this. Bounded at the write
  // site with `signature`'s bound, not by a CHECK.
  signatureHtml: text("signature_html"),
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
  junkSweepRequestedAt: timestamp("junk_sweep_requested_at", { withTimezone: true }),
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
  inboundQuietSince: timestamp("inbound_quiet_since", { withTimezone: true }),
  inboundQuietDismissedAt: timestamp("inbound_quiet_dismissed_at", { withTimezone: true }),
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
  syncBlockedSince: timestamp("sync_blocked_since", { withTimezone: true }),
  // Filing can stay blocked across a subscription closure, which takes precedence in the sync status.
  organizerFolderBlockSince: timestamp("organizer_folder_block_since", { withTimezone: true }),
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
  syncRequestedAt: timestamp("sync_requested_at", { withTimezone: true }),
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
  smtpMaxSizeBytes: bigint("smtp_max_size_bytes", { mode: "number" }),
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
  smtpSizeProbedAt: timestamp("smtp_size_probed_at", { withTimezone: true }),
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
  initialImportCompletedAt: timestamp("initial_import_completed_at", { withTimezone: true }),
  /**
   * WHEN THIS INSTALL LAST SIGNED OUT OF THIS MAILBOX — the sign-out fence's durable half.
   *
   * Written in the same transaction as the credential delete; every writer that seals a password
   * records this value before it dials and re-reads it under this row's lock, so a value that
   * MOVED means a sign-out landed while the password was being checked. An in-memory epoch cannot
   * say that — it belongs to one process and a credential is on disk. NULL is "nobody has signed
   * out here". On this row rather than the credential's, which is what a sign-out deletes.
   */
  signedOutAt: timestamp("signed_out_at", { withTimezone: true }),
  /**
   * WHERE THIS MAILBOX LIVES, KEPT BY A SIGN-OUT (mail 0127). The sign-out removes every
   * credential row, and the server coordinates lived only in their `meta`; this is their
   * NON-SECRET half — `host`, `port`, `secure`, `user` per transport, never a password or a key —
   * written beside {@link signedOutAt} and merged under a credential write on a mailbox with no
   * row. NULL is "no sign-out kept anything"; `MailboxService.delete` clears it.
   */
  signedOutMeta: jsonb("signed_out_meta").$type<SignedOutMeta>(),
  /**
   * A PRESS OF "IMPORT SETTINGS" THE REQUEST COULD NOT FINISH (mail 0129), finished by the
   * organizer: the document's fingerprint (the ticket), when it was pressed, NULL or
   * 'imported'/'refused', and why a refusal. Written and read only by `profile-import-ask.ts`,
   * which closes both value sets; nulled by the mailbox erasure.
   */
  profileImportAskFingerprint: text("profile_import_ask_fingerprint"),
  profileImportAskAt: timestamp("profile_import_ask_at", { withTimezone: true }),
  profileImportAskOutcome: text("profile_import_ask_outcome"),
  profileImportAskReason: text("profile_import_ask_reason"),
  /**
   * WHEN A CYCLE LAST SAW THIS MAILBOX'S FIRST IMPORT STILL OWING MAIL (mail 0130). Written with a
   * `read_limited` block while `last_sync_at` is still NULL (read up to one of our ceilings), and
   * by every completed cycle that ends with a backlog while `initial_import_completed_at` is NULL.
   * The `sync_lag` alert reads it after `last_sync_at` and before `created_at`, so it counts only
   * before a cycle completed; search's coverage reads it as the import's clock past the first day.
   */
  syncProgressAt: timestamp("sync_progress_at", { withTimezone: true }),
  /**
   * THE MAILBOX'S OWN SENT FOLDER (mail 0132), beside {@link junkFolder}/{@link trashFolder} and on
   * their rule: the canonical path the attach resolved (`watchedSentFolder ?? sentFolder`),
   * re-written on every attach. Correspondent knowledge admits it as Sent beside the Sent-shaped
   * names, so a server that marks Sent under a name of its own counts. NULL is "the last attach
   * resolved none", and every row attached before this column until its next attach.
   */
  sentFolder: text("sent_folder"),
  /** Mail 0259: when a person last said what name this mailbox sends under, none included; NULL where nobody was asked. */
  senderNameDecidedAt: timestamp("sender_name_decided_at", { withTimezone: true }),
}, (t) => ({
  ixIdAccount: uniqueIndex("mailboxes_id_account_uq").on(t.id, t.accountId),
  // Mail 0161: the list read, the caller's mailboxes in id order. Prebuilt CONCURRENTLY on a server.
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
  // THREE LISTS THAT GROW, HELD TO A SHAPE AT REST (mail 0202): the reason a mailbox is disabled, the
  // reason its sync is blocked, and the kind of install that organizes it (below). Until 0202 each
  // was a member list in a CHECK, which a new word had to drop and re-add on this table and a device
  // could not carry at all. The members are enforced at the write door on every store
  // (`closed-sets.ts`); the database keeps the shape, one lower-case word, so no value a mail
  // server chose can reach a column the staff role reads. Declared here to keep the TS schema
  // honest; the constraints are created by the migration.
  ckDisabledReason: check("mailboxes_disabled_reason_shape", sql.raw(shapeCheck("disabled_reason"))),
  ckSyncBlockedReason: check("mailboxes_sync_blocked_reason_shape", sql.raw(shapeCheck("sync_blocked_reason"))),
  // THE CLOSED SET OF ROLES. `organizerRole` has no `is null` arm because the column is NOT NULL —
  // the set really is two members, and spelling a third state that cannot exist would invite a
  // reader to handle it. Members are `ORGANIZER_ROLES` (organizer-role.ts); a real-Postgres test
  // reconciles them against the constraint. Declared here to keep the TS schema honest; the
  // constraint is created by the migration.
  ckOrganizerRole: check(
    "mailboxes_organizer_role_closed",
    sql`${t.organizerRole} in ('organizer', 'reader')`,
  ),
  ckOrganizedByKind: check("mailboxes_organized_by_kind_shape", sql.raw(shapeCheck("organized_by_kind"))),
  // THE FIFTH . `organizerState` is the lease's occupancy as a reader cycle last saw
  // it; NULL is "we have not looked", which is every row until its first cycle.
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
export const mailboxCredentials = pgTable("mailbox_credentials", {
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  transport: text("transport").notNull(),                                  // 'imap'|'smtp'|'graph'
  secretEnc: text("secret_enc").notNull(),                                 // envelope-encrypted, base64url
  keyVersion: integer("key_version").notNull(),                            // KeyProvider KEK version
  meta: jsonb("meta"),                                                     // non-secret conn params (host/port/user/secure)
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  // The mailbox's account (mail 0201).
  accountId: uuid("account_id").notNull(),
}, (t) => ({ pk: primaryKey({ columns: [t.mailboxId, t.transport] }) }));

export const mailboxFolders = pgTable("mailbox_folders", {
  id: uuid("id").defaultRandom().primaryKey(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  folder: text("folder").notNull(),
  uidvalidity: bigint("uidvalidity", { mode: "bigint" }),
  uidnext: bigint("uidnext", { mode: "bigint" }),
  highestmodseq: bigint("highestmodseq", { mode: "bigint" }),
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
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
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
  budgetStopUid: bigint("budget_stop_uid", { mode: "bigint" }),
  budgetStopUidvalidity: bigint("budget_stop_uidvalidity", { mode: "bigint" }),
  // The mailbox's account (mail 0201).
  accountId: uuid("account_id").notNull(),
  // The bounded IMAP scan's resume position (mail 0228).
  scanNextUid: bigint("scan_next_uid", { mode: "bigint" }),
  scanResetAfter: text("scan_reset_after"),
}, (t) => ({
  ixIdMailbox: uniqueIndex("mailbox_folders_id_mailbox_uq").on(t.id, t.mailboxId),
  uq: unique().on(t.mailboxId, t.folder) }));

/**
 * User-commanded folder operations — mail 0074 (FOLDERS-SPEC.md stage 2). The folder verbs are
 * REAL IMAP writes in the user's own mailbox, and the API never opens IMAP — so it records the
 * COMMAND here, rings the doorbell, and the worker executes it inside the mailbox's serial cycle,
 * applies the database consequences, and DELETES the row. `folder_state`'s desired/observed split
 * lifted one level. `op` is CHECK-closed; `to_folder` is the rename target, NULL otherwise;
 * 'failed' + `error` is the honest refusal, carried to every client; UNIQUE(folder_id) — one
 * command in flight per folder, a second is a 409. A row is deleted on completion; `change_log`
 * carries the history.
 */
export const folderOps = pgTable("folder_ops", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  folderId: uuid("folder_id").notNull().references(() => mailboxFolders.id, { onDelete: "cascade" }),
  op: text("op").notNull(),           // 'create' | 'rename' | 'delete' — CHECK-closed (0074)
  toFolder: text("to_folder"),        // rename target; NULL otherwise — CHECK-paired (0074)
  status: text("status").notNull().default("pending"), // 'pending' | 'failed' — CHECK-closed
  /** Closed refusal code when `status = 'failed'` — a catalogue key, never provider text. */
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ uqFolder: unique().on(t.folderId) }));

/**
 * "NOT JUNK", as a COMMAND the organizer executes. The API never opens IMAP to APPLY organization,
 * and Junk is structurally outside the mirror (FOLDERS-SPEC.md §16.2) — so `folder_state`, which is
 * `messages`-row-bound, cannot carry this move at all. The press records a COORDINATE here and the
 * worker's `junkRescuePass` moves it to the place of the person's own rule for its sender, else to
 * INBOX, and DELETES the row.
 *
 * `folder_ops`' precedent: a repo-read pass reaches every composition that runs the sync. No
 * `kind` and no destination column — the table is the kind, the organizer asks the rules at the move — and no foreign key to
 * `messages`, which is the whole reason it exists. Never granted to the staff role.
 */
export const junkRescues = pgTable("junk_rescues", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  /** `mailboxes.junk_folder` AS IT STOOD AT THE PRESS — the source the move reads, never re-derived. */
  folder: text("folder").notNull(),
  uidvalidity: bigint("uidvalidity", { mode: "bigint" }).notNull(),
  // bigint (mail 0131): a UID is unsigned 32-bit; mode number keeps every reader's type.
  uid: bigint("uid", { mode: "number" }).notNull(),
  /** 'pending' | 'refused' — CHECK-closed by the migration. A refused row STAYS, so the window says so. */
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  /** NULL ⇒ due now, the `folder_state` backoff pair's rule (see its block below). */
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  /** `RECONCILE_REFUSAL_CLASSES` member or NULL — a CLASS, never the provider's own words. */
  lastErrorClass: text("last_error_class"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqLocator: unique("junk_rescues_locator_uq").on(t.mailboxId, t.folder, t.uidvalidity, t.uid),
  // IMMUTABLE, so it is on BOTH stores: a rescue is outstanding or the server would not take it,
  // and a landed one leaves no row — a third member would be a different design, not a wider set.
  ckStatus: check("junk_rescues_status_closed", sql`${t.status} in ('pending', 'refused')`),
  // The PARTIAL `(mailbox_id, next_attempt_at) WHERE status = 'pending'` due probe is created BY
  // THE MIGRATION: drizzle's `index()` has no partial form, and a non-partial index would make
  // every cycle walk the mailbox's whole refused history.
}));

export const messages = pgTable("messages", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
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
  date: timestamp("date", { withTimezone: true }),
  nativeLocator: jsonb("native_locator"),     // { folder, ref }
  noAi: boolean("no_ai").notNull().default(false),
  noForward: boolean("no_forward").notNull().default(false),
  noKb: boolean("no_kb").notNull().default(false),
  priority: boolean("priority").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // ── API display fields + threading (materialized into MessageDTO) ──
  threadId: uuid("thread_id").references(() => threads.id),
  unread: boolean("unread").notNull().default(true),
  /**
   * When this message stopped being unread (mail 0047) — STATE, the seen pill; since 2026-09-18 it
   * sorts nothing, and the one read that places a row is {@link openReadAt}. Written by the same
   * statement that flips {@link unread}: an instant when the flag goes false, NULL when it goes
   * back to true. A record OF the flag, never its source. NULL means "not known". No backfill: the
   * column records only real readings. No index; the server's keyset stays `(date, id)`.
   */
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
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
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  snippet: text("snippet").notNull().default(""),          // sensitivity-redacted preview (never an OTP)
  toAddresses: jsonb("to_addresses").notNull().default(sql`'[]'::jsonb`),   // EmailAddress[]
  ccAddresses: jsonb("cc_addresses").notNull().default(sql`'[]'::jsonb`),   // EmailAddress[]
  hasAttachments: boolean("has_attachments").notNull().default(false),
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
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  // `subject_tsv` (migration 0008) left with mail 0200. It is declared nowhere: a store whose
  // search pass still owes documents keeps the column until the search setup retires it, and the
  // one reader names it in SQL (`dialect/pg.ts`, the arm for letters without a document).
  /**
   * The honest arrival — the IMAP server's INTERNALDATE, NULL where the adapter could not say
   * (mail 0119). NOT `created_at`, which is when THIS mirror ingested the row and lies by months
   * for a backfilled mailbox. The one consumer is `materialize.ts`'s `sortAt`: a sender-written
   * `date` that disagrees with a KNOWN arrival beyond tolerance stops deciding the row's position
   * (mail 0119). No backfill: NULL means "not recorded" and the header keeps deciding, unchanged.
   * LAST in the literal, where the migration's ALTER appends it — twin parity compares order.
   */
  arrivedAt: timestamp("arrived_at", { withTimezone: true }),
  /**
   * THE OPEN READ — when this message was read in ohmail while its conversation was the
   * row open in the reader (`OhmailEngine.holdOpenRow`). Earlier places a row by max(arrival, this),
   * so a message opened, read and left takes the top. ONE non-null writer: `MessageService.markSeen`
   * with `openRead`, on rows that were unread, one conversation only. Every unread clears it (the
   * batch, the single PATCH, `applyExternalFlag`). NULL = arrival; no backfill, never from `lastReadAt`.
   * After `arrived_at` in the literal, where its migration's ALTER appends it — twin parity compares order.
   */
  openReadAt: timestamp("open_read_at", { withTimezone: true }),
  /**
   * THE IDENTITY FACT (mail 0148), written once at ingest by `commitChange`: NULL = never checked
   * (the backfill's question), `'none'` = checked and nothing found, `'impersonation'` = the name
   * claims a dictionary brand the address does not own, which `sender_check_brand` names. Closed by
   * `messages_sender_check_closed`. Appended after `open_read_at`, where the ALTER puts them.
   */
  senderCheck: text("sender_check"),
  senderCheckBrand: text("sender_check_brand"),
  /**
   * WHICH WRITER GAVE THE FACT (mail 0149): `'ingest'` when the message was stored, `'backfill'` for
   * a row stored before the fact existed (`writeSenderChecks`). NULL is a build older than the
   * column. The Screener's held-claim term never counts a backfilled row. Closed by
   * `messages_sender_check_by_closed`.
   */
  senderCheckBy: text("sender_check_by"),
  /**
   * MISSING ON THE MAIL SERVER (mail 0164): when ohmail found that the server holds no copy of this
   * letter it knows of, while the mirror still holds it. Set by the legacy News repair
   * (`repairLegacyNews`) on a letter with no live instance left; cleared when a copy is seen again.
   * The reaper never takes a row that carries it, so its body stays for a re-append. NULL = held.
   */
  serverMissingAt: timestamp("server_missing_at", { withTimezone: true }),
  /**
   * HELD FOR WANT OF CONFIRMATION (mail 0176): `true` when the gate placed this letter at the
   * Screener because its address is a company's own, nothing confirmed it (`auth_verdict` not
   * `pass`) and no person had consented to the address (`rules.ts#EvaluateRulesInput.ownedUnconfirmed`).
   * Written by the ingest and the gap catch-up's screen only; NULL otherwise. Read beside
   * `sender_check = 'impersonation'` by every reader of a held claim.
   */
  unconfirmedHold: boolean("unconfirmed_hold"),
  /**
   * THE RECIPIENTS' KEY, STORED (mail 0208): `<account>:<lower(address)>` for each To and Cc address,
   * generated by the database from mail 0154's frozen function (`messages_recipient_keys`) on every
   * insert and every change of To or Cc. No writer names it, and one that tries is refused. The
   * search's recipient filter reads it through its GIN (`Dialect.search.recipient`). The server's
   * only: a device's store keeps the side table its triggers fill (`messageRecipients`, its 0154).
   * LAST in the literal, where the entry's ALTER appends it.
   */
  recipientKeys: text("recipient_keys").array().generatedAlwaysAs(sql`messages_recipient_keys(account_id, to_addresses, cc_addresses)`),
}, (t) => ({
  ixIdAccount: uniqueIndex("messages_id_account_uq").on(t.id, t.accountId),
  ckSenderCheck: check("messages_sender_check_closed", sql`${t.senderCheck} in ('none', 'impersonation')`),
  ckSenderCheckBy: check("messages_sender_check_by_closed", sql`${t.senderCheckBy} in ('ingest', 'backfill')`),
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
  // Mail 0200: the read flag left this index. A flag that flips with every letter read churned
  // it, and the unread count is bounded by the two leading columns already.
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
    sql`substring(lower(${t.fromAddress}) from position('@' in lower(${t.fromAddress})) + 1)`,
    t.id,
  ),
  // Mail 0208: the recipients' key, by the column. The key carries the account, so no other column
  // leads; the pending list bounded as mail 0154's expression index bounded it, which this replaces.
  ixRecipientKeys: index("messages_recipient_keys_column_idx").using("gin", t.recipientKeys).with({ gin_pending_list_limit: 256 }),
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
export const messageInstances = pgTable("message_instances", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  folder: text("folder").notNull(),
  uidvalidity: bigint("uidvalidity", { mode: "bigint" }).notNull(),
  // bigint (mail 0131): a UID is unsigned 32-bit; mode number keeps every reader's type.
  uid: bigint("uid", { mode: "number" }).notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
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
export const messageFailures = pgTable("message_failures", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  folder: text("folder").notNull(),
  uidvalidity: bigint("uidvalidity", { mode: "bigint" }).notNull(),
  // bigint (mail 0131): a UID is unsigned 32-bit; mode number keeps every reader's type.
  uid: bigint("uid", { mode: "number" }).notNull(),
  /** `MessageFailureCode`. A CHECK in the migration closes the set — see the file's header. */
  code: text("code").notNull(),
  attempts: integer("attempts").notNull().default(0),
  /** The build that last attempted this UID. `IS DISTINCT FROM` the running one ⇒ due. */
  attemptedVersion: text("attempted_version"),
  firstFailedAt: timestamp("first_failed_at", { withTimezone: true }).defaultNow().notNull(),
  lastFailedAt: timestamp("last_failed_at", { withTimezone: true }).defaultNow().notNull(),
  /** NULL ⇒ no CLOCK-scheduled retry. The version arm still applies. */
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  /** Ingested, or gone from the server, or void under a new epoch. History from here on. */
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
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
export const folderState = pgTable("folder_state", {
  id: uuid("id").defaultRandom().primaryKey(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  desiredFolder: text("desired_folder").notNull(),
  observedFolder: text("observed_folder").notNull(),
  lastSetBy: text("last_set_by").notNull(),   // 'us' | 'external'
  reconcileStatus: text("reconcile_status").notNull().default("pending"),
  conflict: boolean("conflict").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** Refusals recorded for this move. See the block above. */
  attempts: integer("attempts").notNull().default(0),
  /** NULL ⇒ due now. See the block above. */
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  /**
   * WHY the last attempt was refused — one of `refused | no_such_folder | read_only |
   * over_quota`, NULL while no refusal stands. A CLASS, not the free text the block above
   * forbids; {@link RECONCILE_REFUSAL_CLASSES} in `packages/organizer/src/sync.ts` holds the mapping and
   * the CHECK's membership. Written by the deferral and cleared by a fresh intent (mail 0163's
   * trigger, on any change of `desired_folder`), alongside the schedule pair — one group, because a class without its schedule is a reason for nothing and a
   * schedule without its class is the sentence this column exists to end. A TRANSPORT failure
   * writes NEITHER: an unreachable mail host is not this message's refusal.
   */
  lastErrorClass: text("last_error_class"),
  /**
   * Where a deleted message came from — the origin a restore puts it back to (mail 0099). Written
   * by the DELETE verb alone: the value is `observed_folder` as it stood at the press; NULL when
   * that already equalled Trash. CLEARED BY EVERY NON-TRASH DESIRED WRITE: a message filed out of
   * Trash and later deleted elsewhere must not inherit its previous life's origin;
   * `upsertDesired` takes the value as an argument, so a caller cannot write `desired_folder`
   * without saying what this becomes. A path, never trusted: `restore` resolves it and falls back
   * to INBOX — no CHECK, no FK. Settings' "Leave them where they are" clears it too. NOT a
   * `change_log` read: the log has a retention horizon — a restore would work for a week, then
   * silently stop.
   */
  trashedFrom: text("trashed_from"),
  /**
   * When the person PUT BACK the Screener's automatic filing of this message (mail 0138). The
   * undo moves it to the gate through the ordinary move door, whose `last_set_by = 'us'` the
   * auto-apply candidate statement admits; this is that statement's sixth exclusion, so the pass
   * never files the message again. Written by the undo and by Settings' "Leave them where they
   * are" (`mailbox-filings.ts`), never cleared.
   */
  autoFilingUndoneAt: timestamp("auto_filing_undone_at", { withTimezone: true }),
  /**
   * When a DECISION about this message's placement was placed (mail 0145): the press's floor (the
   * server clock minus the press age) when the request carried one, else the server's now. A press
   * replayed past its idempotency record is refused when this is later than its floor. NULL admits
   * (rows decided before the column). Of the worker's observations only the adoption of a move made
   * in another mail client writes it: a lower bound of when the person moved it, or NULL.
   */
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  /**
   * The message's account (mail 0201): a row can never hang under another account's letter, and
   * every writer names it. It replaced `outstanding_account_id`, a copy two triggers kept while
   * the row was pending.
   */
  accountId: uuid("account_id").notNull(),
  /** Consent source for a placement made through a thread or its generated sender rule. */
  admissionThreadId: uuid("admission_thread_id"),
  admissionRuleId: uuid("admission_rule_id"),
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
  // covering index the page's construction sorts deployment-wide folder state before the LIMIT
  // applies, which is the read that cost the 0.19.0 drain its whole invocation.
  ixDesiredUpdated: index("folder_state_desired_updated_idx")
    .on(t.desiredFolder, t.updatedAt, t.messageId),
  // Mail 0160: the mailbox poll's outstanding filings, by account. Prebuilt CONCURRENTLY on a server.
  ixOutstanding: index("folder_state_outstanding_idx")
    .on(t.accountId, t.messageId)
    .where(sql.raw(OUTSTANDING_FILING_WHERE)),
  // Mail 0181: the reconcile poll's pending rows, by account and then in its queue order. Prebuilt
  // CONCURRENTLY on a server.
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
export const flagState = pgTable("flag_state", {
  id: uuid("id").defaultRandom().primaryKey(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  desiredSeen: boolean("desired_seen").notNull(),
  observedSeen: boolean("observed_seen").notNull(),
  lastSetBy: text("last_set_by").notNull(),   // 'us' | 'external'
  reconcileStatus: text("reconcile_status").notNull().default("pending"),
  /** A STORE of ours left and its answer was lost; `observed_seen` is in doubt. */
  conflict: boolean("conflict").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** Refusals recorded for this `\Seen` write — `folder_state`'s pair, same rules. */
  attempts: integer("attempts").notNull().default(0),
  /** NULL ⇒ due now. See the block above `folderState`. */
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  /** When a read-state DECISION was placed (mail 0145) — `folder_state.decided_at`'s pair. */
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  /** The message's account (mail 0201): `folder_state.account_id`'s pair. */
  accountId: uuid("account_id").notNull(),
}, (t) => ({
  uqMessage: unique().on(t.messageId),
  // Mail 0181: the folder queue's twin.
  ixPendingQueue: index("flag_state_pending_queue_idx")
    .on(t.accountId, t.updatedAt, t.messageId)
    .where(sql.raw(`"reconcile_status" = 'pending'`)),
}));

export const rules = pgTable("rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  kind: text("kind").notNull(),               // 'sender' | 'domain' | 'header'
  match: text("match").notNull(),
  destination: text("destination").notNull(), // one of the six canonical folders
  priority: integer("priority").notNull().default(0),
  provenance: text("provenance").notNull().default("manual"), // manual | migrated | promoted
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // ── RuleDTO.stats ──
  hits: integer("hits").notNull().default(0),
  lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
  demotions: integer("demotions").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),

  /**
   * Mail 0034 — applying a rule to mail that is ALREADY filed. The default: creating a rule
   * applies it to all messages, future and previous. `retro_requested_at` set with
   * `retro_done_at` NULL is the ONE definition of owed work. `retro_done_at` is written LAST
   * (claiming first makes a crash permanent); re-running is safe because the candidate query is
   * the idempotency. `retro_cursor` is the resume point, ACCOUNT-scoped. Known limit:
   * `messages.id` is a random UUID, so a message ingested after the cursor passed its id is
   * skipped forever — acceptable; a rule routes new mail at arrival. `retro_moved` is reported,
   * not read. These columns ship to the desktop engine where nothing writes them yet.
   */
  retroRequestedAt: timestamp("retro_requested_at", { withTimezone: true }),
  retroDoneAt: timestamp("retro_done_at", { withTimezone: true }),
  retroCursor: uuid("retro_cursor"),
  retroMoved: integer("retro_moved").notNull().default(0),


  /**
   * Mail 0050 — a second term on a sender rule: the SUBJECT. One sender sends two kinds of mail
   * (`info@` is the invoice AND the nightly alert), and a sender rule could only file all of it
   * together. NULL is the resting state, "no subject term"; there is no backfill and can never be
   * one: a term invented for an existing rule would NARROW a decision the user made about a whole
   * sender. A CONJUNCTION: `matches` reads it as an extra term, so a present term can only make a
   * rule fire LESS often; an older engine keeps matching on the sender alone. It changes the
   * ORDER: a subject-carrying rule OUTRANKS a bare rule for the same address. The CHECK forbids
   * empty and whitespace-only; the 200-char ceiling refuses a haystack as a needle.
   */
  subjectContains: text("subject_contains"),

  /**
   * Mail 0052 — the other half of the same requirement: the MESSAGE TEXT. Some senders write the
   * SAME subject on every message and put the distinguishing text in the body; the same
   * conjunction one field deeper. The 0050 comment holds: NULL is the resting state, no backfill
   * ever, an extra term above the kind switch, the CHECK makes NULL the only spelling of "no
   * term". The haystack is the canonical PLAIN TEXT — `NormalizedMessage.textBody`,
   * byte-identical to `message_bodies.text`, which the retro passes read back, so arrival and
   * retro consult the SAME haystack. A body not on disk reads as `""`, satisfying no term —
   * fail-closed. Rank: both terms, subject-only, body-only, bare. Same 200-char ceiling.
   */
  bodyContains: text("body_contains"),

  /**
   * WHEN THE OWNER PRESSED TO RELEASE MAIL THIS RULE NEVER REACHED (mail 0107).
   *
   * Mail an install adopted at the screening gate is recorded as a placement no pass may revisit,
   * so it stays at the gate behind a rule its owner already wrote. This column is the press that
   * says otherwise, and it is a NARROW licence rather than a flag: `rule-retro` reads it to admit
   * `'external'` rows STILL AT THE GATE, and nowhere else — outside the gate, and for every rule
   * without it, a hand placement still wins. NULL is the resting state and there is no backfill,
   * because a press nobody made is not a press.
   *
   * LAST, and that is physical rather than editorial: both stores APPEND an added column, so a
   * declaration anywhere else describes an order no migrated database has (`schema-twin-parity`
   * compares order, and `sqlite-baseline` reads it back off `PRAGMA table_info`).
   */
  releaseHeldAt: timestamp("release_held_at", { withTimezone: true }),
  /**
   * WHEN A PERSON MADE THIS DECISION (mail 0128) — NULL for every rule a pass or an import wrote.
   * Stamped only by `applyScreenerDecision` for a press (the HTTP decide, a reader's request), never
   * by the auto-act pass. The automatic unsubscribe pass acts only for a sender such a rule screens
   * out (`senderScreenedOutByPersonSql`), so an undo, a retarget or a disable ends it with the rule.
   * LAST, for the reason above.
   */
  personDecidedAt: timestamp("person_decided_at", { withTimezone: true }),
  /**
   * THE LAST READER PRESS SETTLED ON THIS ROW WITHOUT WRITING IT (mail 0159) — the press's
   * `decidedAt`. A reader's create that finds the row already as it asks changes nothing, so
   * `updated_at` cannot order an older press the belt settles later (at a leave) below it; this
   * does. Written only by the belt (`settleReaderRuleRows`) and read only by its ordering; on no
   * DTO, no document and no delta. NULL is the resting state, no backfill. LAST, for the reason above.
   */
  settledPressAt: timestamp("settled_press_at", { withTimezone: true }),
  /**
   * A RULES-PAGE CHANGE RE-FILES THE RULE'S OWN PILE (mail 0167): `refile_from` is the canonical place
   * the walk takes mail from, `refile_at` the press. A walk is a refile walk only while
   * `refile_at = retro_requested_at` (`rule-key.ts#isRefileRun`); any other writer that starts a walk
   * moves `retro_requested_at` and lifts it. NULL is the resting state, no backfill. LAST, as above.
   */
  refileFrom: text("refile_from"),
  refileAt: timestamp("refile_at", { withTimezone: true }),
  // NULL leaves provenance to older Screener records.
  byOhmail: boolean("by_ohmail"),
  /**
   * THE CONVERSATION THIS SENDER WAS LET IN THROUGH (mail 0243): written only by the thread-admission
   * pass (`@trafficflow/organizer#screenerThreadAdmissionPass`) for a sender who replied in a
   * conversation the person had accepted into the Ohbox. NULL for every other rule, and cleared by
   * nothing: a person's later press on the sender stamps `person_decided_at`, which ends the link (an
   * undo of the conversation's acceptance leaves that sender as the person set them). LAST, as above.
   */
  admittedThreadId: uuid("admitted_thread_id"),
  // When the current route took effect. Older rows fall back to their last edit.
  routeUpdatedAt: timestamp("route_updated_at", { withTimezone: true }),
}, (t) => ({
  ixIdAccount: uniqueIndex("rules_id_account_uq").on(t.id, t.accountId),
  /**
   * The owed-work probe, run once per account per worker cycle. Without it that is a full scan
   * of `rules` on every cycle for every account; partial, so the index holds only the rules that
   * are actually owed — which is zero rows in the steady state.
   */
  ixRetroOwed: index("rules_retro_owed_idx").on(t.accountId)
    .where(sql`${t.retroRequestedAt} is not null and ${t.retroDoneAt} is null`),
  // Mail 0144 — the same key over EVERY row, paused included: the one read of a graduation asks
  // whether a person decided under a sender's key (`routeIsLearned`), and a pause is a decision.
  ixAccountKey: index("rules_account_key_idx").on(t.accountId, ruleMatchKeySql(t.match)),
  ixAdmittedThread: index("rules_account_admitted_thread_idx").on(t.accountId, t.admittedThreadId)
    .where(sql`${t.admittedThreadId} is not null`),
}));

export const contacts = pgTable("contacts", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  address: text("address").notNull(),         // lowercased sender address = "known sender"
  // ── Migration 0010: user-editable display name for the reference
  // card (PATCH /contacts/:id { name }). Nullable — a contact begins as a bare
  // address the pipeline recorded; the user may later name it. ──
  name: text("name"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * Who made the row (mail 0148): `'person'` for a person's act (a send, a press, Not junk, a
   * Sent copy), `'inferred'` for an automatic admission (a pass, a reply-arm correspondent).
   * NULL is every row older than the column and reads as `'person'`, the permissive default.
   */
  source: text("source"),
}, (t) => ({
  ixIdAccount: uniqueIndex("contacts_id_account_uq").on(t.id, t.accountId),
  uq: unique().on(t.accountId, t.address) }));

/**
 * THE ADDRESSES A MAILING LIST POSTS AS (mail 0150): every `mailto:` the `List-Post` of a stored
 * inbound message names (`@trafficflow/core#listPostAddresses`), unless that message failed
 * authentication. Anyone on a list writes as its address, so no contact or rule is consent for a
 * company claim under it; `consented_brands` holds the brands a person's own press admitted there.
 * Written by ingest and the one-time backfill; deleted only with the account. A consent reset
 * empties the brands and keeps the row.
 */
export const listAddresses = pgTable("list_addresses", {
  accountId: uuid("account_id").notNull(),
  address: text("address").notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  consentedBrands: jsonb("consented_brands").notNull().default(sql`'[]'::jsonb`),   // string[]
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.address] }) }));

export const auditLog = pgTable("audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  action: text("action").notNull(),
  payload: jsonb("payload"),
  inverse: jsonb("inverse"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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

export const accountSyncState = pgTable("account_sync_state", {
  accountId: uuid("account_id").primaryKey(),           // one row per account; the seq source of truth
  nextSeq: bigint("next_seq", { mode: "bigint" }).notNull().default(sql`0`),
  /**
   * THE RETENTION FLOOR (mail 0122). Every `change_log` seq at or below it may have been
   * compacted by the retention pass (`retention.ts` — churn, tombstones, dead entities; each
   * live entity's first row and the user-wins moves stay), so a resuming cursor at or below it
   * cannot replay exactly and `getChanges` answers 410 cursor_expired. Raised BEFORE any delete,
   * monotone; 0 = nothing pruned. LAST, physically: both stores APPEND an added column.
   */
  prunedThroughSeq: bigint("pruned_through_seq", { mode: "bigint" }).notNull().default(sql`0`),
});

export const changeLog = pgTable("change_log", {
  accountId: uuid("account_id").notNull(),
  seq: bigint("seq", { mode: "bigint" }).notNull(),     // assigned via allocateSeq(tx, accountId); PART OF PK
  entityType: text("entity_type").notNull(),            // EntityType (message|thread|routing_decision|approval|…)
  entityId: uuid("entity_id").notNull(),
  op: text("op").notNull(),                             // create|update|move|delete
  meta: jsonb("meta"),                                  // move: {from,to}; else null
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.accountId, t.seq] }),    // covers the `WHERE account_id=$ AND seq>$ ORDER BY seq` scan
  /**
   * THE OHBOX-TIDY USER-WINS PROBE (mail 0043). The backlog re-route pass excludes any message the
   * user has ever moved back INTO the Ohbox — an in-app drag writes exactly this row
   * (`message-service.ts#move`), and it is the only durable record of that intent, which is why
   * the retention pass EXEMPTS exactly these rows (`retention.ts` — compaction may not eat a
   * user's "leave it in the Ohbox"). Without this partial index that `NOT EXISTS` is a full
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

export const threads = pgTable("threads", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  subject: text("subject").notNull().default(""),
  participants: jsonb("participants").notNull().default(sql`'[]'::jsonb`),  // EmailAddress[]
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  muted: boolean("muted").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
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
  ixIdAccount: uniqueIndex("threads_id_account_uq").on(t.id, t.accountId),
  ix: index("threads_account_last_message_idx").on(t.accountId, t.lastMessageAt),
  // Declared here to keep the TS schema honest; the index is created by mail 0026 and a test
  // diffs this declaration against the real catalog.
  uqRoot: uniqueIndex("threads_account_root_header_uq").on(t.accountId, t.rootMessageIdHeader),
}));

/** A citation follows its message through conversation moves. The cited letter can arrive later. */
export const messageThreadCitations = pgTable("message_thread_citations", {
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull(),
  citedId: text("cited_id").notNull(),
  priority: integer("priority").notNull(),
}, (t) => ({
  pk: primaryKey({ name: "message_thread_citations_pk", columns: [t.accountId, t.citedId, t.messageId] }),
  order: uniqueIndex("message_thread_citations_order_uq").on(t.messageId, t.priority),
  length: check("message_thread_citations_length", sql`octet_length(${t.citedId}) between 1 and 998`),
  message: foreignKey({
    name: "message_thread_citations_message_fk", columns: [t.messageId, t.accountId], foreignColumns: [messages.id, messages.accountId],
  }).onDelete("cascade"),
}));

export const messageBodies = pgTable("message_bodies", {
  id: uuid("id").defaultRandom().primaryKey(),
  messageId: uuid("message_id").notNull().references(() => messages.id),  // 1:1
  text: text("text").notNull().default(""),             // the FULL original body text (no redaction)
  html: text("html"),
  headers: jsonb("headers").notNull().default(sql`'{}'::jsonb`),
  loadedRemoteContent: boolean("loaded_remote_content").notNull().default(false),
  /**
   * Mail 0062: why this row holds no content — the storage cap's honest marker. NULL for every
   * ordinarily stored body. `'storage_cap'` means the body left the hosted store because of the
   * cap — almost always an EVICTED husk. The row keeps real `headers` (the organizing passes read
   * them), and the message on the IMAP server is UNTOUCHED. A marker and not "no row": no-row is
   * indistinguishable from "not yet mirrored"; the DTO must say WHY the text is empty; a future
   * restore is an UPDATE with this as its predicate. Repair passes SKIP non-null rows. Mail 0065
   * adds `'junk_filed'` and `'expunged'`, mail 0134 `'too_large'` (ingested from its header
   * block); an already-withheld row keeps its first reason. A letter gone from the server keeps
   * seven of its header lines (`gone-letter-headers.ts`).
   */
  withheldReason: text("withheld_reason"),
  // `body_tsv` (migration 0008, trigger-kept since mail 0140) left with mail 0200, as
  // `messages.subject_tsv` did: declared nowhere, standing only on a store that still owes
  // search documents.
  /** The message's account (mail 0201): `folder_state.account_id`'s pair. */
  accountId: uuid("account_id").notNull(),
  /** Whether the account’s consent has been published to its cached mirrors. */
  remoteContentPublished: boolean("remote_content_published").notNull().default(false),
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
export const accountStorage = pgTable("account_storage", {
  accountId: uuid("account_id").primaryKey(),
  // bigint: a mailbox measured in bytes outruns int4 at 2 GiB, which is an ordinary mailbox.
  bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  // ── Mail 0166: the counter's facts, kept by the counter's own writers (`storage.ts`). ──
  /** The last check of `bytes` against the stored letters; NULL until the first recount. */
  recountedAt: timestamp("recounted_at", { withTimezone: true }),
  /** `bytes` as it stood at that check minus the real sum: what had drifted. */
  recountDrift: bigint("recount_drift", { mode: "number" }),
  /** Letters whose text ohmail does not hold for space (`withheld_reason = 'storage_cap'`), now. */
  huskedForSpace: integer("husked_for_space").notNull().default(0),
  /** The first and latest time a trim emptied a letter's text for space; NULL is "not recorded". */
  firstHuskedAt: timestamp("first_husked_at", { withTimezone: true }),
  lastHuskedAt: timestamp("last_husked_at", { withTimezone: true }),
  /**
   * The first day of the month after the newest letter the trim emptied: every letter dated from it
   * keeps its text, but for the `withheldOnArrival` ones. A letter withheld on arrival never moves it.
   */
  keptFrom: date("kept_from", { mode: "string" }),
  /**
   * Of `huskedForSpace`, the letters stored without their text because they arrived while the storage
   * was full, dated on or after `kept_from` (every such letter while it is unset). Only ever counted
   * up on arrival, set by the recount, or clamped to `huskedForSpace`, so never below zero.
   */
  withheldOnArrival: integer("withheld_on_arrival").notNull().default(0),
  blockedAtCap: bigint("blocked_at_cap", { mode: "number" }),
}, (t) => ({
  // Declared here so the ORM's view matches the journal; created by mail 0062, which carries
  // the argument. The floor of last resort: no app-side decrement (the repair passes' clamped
  // deltas) can COMMIT a negative byte count.
  ckBytesNonNegative: check("account_storage_bytes_nonneg", sql`${t.bytes} >= 0`),
  // Mail 0166: the erase's decrement is clamped too; this is the same floor for the count.
  ckHuskedNonNegative: check("account_storage_husked_nonneg", sql`${t.huskedForSpace} >= 0`),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Routing / approvals / triage. Delta-visible entity tables that
// SyncService re-materializes at read time.
// ─────────────────────────────────────────────────────────────────────────────

export const routingDecisions = pgTable("routing_decisions", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  inputProvenance: text("input_provenance").notNull(),  // 'rule'|'header'|'screener'|'ai'
  matchedRuleId: uuid("matched_rule_id"),
  destination: text("destination").notNull(),           // a Destination
  confidence: real("confidence"),        // 0..1 (AI) or null (deterministic)
  rationale: text("rationale"),
  spam: boolean("spam").notNull().default(false),
  status: text("status").notNull(),                     // auto_applied|pending_approval|approved|rejected
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * On a stored SUGGESTION only: when the act on suggestions tried to file this sender
   * and was refused, and why (`SCREENER_ACT_REFUSALS`). NULL on every other row. Cleared by the
   * next successful act; a new buy replaces the row. `ADD COLUMN` appends.
   */
  actRefusedAt: timestamp("act_refused_at", { withTimezone: true }),
  actRefusal: text("act_refusal"),
  /**
   * Mail 0156 — on a stored SUGGESTION only: the sender check's code that capped it, or `none`
   * (`@trafficflow/core#SenderReasonCode`). The act on suggestions writes a standing deny rule only
   * on a reason about the sender's own letter. NULL: stored before the column, or not a suggestion;
   * read as "may not rule". No CHECK: the reader fails closed on a value it does not know. Not on the
   * wire, not granted to staff. LAST.
   */
  senderReason: text("sender_reason"),
  screenerTopic: text("screener_topic"),
}, (t) => ({
  ixIdAccount: uniqueIndex("routing_decisions_id_account_uq").on(t.id, t.accountId),
  ix: index("routing_decisions_account_message_idx").on(t.accountId, t.messageId),
  ckActRefusal: check("routing_decisions_act_refusal_closed",
    sql`${t.actRefusal} in ('account_erased', 'not_organizer', 'mailbox_removed', 'store_fault')`),
}));

export const approvals = pgTable("approvals", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  kind: text("kind").notNull(),                         // 'routing' (current); draft_send / workflow_action (later kinds)
  messageId: uuid("message_id"),
  routingDecisionId: uuid("routing_decision_id"),
  action: text("action").notNull(),
  summary: text("summary").notNull().default(""),
  payload: jsonb("payload"),                            // executable payload
  confidence: real("confidence"),
  status: text("status").notNull().default("pending"),  // pending|approved|rejected|expired
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ix: index("approvals_account_status_idx").on(t.accountId, t.status),
  // Mail 0136 — "did the user decide an approval about this message?", asked per held row.
  ixAccountMessage: index("approvals_account_message_idx").on(t.accountId, t.messageId)
    .where(sql`${t.messageId} is not null`),
}));

export const messageStates = pgTable("message_states", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  // none|reply_later|set_aside|bubbled_up|muted|resurfaced. `resurfaced` is NOT a bottom pile —
  // it pins the row at the top of the Ohbox, and it is written both by the worker's bubble-up
  // pass when a schedule comes due and directly by "Resurface now". Free text, no CHECK: the
  // closed set lives in `services/src/dto/types.ts#TriageState`.
  state: text("state").notNull().default("none"),
  // Set for state='bubbled_up' and NULL for every other state, including 'resurfaced' — the
  // worker's due-scan selects on this column, so a date left on a resurfaced row is a second
  // flip waiting to happen.
  bubbleUpAt: timestamp("bubble_up_at", { withTimezone: true }),
  setAt: timestamp("set_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** When a triage DECISION was placed (mail 0145) — `folder_state.decided_at`'s pair. */
  decidedAt: timestamp("decided_at", { withTimezone: true }),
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

export const graduations = pgTable("graduations", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  patternKey: text("pattern_key").notNull(),       // e.g. "sender:a@b.com→INBOX" | "domain:b.com→Feed"
  action: text("action").notNull().default("route"),
  positives: integer("positives").notNull().default(0),
  negatives: integer("negatives").notNull().default(0),
  graduated: boolean("graduated").notNull().default(false),
  graduatedAt: timestamp("graduated_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ uq: unique().on(t.accountId, t.patternKey, t.action) }));

// ─────────────────────────────────────────────────────────────────────────────
// Learning signals. Every learning-relevant action
// (screener yes/no, approval approve/reject, adopted external move) is captured
// here EXACTLY once, deduped by `triggeringActionId`. The UNIQUE
// (accountId, triggeringActionId) + ON CONFLICT DO NOTHING is the dedup gate:
// a graduation counter is advanced only when a signal is NEWLY inserted, so a
// replayed action never double-counts.
// ─────────────────────────────────────────────────────────────────────────────

export const learningSignals = pgTable("learning_signals", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  triggeringActionId: text("triggering_action_id").notNull(),  // "screener:<id>" | "approval:<id>" | "move:<msgId>:<seq>"
  kind: text("kind").notNull(),                                // 'screener'|'approval'|'override'|'external_move'
  senderAddress: text("sender_address"),
  senderDomain: text("sender_domain"),
  destination: text("destination"),                            // a Destination
  label: text("label").notNull(),                              // 'positive'|'negative'
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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

/** Durable data and billing progress for an erased account. */
export interface AccountErasureProgress {
  warnedFor: string | null;
  drainsRefunds: boolean;
  billing: "pending" | "none" | "cancelled" | "cancel_failed";
  billingLease: string | null;
  billingRetryAt?: string | null;
  billingAttempts?: number;
  complete: boolean;
  finished: string[];
  deleted: Record<string, number>;
  redacted: Record<string, number>;
  stagingTicketsExpired: number;
  retainedPending: number;
}

export const accounts = pgTable("accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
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
  aiEnabled: boolean("ai_enabled").notNull().default(true),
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
  aiAnsweredAt: timestamp("ai_answered_at", { withTimezone: true }),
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
  erasedAt: timestamp("erased_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  erasureProgress: jsonb("erasure_progress").$type<AccountErasureProgress>(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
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
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ixIdAccount: uniqueIndex("users_id_account_uq").on(t.id, t.accountId),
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

export const devices = pgTable("devices", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(),                    // 'web' | 'macos'
  label: text("label").notNull().default(""),
  ip: text("ip").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  // mail 0064 — when this device's `/sync` read last reached the horizon (`hasMore: false`).
  // NULL = never completed a drain. Stamped by the API's sync route alone, throttled in the
  // statement; the `device_sync_stale` alert reads it. Never projected into a DTO.
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  // mail 0209 — the device whose session handed this one its sign-in on the same phone, or NULL. A reuse sweep and a
  // take-back of that device end this one too. No foreign key; never projected into a DTO.
  handedOffFrom: uuid("handed_off_from"),
  // mail 0212 — when a person took this device back in Devices, or NULL: a device that signed itself out, was
  // replaced by a newer sign-in, or was ended by a sweep or a factor change carries none. Stamped once, after the
  // take-back committed (`device-doorbell.ts`), never cleared. The settings record counts the rows that carry it;
  // the instant itself is never projected into a DTO.
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => ({
  ixIdAccount: uniqueIndex("devices_id_account_uq").on(t.id, t.accountId),
  ixUser: index("devices_user_idx").on(t.userId) }));

export const sessions = pgTable("sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  deviceId: uuid("device_id").references(() => devices.id),
  familyId: uuid("family_id").notNull(),           // refresh-token family (reuse detection)
  accessTokenHash: text("access_token_hash"),
  // Privilege scope: 'full' = a completed two-factor login.
  // 'enrollment' = the short-lived password-only session minted at register (or at
  // a re-entry login by a user with ZERO enrolled 2FA methods). It reaches only the
  // `enrollmentOk` routes and is REVOKED the moment a first factor is enrolled.
  // CHECK-constrained to those two values so an unknown scope cannot exist.
  scope: text("scope").default("full").notNull(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
  refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }).notNull(),
  lastTwofaAt: timestamp("last_twofa_at", { withTimezone: true }),   // step-up 5-min window
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  // mail 0070 — when this session's `/sync` read last reached the horizon (the empty tail).
  // NULL = never completed a drain. The per-SESSION twin of `devices.last_synced_at` (0064):
  // a deviceless install (the browser-door desktop, a plain web tab) has no device row, so
  // this is the only place its convergence can be recorded. Stamped by the API's sync route
  // alone, throttled in the statement; the `session_sync_stale` alert reads it beside
  // `last_seen_at` (still requesting + not converging = a wedged mirror). Never in a DTO.
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
}, (t) => ({
  ixIdAccount: uniqueIndex("sessions_id_account_uq").on(t.id, t.accountId),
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
export const refreshTokens = pgTable("refresh_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  sessionId: uuid("session_id").notNull().references(() => sessions.id),
  familyId: uuid("family_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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
export const pairingTokens = pgTable("pairing_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  createdByUserId: uuid("created_by_user_id").references(() => users.id),
  grant: text("grant").notNull(),                  // 'invite' | 'device-pair' | 'app-handoff' (CHECK in 0059, 0209)
  tokenHash: text("token_hash").notNull(),         // sha256(raw); the raw value is never at rest
  label: text("label").notNull().default(""),      // device-pair: becomes the device row's label
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * The creator's account (mail 0201); NULL exactly when there is no creator (the first setup
   * token), which a CHECK holds on a server.
   */
  accountId: uuid("account_id"),
  /**
   * mail 0209 — an `app-handoff` code's binding: the receiver's SHA-256 challenge (the redeem must present its
   * verifier), and the device of the session that minted it (the code is spent only while that session lives). A
   * CHECK holds both present exactly for that grant.
   */
  challengeHash: text("challenge_hash"),
  handoffFromDeviceId: uuid("handoff_from_device_id"),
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

export const idempotencyKeys = pgTable("idempotency_keys", {
  accountId: uuid("account_id").notNull(),
  key: text("key").notNull(),
  requestHash: text("request_hash").notNull(),          // sha256(method\npath\nrawBody) hex
  responseStatus: integer("response_status").notNull(),
  responseJson: jsonb("response_json").notNull(),       // the stored response body, replayed verbatim
  seq: bigint("seq", { mode: "number" }),               // change_log seq to re-emit as X-Sync-Seq (null if none)
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),   // created_at + 24h (lazy cleanup)
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * When an erasure blanked this row's content (migration 0111). NULL for every ordinary row.
   * `response_json` is a COMPLETE COPY of what a mutation returned — a draft's body and its
   * recipients — so an erasure that does not reach it leaves the mailbox readable through a
   * retry. The erasure replaces the body with a marker and stamps this; the replay then 410s
   * rather than describing something that no longer exists. A STAMP and not a delete: a delete
   * would let the retry re-apply the mutation, which is the one thing the key is for.
   */
  erasedAt: timestamp("erased_at", { withTimezone: true }),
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
export const trackerEvents = pgTable("tracker_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  kind: text("kind").notNull(),                    // 'pixel'|'remote_image'|'read_receipt'
  trackerHost: text("tracker_host"),               // who tried to spy (nullable)
  url: text("url"),                                 // the original remote url (nullable)
  detectedAt: timestamp("detected_at", { withTimezone: true }).defaultNow().notNull(),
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

export const contactNotes = pgTable("contact_notes", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  contactId: uuid("contact_id").notNull().references(() => contacts.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ ix: index("contact_notes_account_contact_idx").on(t.accountId, t.contactId) }));

export const threadNotes = pgTable("thread_notes", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  threadId: uuid("thread_id").notNull().references(() => threads.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ ix: index("thread_notes_account_thread_idx").on(t.accountId, t.threadId) }));

export const snippets = pgTable("snippets", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  shortcut: text("shortcut"),                  // optional typeahead trigger (nullable)
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ ix: index("snippets_account_idx").on(t.accountId) }));

export const notifyRules = pgTable("notify_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  target: text("target").notNull(),            // the sender/domain/keyword/thread spec to notify on
  kind: text("kind").notNull().default("sender"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ ix: index("notify_rules_account_idx").on(t.accountId) }));

export const awayResponders = pgTable("away_responders", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  subject: text("subject"),
  body: text("body"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  endsAt: timestamp("ends_at", { withTimezone: true }),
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
   * Which piles are answered — `'{INBOX}'` by default (mail 0096), as FOLDER names. The second
   * dimension beside {@link audience}: `audience` is a fact about a SENDER and cannot express
   * "answer this person's mail when it reaches me, but not when it files itself away" — the gap
   * that sent eight automatic replies to shop and notification senders. MEMBERS ARE FOLDERS, NOT
   * PILE WORDS: the pile a person calls "Ohbox" is `INBOX`, and the compared value is
   * `folder_state.desired_folder`. CHECKed: an unhandled member falls through to the branch that
   * sends mail; `ohmail/Screener` is not a member. NOT NULL with the NARROW default: widening a
   * standing order's reach is the only irreversible thing here. EMPTY means "answer nobody".
   */
  piles: text("piles").array().notNull().default(["INBOX"]),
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
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * When the away pass last WALKED this responder — the rotation. The probe orders by it first,
   * so the accounts a run entered sort last and the ones behind them come up next; without it
   * the page is the same fifty every tick and the fifty-first never answers anybody. The epoch
   * means NEVER WALKED, which every row starts at. NOT `updated_at`: that is the away episode
   * key (`away_responder_sent.responder_updated_at`), and moving it once a minute would open a
   * new episode each tick and re-answer every correspondent. The default is the INSTANT, not
   * the migration's own `to_timestamp(0)` — a Postgres-only function in a module the engine
   * conveys to a store that has no such function.
   */
  lastConsideredAt: timestamp("last_considered_at", { withTimezone: true })
    .notNull().default(EPOCH),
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
export const awayReplies = pgTable("away_replies", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  /** The mailbox the message ARRIVED in — the identity the reply is sent from. */
  mailboxId: uuid("mailbox_id").notNull(),
  /**
   * The message that triggered it — PROVENANCE, and nullable since mail 0118. The composite key
   * to `messages (id, account_id)` is `ON DELETE SET NULL ("message_id")`, so an expunge drops the
   * pointer and leaves the row. `away_replies_message_uq` (account_id, message_id) is unaffected:
   * NULLs do not collide, and at-most-once for a message that no longer exists is moot. Every
   * writer supplies it; a NULL can only arrive by that key.
   */
  messageId: uuid("message_id"),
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
  decidedAt: timestamp("decided_at", { withTimezone: true }).defaultNow().notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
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
export const awaySenderState = pgTable("away_sender_state", {
  accountId: uuid("account_id").notNull(),
  /** The lowercased envelope author. Half of the primary key, and the throttle's subject. */
  sender: text("sender").notNull(),
  /** When this person was last answered. NOT NULL: a row exists only because a reply was reserved. */
  lastRepliedAt: timestamp("last_replied_at", { withTimezone: true }).notNull(),
  /** The `awayTextHash` of what they were told — what `per_message` compares against. */
  lastTextHash: text("last_text_hash").notNull(),
  /**
   * When a bounce for an away reply to this person came back (mail 0096) — after which no further
   * automatic reply is ever sent to them. A delivery report is refused as a candidate in its own
   * right, so the bounce never earned a reply; what was missing is what it MEANS: the address the
   * responder wrote to does not accept mail. Without this, the next message from the same
   * correspondent produced another reply and another bounce, once per throttle interval for the
   * length of the trip. On THIS table rather than the ledger because it is a fact about a PERSON,
   * not one decision. A stamp, not a boolean: "when did we learn this" costs the same. Permanent,
   * no expiry: the recoverable direction is silence — the alternative is the bounce loop.
   */
  undeliverableAt: timestamp("undeliverable_at", { withTimezone: true }),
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
export const organizerRequests = pgTable("organizer_requests", {
  /** Also the `X-Ohmail-Request-Id` of the appended record — the two identities are one. */
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  /** The mailbox the decision is about. NO foreign key — see the header. */
  mailboxId: uuid("mailbox_id").notNull(),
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
  payload: jsonb("payload").notNull(),
  /**
   * WHEN THE PERSON DECIDED, by the deciding door's clock. The drain applies in this order, so two
   * doors deciding one sender within one cycle land in the order the human made them rather than
   * in the order the IMAP server happens to list them.
   */
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
  /** One of the FIVE states. Closed by `organizer_requests_state_closed`. */
  state: text("state").notNull().default("pending"),
  /** When it was appended to the mailbox. NULL while `pending`. */
  sentAt: timestamp("sent_at", { withTimezone: true }),
  /** When it became `applied`, `refused` or `expired`. NULL before that. */
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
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
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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

export const screenerLearning = pgTable("screener_learning", {
  mailboxId: uuid("mailbox_id").primaryKey(),
  accountId: uuid("account_id").notNull(),
  data: jsonb("data").$type<ScreenerLearningState>().notNull(),
}, (t) => ({
  mailbox: foreignKey({
    name: "screener_learning_mailbox_account_fk",
    columns: [t.mailboxId, t.accountId],
    foreignColumns: [mailboxes.id, mailboxes.accountId],
  }).onDelete("cascade"),
  account: index("screener_learning_account_idx").on(t.accountId),
}));

/**
 * What the organizer says the configuration is — a reader's copy of the profile document (mail
 * 0094). The organizer publishes a versioned document into `ohmail/_meta`; this is the last one a
 * READER managed to read: one row per mailbox, replaced whole, never merged. A MIRROR, never a
 * source: nothing organizes from this table. It exists so a reader's settings panes render what
 * the HOLDER's configuration actually is, rather than the reader's own row — which the organizer
 * never reads. NO ROW is a state, and not the same as an empty one: a reader that has never read
 * a document must render "no profile from the holder yet", not a configuration with nothing in it
 * — identical in a table of defaults, opposite in meaning.
 */
export const mailboxProfileMirror = pgTable("mailbox_profile_mirror", {
  /**
   * The mailbox IS the identity of the document, so it is the key rather than a surrogate with a
   * unique index beside it. Two mirrors of one mailbox is not a state this feature has.
   */
  mailboxId: uuid("mailbox_id").primaryKey(),
  /** WHOSE. Account isolation is a column here, not a convention a caller remembers to join for. */
  accountId: uuid("account_id").notNull(),
  /**
   * The server epoch {@link uid} was read under — stored because a remembered IMAP uid is a fact
   * only under its UIDVALIDITY: a renumbered folder re-issues the same small integers to
   * different messages, and a memo that survived the renumber points confidently at the wrong
   * one. Every other locator in this schema is keyed the same way
   * (`message_instances_locator_uq`, `message_failures_locator_uq`); 0028 states the rule — one
   * UID inside one server epoch is one place. NULL means the reader could not learn the
   * generation, which reads as "this locator is not usable" and never as "any generation will
   * do".
   */
  uidvalidity: bigint("uidvalidity", { mode: "bigint" }),
  /** The message the document was read from, inside that epoch. bigint since mail 0131. */
  uid: bigint("uid", { mode: "number" }),
  /** THE DOCUMENT AS PARSED, envelope included — so a reader sees the version and producer that
      wrote it rather than inferring them. */
  doc: jsonb("doc").notNull(),
  /**
   * WHEN THIS INSTALL LAST READ IT. The pane says "as of <t>" from this; a reader that has been
   * offline for a day has to be able to say so rather than present a day-old document as current.
   */
  readAt: timestamp("read_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  // THE ERASURE SWEEP'S READ, and the isolation census's. Both ask by ACCOUNT, and the primary key
  // leads with the mailbox, so it does not serve them.
  ixAccount: index("mailbox_profile_mirror_account_idx").on(t.accountId),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Migration 0011 — attachment METADATA only. The BLOB bytes are NEVER
// stored server-side: this table holds filename/contentType/size
// + the IMAP `part_id` the on-demand fetch uses, and the bytes are streamed live
// from IMAP (`GET /attachments/:id`). Rows are written in the SAME transaction as
// their `messages` row at ingest (atomic — no orphan attachment without its
// message). `inline` marks a `related` (cid:) embedded image vs a real file.
// ─────────────────────────────────────────────────────────────────────────────
export const attachments = pgTable("attachments", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  filename: text("filename"),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  partId: text("part_id"),                                  // IMAP MIME body-part number (on-demand fetch key)
  contentId: text("content_id"),                            // for inline (cid:) parts
  inline: boolean("inline").notNull().default(false),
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
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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
export const kbEntries = pgTable("kb_entries", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  tags: jsonb("tags").notNull().default(sql`'[]'::jsonb`),   // string[]
  // ── Migration 0015: the per-step crash-resume dedup key. When a
  // workflow `add_kb_entry` step writes this row it stamps `${runId}:${stepIndex}`
  // here; the UNIQUE (nullable ⇒ many NULLs allowed) + ON CONFLICT DO NOTHING means a
  // re-drain of the SAME run never inserts a second KB entry. NULL for user-authored
  // entries (the common case). ──
  workflowDedupKey: text("workflow_dedup_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  // DB-generated lexical index over title + content (regconfig LITERAL pinned so the
  // generation expression is IMMUTABLE, like 0008). The app NEVER writes it.
  kbTsv: tsvector("kb_tsv").generatedAlwaysAs(
    sql`to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))`,
  ),
}, (t) => ({
  ixAccount: index("kb_entries_account_idx").on(t.accountId),
  ixKbTsv: index("kb_entries_kb_tsv_idx").using("gin", t.kbTsv),
  uqWfDedup: unique("kb_entries_workflow_dedup_key_unique").on(t.workflowDedupKey),   // per-step idempotency
}));

export const drafts = pgTable("drafts", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),   // the mailbox this draft sends from
  threadId: uuid("thread_id").references(() => threads.id),                  // reply target thread (nullable)
  inReplyToMessageId: uuid("in_reply_to_message_id").references(() => messages.id),  // nullable
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  // ── Migration 0037: the RICH half. NULL means "this draft is plain text", which is the
  // truth for every draft written before rich compose and for every one a client that does not
  // send html writes afterwards. `body` is never derived away — when `html` is present it holds
  // the text/plain alternative derived from it, so the two parts of the multipart cannot drift
  // and a code path that predates this column still sends the right words. Sanitized by
  // `sanitizeOutboundHtml` before it is written; capped at 256 KiB by `drafts_html_cap`. ──
  html: text("html"),
  to: jsonb("to").notNull().default(sql`'[]'::jsonb`),   // EmailAddress[]
  cc: jsonb("cc").notNull().default(sql`'[]'::jsonb`),   // EmailAddress[]
  // Migration 0045. Bcc rides the SMTP ENVELOPE ONLY — `SendService.reserve` copies it into
  // `OutboundMessage.bcc` and nodemailer never writes a Bcc header into the message or the Sent
  // copy. Stored here (not just on the create request) because the send is a second, recipient-less
  // request that reads this row to build the envelope. ──
  bcc: jsonb("bcc").notNull().default(sql`'[]'::jsonb`),   // EmailAddress[]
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
  sendAt: timestamp("send_at", { withTimezone: true }),
  sendKey: text("send_key"),
  sendError: text("send_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  // The message this draft FORWARDS, the exclusive peer of `in_reply_to_message_id` (a
  // draft answers one message or forwards one, `drafts_reply_xor_forward`). The send reads it when
  // the request names none, so a forward kept as a draft still carries its original.
  forwardOfMessageId: uuid("forward_of_message_id").references(() => messages.id),
  // Mail 0168 — the original's attachment ids the person kept (sorted, at most 100), only beside
  // `forward_of_message_id`. NULL: nothing was removed, every part goes.
  forwardParts: jsonb("forward_parts").$type<string[]>(),
  // Mail 0179 — how many files the appointment carries (`scheduled_send_files`); 0 for a schedule
  // without files. After an ending without delivery it stays as the mark that the files were not kept.
  sendFiles: integer("send_files").notNull().default(0),
  forwardSources: jsonb("forward_sources").$type<DraftForwardSource[]>(),
  replyAlternate: jsonb("reply_alternate").$type<DraftReplyAlternate>(),
  attachmentNames: jsonb("attachment_names").$type<string[]>(),
  // Mail 0258: whose save the content is, `<version>.<digest of the save's key>` (`draftSavedAs`); NULL where no key was given.
  savedBy: text("saved_by"),
  // Mail 0259: the sender name an appointment was made under, as its screen showed it, behind that appointment's key and
  // mailbox (`sendNameFor`); NULL where none was stated. An older API or worker beside this one during a release sends
  // under the mailbox's name as it always did.
  sendName: text("send_name"),
  // Mail 0260: the reader's zone and language at the press, behind the appointment's key (`sendClockFor`); NULL where none was
  // stated. The date of the letter it quotes is written on them.
  sendClock: text("send_clock"),
}, (t) => ({
  ixIdAccount: uniqueIndex("drafts_id_account_uq").on(t.id, t.accountId),
  ixAccount: index("drafts_account_updated_idx").on(t.accountId, t.updatedAt),
  uqWfDedup: unique("drafts_workflow_dedup_key_unique").on(t.workflowDedupKey),   // per-step idempotency
  // Mail 0077 — the worker's due scan (`status = 'scheduled' AND send_at <= now()`), partial so
  // it holds only live appointments and ordinary draft churn never touches it.
  ixScheduledDue: index("drafts_scheduled_due_idx").on(t.sendAt)
    .where(sql`${t.status} = 'scheduled'`),
  // Mail 0136 — "is the user replying to this message?", asked per held row.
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
export const outboundSends = pgTable("outbound_sends", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  // Mail 0095 — NULLABLE, `ON DELETE SET NULL`: which draft the attempt was ABOUT, a question
  // that stops being answerable when the person discards the text. The reservation's identity is
  // `UNIQUE(account_id, idempotency_key)` — the replay gate — and that gate does not mention this
  // column, so the record of the attempt outlives the draft. It was `NOT NULL … NO ACTION`, which
  // made `DraftsService.remove` answer 409 for ANY row here (23503, measured): a draft whose send
  // definitively failed was undeletable, permanently. A `pending` row cannot be orphaned:
  // `pending` is inside `sendOnRecord`, so the delete is refused while one exists, under a `FOR
  // UPDATE` that serializes against the reservation's own lock — that matters because the
  // reconcile pass reaches its rows through `INNER JOIN drafts`, and a NULL here would be
  // invisible to the reconciler AND the stuck-send alarm.
  draftId: uuid("draft_id").references(() => drafts.id, { onDelete: "set null" }),
  mintedMessageId: text("minted_message_id").notNull(),      // `<uuid@domain>` minted up front
  providerMessageId: text("provider_message_id"),            // the delivered Message-ID (null until sent)
  status: text("status").notNull().default("pending"),       // pending|sent|failed|unverified
  sentAt: timestamp("sent_at", { withTimezone: true }),
  // Sender-private audience, attached to the completed attempt so draft deletion cannot erase it.
  sentBcc: jsonb("sent_bcc"),
  // ── Mail 0095 — WHO settled an ambiguous attempt, and WHEN. Four values are written:
  // `'person'` (a reader looked in their Sent folder and said what they found), `'sent_folder'`
  // (the reconciler's second look, or a Send again's own look, found the minted id in the mirror or
  // in Sent — the row is `sent` and nobody was asked), `'discard'` (the person discarded the held
  // draft; the row stays `unverified`, `draft_id` goes NULL, and a same-key replay is refused as
  // discarded), and `'resent'` (the person pressed Send again; the row stays `unverified` and a
  // new row under the press's key carries the same Message-ID and the content claim).
  // Free text rather than CHECK-closed so a further resolver is not an unwritable row on the day
  // it ships; tainted in the content census for that reason, and deliberately outside the
  // column-scoped `ohmail_admin` grant (no staff surface reads it).
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // ── Mail 0155 — the re-arm. `attempts` counts this key's attempts: 1 at the reservation, one more
  // per re-arm. `retry_until` is set only on a `failed` row a same-key replay may re-arm (the end of
  // its window, `SEND_REARM_WINDOW_MS` after `created_at`); NULL is final. `retry_refusal` is the code
  // of the passing refusal it was offered again after, set and cleared with it: a replay after the
  // window is told that refusal. With `retry_until` NULL it names a final refusal a replay is told
  // by name (`send_upload_dropped`, `send_refused_by_server`). On a row a Send again reserved,
  // `send_unverified` from the start: an earlier attempt of its Message-ID may have gone, so no
  // resolver ends the row `failed` or forgets it; inert everywhere else, which reads it only on
  // `failed` rows. Written by `SendService` alone, and
  // outside the column-scoped `ohmail_admin` grant.
  attempts: integer("attempts").notNull().default(1),
  retryUntil: timestamp("retry_until", { withTimezone: true }),
  retryRefusal: text("retry_refusal"),
  // ── Mail 0162 — how far this attempt's upload got. `unoffered` from the reservation and each
  // re-arm; `uploading` committed right before the first SMTP traffic; `complete` committed after
  // the last byte and before the end-of-data mark may leave. `uploading` and `unoffered` sent
  // nothing: a stale one is forgotten (`SendService.forgetUnoffered`), or failed where it cannot be
  // replayed whole. `complete`, `offered` (older builds wrote it after the end of data too) and
  // `unknown` (rows older than the column) may have been delivered and are checked by Message-ID.
  // Text with no CHECK, so no migration added the two values. Written by `SendService` alone.
  offerState: text("offer_state").notNull().default("unknown"),
  heldAt: timestamp("held_at", { withTimezone: true }),
  recheckedAt: timestamp("rechecked_at", { withTimezone: true }),
}, (t) => ({
  ixIdAccount: uniqueIndex("outbound_sends_id_account_uq").on(t.id, t.accountId),
  uqKey: unique().on(t.accountId, t.idempotencyKey),         // the per-account idempotency reservation gate
}));

// A claim on the CONTENT of a send — the duplicate defence that does not depend on the client
// keeping its key. The client key on `outbound_sends` fails one measured way: a fresh key AND a
// fresh draft row collides with nothing (a reinstall, a second device, a cleared store). So the
// account also claims the content: `fingerprint` is SHA-256 over what a recipient can perceive —
// address lists, subject, sent text, targets, schedule, an attachment manifest — deliberately NOT
// the draft id (the field the defect moves), the thread, the minted Message-ID, the key or the
// mailbox. A TABLE, not a column: the claim is RE-POINTABLE while each reservation is permanent.
// The window is enforced at the DECISION, never by the prune: the sidecar runs this same
// `reserve` with no maintenance pass, so a prune-enforced window would refuse identical re-sends
// forever. `account_id` carries no FK: the mail journal must run first against an empty database.
export const outboundSendFingerprints = pgTable("outbound_send_fingerprints", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull(),
  /** SHA-256 of the canonical member list, lowercase hex — closed by shape, never free text. */
  fingerprint: text("fingerprint").notNull(),
  /** The reservation that currently owns this content. Re-pointed on a reclaim. */
  /**
   * CASCADE — a claim has no meaning without the reservation it points at.
   *
   * A plain reference blocked every path that removes a reservation, and there are three: the
   * desktop mirror wipe, the local mirror's per-draft cleanup, and account erasure. All failed
   * 23503; the desktop's handler catches its own failure and answers 200, so a mailbox removal
   * looked successful while leaving the rows behind, and re-adding it showed the old mail twice.
   * Erasure failed outright.
   */
  sendId: uuid("send_id").notNull().references(() => outboundSends.id, { onDelete: "cascade" }),
  /** Restamped on a reclaim — this is the window's clock, not the row's birthday. */
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqContent: unique("outbound_send_fingerprints_content_uq").on(t.accountId, t.mailboxId, t.fingerprint),
  // Declared here to keep the TS schema honest; the constraint is created by the migration. The
  // column is machine-generated and closed by SHAPE, which is what keeps it out of the operator
  // console's taint sweep — the argument mail 0091 made for `organizer_requests.refused_reason`.
  ckFingerprint: check(
    "outbound_send_fingerprints_hex",
    sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`,
  ),
}));

// Mail 0170 — A DELIVERED SEND'S SENT COPY, OWED: the exact delivered bytes (base64), kept from the
// server's accept until the copy is in Sent, so a quit, a crash, a restart or a long IMAP outage
// cannot lose it (`SendService.fileOwedCopies` on the local engine). One row per piece of a send's bytes (`seq`
// from 0; each piece is written once, never appended to), deleted once filed or given up; `attempts`
// and `next_attempt_at` are read off piece 0, `attempts` the copy's own refusals plus, in hundreds,
// its mailbox's run of refusals on the server pass's ladder, and in ten-thousands its turn (when it was
// last tried, as its mailbox counts). Its own table: a column would load the bytes on every
// `select()` of a send, and `draft_id` goes NULL when a sent draft is deleted while the copy still
// needs its mailbox. The composite key `(send_id, account_id)` is created by the migration; no key on
// `mailbox_id`, for the fingerprints' reason (a KEY SHARE lock on the mailbox row per insert). The
// server doors write rows too (`OwedCopyPolicy`: self-host every letter, Cloud only letters without
// files), filed by `runOwedSentCopyPass`. Mail 0183: a Cloud letter whose files are all uploads is kept
// without them (`staged_parts`, its only piece: the copy with each upload's body cut out, the whole copy's
// sha256 and where each body was cut; `raw_b64` empty), spliced back from the uploads by the pass, tried at
// `files_next_attempt_at` (its `next_attempt_at` is 9999-12-31: a build before 0183 never takes it), and
// dropped at `files_until`, the uploads' earliest expiry.
export const outboundSentCopies = pgTable("outbound_sent_copies", {
  sendId: uuid("send_id").notNull().references(() => outboundSends.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull().default(0),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull(),
  rawB64: text("raw_b64").notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  stagedParts: text("staged_parts"),
  filesUntil: timestamp("files_until", { withTimezone: true }),
  filesNextAttemptAt: timestamp("files_next_attempt_at", { withTimezone: true }),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.sendId, t.seq] }) }));

// Mail 0178 — THE RULES A PERSON REMOVED, one row per rule key (`rule-removals.ts#ruleRemovalKey`), so
// the settings copy can say which rules were removed and an Import elsewhere retires only those.
// `removed_by` NULL is this store; an adopted removal keeps the install and instant it came with.
// No foreign key: the record outlives the rule. Pruned after a year; erased with the account.
export const ruleRemovals = pgTable("rule_removals", {
  accountId: uuid("account_id").notNull(),
  ruleKey: text("rule_key").notNull(),
  kind: text("kind").notNull(),
  match: text("match").notNull(),
  subjectContains: text("subject_contains"),
  bodyContains: text("body_contains"),
  removedAt: timestamp("removed_at", { withTimezone: true }).notNull(),
  removedBy: text("removed_by"),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.ruleKey] }) }));

// Mail 0179 — A SCHEDULED LETTER'S FILES, kept until the appointment ends: one row per piece of a
// file (`seq` from 0, written once), under the appointment's `send_key`. The scheduled-send pass reads
// them back, checks count, size and sha-256, and sends them as the letter's attachments. No foreign
// key (0170's lock argument); rows whose draft no longer carries their key are swept. The desktop's
// rows are plain base64 of 4 MiB pieces; a server's are sealed (mail 0180): `dek_enc` is the piece's
// own key wrapped by the key ring, `raw_b64` the AES-256-GCM sealed piece of at most 3 MiB.
export const scheduledSendFiles = pgTable("scheduled_send_files", {
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull(),
  draftId: uuid("draft_id").notNull(),
  sendKey: text("send_key").notNull(),
  fileNo: integer("file_no").notNull(),
  seq: integer("seq").notNull().default(0),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256").notNull(),
  rawB64: text("raw_b64").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // Mail 0180: NULL together on a plain row, set together on a sealed one.
  dekEnc: text("dek_enc"),
  dekKeyVersion: integer("dek_key_version"),
}, (t) => ({ pk: primaryKey({ columns: [t.accountId, t.draftId, t.fileNo, t.seq] }) }));

// Migration 0257 — the files of a draft on a server, one row a file; the bytes lie sealed in the file store
// (`draft-files.ts`). No mailbox and no foreign key: a draft can move to another mailbox. `expires_at` is
// every ending; an ended row has no key and no name and waits for the clean-up that removes its bytes.
export const draftFiles = pgTable("draft_files", {
  accountId: uuid("account_id").notNull(),
  id: uuid("id").notNull(),
  draftId: uuid("draft_id").notNull(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256").notNull(),
  pieces: integer("pieces").notNull(),
  received: integer("received").notNull().default(0),
  dekEnc: text("dek_enc"),
  dekKeyVersion: integer("dek_key_version"),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.accountId, t.id] }),
  ixDraft: index("draft_files_account_draft_idx").on(t.accountId, t.draftId),
  ixExpires: index("draft_files_expires_idx").on(t.expiresAt),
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
export const workflows = pgTable("workflows", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  name: text("name").notNull(),
  trigger: jsonb("trigger").notNull().default(sql`'{}'::jsonb`),   // WorkflowTrigger {kind:'manual'|'time'|'event', nextRunAt?, match?}
  steps: jsonb("steps").notNull().default(sql`'[]'::jsonb`),       // WorkflowStep[]
  enabled: boolean("enabled").notNull().default(false),            // enabling IS the consent
  provenance: text("provenance").notNull().default("user"),        // proposed|user|graduated
  deletedAt: timestamp("deleted_at", { withTimezone: true }),      // soft-delete marker
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ixIdAccount: uniqueIndex("workflows_id_account_uq").on(t.id, t.accountId),
  ixAccount: index("workflows_account_idx").on(t.accountId) }));

export const workflowRuns = pgTable("workflow_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  workflowId: uuid("workflow_id").references(() => workflows.id),   // NULLABLE — retain runs past a soft-delete
  status: text("status").notNull().default("pending"),             // pending|running|awaiting_approval|succeeded|failed|undone
  trigger: jsonb("trigger").notNull().default(sql`'{}'::jsonb`),   // snapshot of the workflow trigger at enqueue
  log: jsonb("log").notNull().default(sql`'[]'::jsonb`),           // per-step convenience index (canonical inverse = audit_log)
  stepCursor: integer("step_cursor").notNull().default(0),         // durable resume cursor
  reason: text("reason"),                                          // failure/skip reason (nullable)
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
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
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
}, (t) => ({ ixAccountStatus: index("workflow_runs_account_status_idx").on(t.accountId, t.status) }));

// Migration 0016 — AI workflow PROPOSALS. The proposer reads NON-SENSITIVE pattern metadata only
// (sender/domain/destination/count/provenance from learning signals, routing decisions and rules
// — never bodies or snippets) and stores suggested automations here. A proposal is INERT: never a
// workflow until the user explicitly materializes it (`POST /workflows { fromProposalId }`),
// which creates a `provenance='proposed', enabled=false` row — never auto-enabled. REST-only: no
// `change_log`/`EntityType` growth; clients refetch. `sourcePattern` records the redacted
// metadata the suggestion was derived from (audit/UI only). `status` open|materialized|dismissed.
export const workflowProposals = pgTable("workflow_proposals", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  name: text("name").notNull(),
  rationale: text("rationale").notNull().default(""),
  trigger: jsonb("trigger").notNull().default(sql`'{}'::jsonb`),   // WorkflowTrigger
  steps: jsonb("steps").notNull().default(sql`'[]'::jsonb`),       // WorkflowStep[] (allowlisted tools only)
  sourcePattern: jsonb("source_pattern"),                          // redacted WorkflowPattern metadata (nullable)
  status: text("status").notNull().default("open"),                // open|materialized|dismissed
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ ixAccountStatus: index("workflow_proposals_account_status_idx").on(t.accountId, t.status) }));

// Migration 0031 — TAGS. Ours, never IMAP. A tag is a row in OUR store, keyed by message — never
// an IMAP folder: ohmail organizes the mailbox in place with exactly the fixed `ohmail/*` set
// plus INBOX, and a tag is a cross-cutting dimension OVER those places, not a seventh place; tags
// as folders would also mean a per-message IMAP COPY, which leave-anytime refuses. The honest
// consequence, stated in the UI: a tag lives only here, so it survives a disconnect (a soft
// delete, reversible) but not account erasure, and it does not outlive its message. NO
// `class_name` column: a CSS class is not account data and a server has no business minting one —
// `hue` is the stored dimension and the client maps it.
export const tags = pgTable("tags", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  name: text("name").notNull(),
  hue: text("hue").notNull().default("moss"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ixIdAccount: uniqueIndex("tags_id_account_uq").on(t.id, t.accountId),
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
export const messageTags = pgTable("message_tags", {
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull().references(() => messages.id),
  tagId: uuid("tag_id").notNull().references(() => tags.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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
export const unsubscribeRecords = pgTable("unsubscribe_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id),
  listKey: text("list_key").notNull(),
  /** 'claimed' | 'sent' | 'refused' | 'failed' — closed by a CHECK in the migration. */
  state: text("state").notNull(),
  /** Which refusal, when `state='refused'`: `list_refused` (the list said no) or `ssrf_gate`. Null otherwise. */
  refusal: text("refusal"),
  /** The list's HTTP status whenever it answered: a 2xx on `sent`, its refusal or failure otherwise. */
  httpStatus: integer("http_status"),
  /** The message that supplied the URL — evidence for why this list was left. */
  messageId: uuid("message_id").notNull().references(() => messages.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqMailboxList: uniqueIndex("unsubscribe_records_mailbox_list_uq").on(t.mailboxId, t.listKey),
  ixAccount: index("unsubscribe_records_account_idx").on(t.accountId),
  // Mail 0201: the target of `unsubscribe_examined`'s key onto (record_id, account_id).
  ixIdAccount: uniqueIndex("unsubscribe_records_id_account_uq").on(t.id, t.accountId),
}));

/**
 * ONE ROW PER MESSAGE THE AUTOMATIC PASS HAS ALREADY LOOKED AT, beside the list-keyed record it
 * was judged against. `unsubscribe_records` is keyed `(mailbox, list)`, so the SECOND message of
 * a list already left has no row of its own: the drain re-read it, re-wrote its author verdict
 * and re-attempted its claim at every tick, and counted it as still owed. This is the per-message
 * half of that key. The absence of a row means "not yet considered", exactly as it does over
 * there. Deleted with its record by both erasure sweeps.
 */
export const unsubscribeExamined = pgTable("unsubscribe_examined", {
  messageId: uuid("message_id").primaryKey().references(() => messages.id),
  /** The list record this message was judged against — evidence for why it is not looked at again. */
  recordId: uuid("record_id").notNull().references(() => unsubscribeRecords.id),
  accountId: uuid("account_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  ixRecord: index("unsubscribe_examined_record_idx").on(t.recordId),
}));

/**
 * THE PROGRESS OF THE ONE-TIME PASSES (mail 0203): one row per pass and subject, where a pass was
 * asked for, begun and finished, and the place it stopped. `subjectId` is the mailbox's id for a
 * pass over one mailbox and the account's id for a pass over the account; a plain column, no key
 * into `mailboxes`, and the two erasures delete by it. `job` is the pass's name in the worker's
 * registry: a closed list that grows, with no CHECK on any store. Written through ONE door,
 * `pass-progress.ts`, which refuses a foreign name; no other module inserts here.
 *
 * No row means every mark is empty: the pass never ran. Until 0203 these were fourteen columns on
 * `mailboxes` and `account_settings`.
 */
export const passProgress = pgTable("pass_progress", {
  accountId: uuid("account_id").notNull(),
  job: text("job").notNull(),
  subjectId: uuid("subject_id").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  /** Where the pass stopped: the id of the last row it finished, as text. Never granted to staff. */
  cursor: text("cursor"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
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
export const messageInvitations = pgTable("message_invitations", {
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  mailboxId: uuid("mailbox_id").notNull(),
  /** The event's UID as the invitation spelled it, and the instance it names ('' for the series). */
  uid: text("uid").notNull(),
  recurrenceId: text("recurrence_id").notNull().default(""),
  sequence: integer("sequence").notNull().default(0),
  method: text("method").notNull(),
  /** The start as the invitation wrote it, and the instant it means where one can be told. */
  startRaw: text("start_raw"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  organizer: text("organizer"),
  invitedAddress: text("invited_address"),
  /**
   * On a REQUEST, the answer this mailbox gave on record (`accepted`, `tentative`, `declined`) and
   * when; on a REPLY, the answer the letter carries. Written by the door in `message-invitations.ts`.
   */
  answer: text("answer"),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  /** The letter's DTSTAMP: it orders one revision's letters (a cancellation and a new invitation). */
  stampedAt: timestamp("stamped_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  proposal: jsonb("proposal").$type<import("@ohmail/wire").InvitationProposal>(),
  // Cloud holds the event identity and may know of an earlier revision that is absent here.
  hostedDetails: jsonb("hosted_details").$type<Pick<import("@ohmail/wire").MessageInvitationDTO, "calendarEventId" | "previous">>(),
}, (t) => ({
  pk: primaryKey({ name: "message_invitations_pk", columns: [t.accountId, t.messageId] }),
  byUid: index("message_invitations_account_uid_idx").on(t.accountId, t.uid, t.recurrenceId),
}));

/**
 * WHERE THE DRAIN'S WINDOW WALK STOPPED, so the next run resumes there instead of at the head.
 * One row per named pass. A NULL pair means "start at the head" — the state after a lap that
 * reached the end of the window, and the state of every deployment before this table existed.
 * `cursorMessageId` is a POSITION in the walk's `(updated_at, message_id)` order and not a row
 * this table is about: the message it names may since have been deleted, and the comparison then
 * skips nothing. No foreign key for that reason, and no account — the pass is deployment-wide.
 */
export const unsubscribeDrainState = pgTable("unsubscribe_drain_state", {
  pass: text("pass").primaryKey(),
  cursorAt: timestamp("cursor_at", { withTimezone: true }),
  cursorMessageId: uuid("cursor_message_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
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
 * THE SEARCH DOCUMENT (mail 0125) — one row per message, written at ingest in the commit
 * transaction and by the store-only `search_index_backfill` pass for older rows. Both vectors are
 * built by the INSERT itself (`dialect.search.document`): `headTsv` = subject (A) + senders and
 * recipients (B), small enough to rank; `textTsv` = the body text, then each file name whole and in
 * parts, walked newest first. `terms` is the substring corpus lower-cased: the header text, then, for
 * a letter with a file name, U+001F and the names whole, each side read apart. NOT metered (the
 * storage cap governs stored bodies, never findability) and never read by a model or the
 * knowledge base (the core's message-search census holds both).
 */
export const messageSearch = pgTable("message_search", {
  messageId: uuid("message_id").primaryKey().references(() => messages.id),
  accountId: uuid("account_id").notNull(),
  headTsv: tsvector("head_tsv").notNull(),
  textTsv: tsvector("text_tsv").notNull(),
  terms: text("terms").notNull().default(""),
  source: text("source").notNull(),
  builtAt: timestamp("built_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  // Pending list bounded at 256 kB (mail 0152): every search reads it whole.
  ixHeadTsv: index("message_search_head_tsv_idx").using("gin", t.headTsv).with({ gin_pending_list_limit: 256 }),
  ixTextTsv: index("message_search_text_tsv_idx").using("gin", t.textTsv).with({ gin_pending_list_limit: 256 }),
  ixAccount: index("message_search_account_idx").on(t.accountId, t.messageId),
  ckSource: check("message_search_source_closed", sql`${t.source} in ('text', 'html', 'headers_only')`),
}));

export const accountSettings = pgTable("account_settings", {
  accountId: uuid("account_id").primaryKey(),
  /** Cutline dial, in days. NULL = the product default. CHECK (> 0) lives in the migration. */
  dormancyDays: integer("dormancy_days"),
  /** When the sent-mail seed review was confirmed. THE consent event of onboarding. */
  seedConfirmedAt: timestamp("seed_confirmed_at", { withTimezone: true }),
  /** Senders that confirm covered, and how many were unchecked first. Reported, never read. */
  seedConfirmedCount: integer("seed_confirmed_count").notNull().default(0),
  seedDeclinedCount: integer("seed_declined_count").notNull().default(0),
  /** When screening state was last wiped. A supported operation, so it is account state. */
  screeningResetAt: timestamp("screening_reset_at", { withTimezone: true }),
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
  autoSuggestAt: timestamp("auto_suggest_at", { withTimezone: true }),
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
  foldersEnabledAt: timestamp("folders_enabled_at", { withTimezone: true }),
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
  screeningBaselineAt: timestamp("screening_baseline_at", { withTimezone: true }),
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
  blockRemoteImagesAt: timestamp("block_remote_images_at", { withTimezone: true }),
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
  loadTrackingPixelsAt: timestamp("load_tracking_pixels_at", { withTimezone: true }),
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
  blockAutoUnsubscribeAt: timestamp("block_auto_unsubscribe_at", { withTimezone: true }),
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
  onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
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
  /**
   * NO request-key column here, and the absence is the design (mail 0090). A reader's decision
   * record is signed so an organizer can tell this account's own install from anything else with
   * write access to `ohmail/_meta`. A per-account key stored here and fetched over the hosted API
   * was withdrawn: a LOCAL install talks only to the mail server and has no authenticated call to
   * fetch one on. The key is HKDF-SHA256 over the MAILBOX PASSWORD instead — the one secret both
   * installs already hold and the attacker in question (folder rights via an ACL or sieve rule)
   * does not — computed at use, never stored (`deriveRequestKey`). No rotation column: changing
   * the password changes the key, which is exactly when older records should stop verifying.
   */
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /**
   * THE WALL CLOCK RESURFACED MAIL COMES BACK AT — `'HH:MM'`, 24-hour, in the reader's own zone
   * (mail 0110). NOT an instant: the product's horizons have always minted a wall clock through
   * `zonedInstant`, and this is that hour and minute made choosable. NULL, an absent row and an
   * unparseable value all mean the built-in 09:00 — the behaviour every account had before the
   * column, and what the chooser shows before anybody presses anything. No CHECK: the route
   * closes the format, and unlike `locale` a wrong value here is visible in the control rather
   * than silent. LAST in the declaration because `ADD COLUMN` appends and
   * `schema-twin-parity.test.ts` compares this order with the twin's.
   */
  resurfaceTime: text("resurface_time"),
  /**
   * The dismissed held-release offer (mail 0120) — the fingerprint of the exact offer the
   * account said "not now" to (`heldReleaseFingerprint` over the sorted groups). NULL = never
   * dismissed. The read door compares the CURRENT set's fingerprint to this, so a changed set —
   * new held mail from a decided sender, a group released — re-offers by construction, and a
   * matching one stays away on every device. Length CHECK (<= 128) lives in the migration.
   * LAST in the declaration: `ALTER TABLE … ADD COLUMN` appends, and the twins are compared
   * in order by `schema-twin-parity` against the SQLite store's PRAGMA-order pin.
   */
  heldReleaseDismissed: text("held_release_dismissed"),
  /**
   * The act on suggestions — when the account let the Screener file a waiting sender whose stored
   * suggestion is confident, or NULL for off. Its own consent: never
   * `screener_auto_apply_at`. Needs `auto_suggest_at`; turning that off clears this. Read under
   * the row lock per sender together with `accounts.ai_enabled`. LAST: `ADD COLUMN` appends.
   */
  screenerAutoActAt: timestamp("screener_auto_act_at", { withTimezone: true }),
  /**
   * Mail 0184 — when the person turned off filing a held letter that impersonates a company to Spam
   * on its own; NULL = on, every account's default. Read by the organizer's screening pass; a failed
   * read reads as off. LAST: `ADD COLUMN` appends and the twins are compared in order.
   */
  impersonationFilingOffAt: timestamp("impersonation_filing_off_at", { withTimezone: true }),
  /**
   * Mail 0210 — where a conversation's subject stands in the reader, as the person stated it: `'head'`
   * or `'each'`, with the instant of the statement; both NULL = nothing stated, which reads as `'head'`.
   * The pair travels in the mailbox's settings copy and the later instant holds on every install.
   * Written only through `preferences.ts` (the press and the adoption); the CHECKs live in the
   * migration. LAST: `ADD COLUMN` appends and the twins are compared in order.
   */
  subjectHeading: text("subject_heading"),
  subjectHeadingAt: timestamp("subject_heading_at", { withTimezone: true }),
  draftReplies: boolean("draft_replies").notNull().default(true),
  screenerAcknowledgements: integer("screener_acknowledgements").notNull().default(0),
  /**
   * Mail 0249 — "Needs action": when the person turned the check on, or NULL for off. ON means each
   * new letter outside the Ohbox from a real sender is asked about once, metered like filing one
   * letter; only letters recorded after this instant are ever asked about (no back-scan). NULL, no
   * row and a failed read all read as OFF. LAST: `ADD COLUMN` appends and the twins are compared in order.
   */
  needsActionAt: timestamp("needs_action_at", { withTimezone: true }),
  /**
   * Mail 0250 — "Also check Screened out": when the person turned it on, or NULL for off (the default).
   * Off, a letter in Screened out is never asked about, charged or claimed; on, only one that arrived
   * after this instant (and after `needs_action_at`) is. Cleared with the main switch. LAST, after it.
   */
  needsActionScreenedAt: timestamp("needs_action_screened_at", { withTimezone: true }),
  needsActionOff: jsonb("needs_action_off").$type<{ settledAt: string; since: string; screenedSince: string | null }>(),
  uiPreferences: jsonb("ui_preferences"),
  faultReportsAt: timestamp("fault_reports_at", { withTimezone: true }),
  faultReportsAskedAt: timestamp("fault_reports_asked_at", { withTimezone: true }),
});

/**
 * Mail 0249 — ONE ROW PER LETTER THE NEEDS-ACTION CHECK JUDGED: the once-only claim (the key) and the
 * answer. `verdict`: `pending` while an attempt is out, `yes` (lifted into Action), `no`, or `skipped`
 * (gated out for free, or given up on). A lift is in Action while its `outcome` is empty or `done` and the
 * letter stands in `place`, where it was lifted from; `not_action`, `off` and `moved` send it back there.
 * `domain` is a sender key for domain lookups. Not action reads the exact address from the message;
 * `matter` (mail 0250) is the repeat key, which combines a normalized sender and subject
 * is known; `signature` (mail 0250) the sender's DKIM signature read at intake, for the pass's own key lookup,
 * cleared once used. A child of its letter. CHECKs live in the migration.
 */
export const needsActionLetters = pgTable("needs_action_letters", {
  // The key onto `messages (id, account_id)` is in the journal, as `message_invitations`' is.
  messageId: uuid("message_id").primaryKey().notNull().references(() => messages.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull(),
  domain: text("domain").notNull(),
  verdict: text("verdict").$type<"pending" | "yes" | "no" | "skipped">().notNull(),
  reason: text("reason"),
  deadline: text("deadline"),
  outcome: text("outcome").$type<"done" | "not_action" | "off" | "moved">(),
  place: text("place"),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  matter: text("matter"),
  signature: text("signature"),
}, (t) => ({
  accountDomain: index("needs_action_letters_account_domain_idx").on(t.accountId, t.domain, t.resolvedAt),
  accountMatter: index("needs_action_letters_account_matter_idx").on(t.accountId, t.matter),
}));

/**
 * Mail 0249 — THE SENDERS THE NEEDS-ACTION CHECK LEAVES ALONE: a host (`example.org`, covering every host
 * under it) or an address, lowercased ASCII. `learned`: the address Not action added, rather than one typed by hand.
 */
export const needsActionExclusions = pgTable("needs_action_exclusions", {
  accountId: uuid("account_id").notNull(),
  value: text("value").notNull(),
  learned: boolean("learned").notNull().default(false),
  /** The letter whose Not action added a learned row; that press's Undo removes this row only. */
  learnedBy: uuid("learned_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ name: "needs_action_exclusions_pk", columns: [t.accountId, t.value] }),
}));

// ──────────────────────────────────────────────────────────────────────────────────────────────
// THE CALENDAR (mail 0205). Ten tables, servers only: a desktop's engine runs this journal and
// holds them, a phone's own store has none (`drizzle-sqlite/0205.noop`), so they have no twin in
// `schema-mail-sqlite.ts`. Nothing writes them yet; the calendar's store is built on them, and
// their columns may change in place until the 2.0 journal is frozen.
//
// Every one is born with `account_id NOT NULL`. Keys run inside the family only, composite,
// `(x, account_id)` onto the parent's `(id, account_id)`; the two roots key to `accounts`. A
// mailbox or a letter is named by a plain column, with no key into the mail tables. A list that
// grows (a connection's provider, status, error code) is held to the one-word shape mail 0202
// gave `mailboxes`; the four kinds of time never grow and are a CHECK. Every time is kept as
// written — kind, the calendar core's text, a zone's name — and `starts_at`, `ends_at` and
// `occurrence_at` are derived from it by one function (the services' `derivedRange`).
// ──────────────────────────────────────────────────────────────────────────────────────────────

/** The four kinds of time, as the store's CHECK spells them. */
const CALENDAR_TIME_KINDS_SQL = "('date', 'instant', 'zoned', 'floating')";

/** One way an account reaches a calendar: a provider, and where its sign-in and sync stand. */
export const calConnections = pgTable("cal_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  provider: text("provider").notNull(),
  label: text("label").notNull().default(""),
  status: text("status").notNull().default("active"),
  errorCode: text("error_code"),
  /** The mailbox whose sign-in this connection rides, where it rides one. A plain column, set once. */
  mailboxId: uuid("mailbox_id"),
  /** CalDAV: the server's origin and path, never a user part, a query or a fragment. */
  serverUrl: text("server_url"),
  principal: text("principal"),
  /** Verified CalDAV scheduling addresses. For OAuth, an empty list marks an ambiguous listing. */
  organizerAddresses: jsonb("organizer_addresses").$type<readonly string[]>(),
  /**
   * A subscription: its address's host and nothing else, lower case; the address is sealed. A
   * desktop's copy of a Cloud account, which holds no address, keeps a CalDAV server's host here too.
   */
  sourceHost: text("source_host"),
  consentedAt: timestamp("consented_at", { withTimezone: true }),
  listToken: text("list_token"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  /** When a sync pass last ended, whether it changed anything or not: a provider's notice is spaced from it. No device reads it. */
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  nextPollAt: timestamp("next_poll_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqAccount: uniqueIndex("cal_connections_id_account_uq").on(t.id, t.accountId),
  byAccount: index("cal_connections_account_idx").on(t.accountId, t.id),
  ckProvider: check("cal_connections_provider_shape", sql.raw(shapeCheck("provider"))),
  ckStatus: check("cal_connections_status_shape", sql.raw(shapeCheck("status"))),
  ckErrorCode: check("cal_connections_error_code_shape", sql.raw(shapeCheck("error_code"))),
  ckSubscription: check("cal_connections_subscription_names_no_server",
    sql`${t.provider} <> 'ics' OR (${t.serverUrl} IS NULL AND ${t.principal} IS NULL)`),
  ckSourceHost: check("cal_connections_source_host_bare",
    sql`${t.sourceHost} IS NULL OR (strpos(${t.sourceHost}, '/') = 0 AND strpos(${t.sourceHost}, '?') = 0 AND strpos(${t.sourceHost}, '#') = 0 AND strpos(${t.sourceHost}, '@') = 0 AND strpos(${t.sourceHost}, ':') = 0 AND strpos(${t.sourceHost}, ' ') = 0)`),
}));

/** A connection's sealed secret, one row per kind. `secretEnc` is wrapped like a mailbox's. */
export const calCredentials = pgTable("cal_credentials", {
  accountId: uuid("account_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  kind: text("kind").notNull(),
  secretEnc: text("secret_enc").notNull(),
  keyVersion: integer("key_version").notNull(),
  meta: jsonb("meta"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ name: "cal_credentials_pk", columns: [t.accountId, t.connectionId, t.kind] }),
  fkConnection: foreignKey({
    name: "cal_credentials_connection_id_account_fk",
    columns: [t.connectionId, t.accountId], foreignColumns: [calConnections.id, calConnections.accountId],
  }),
}));

/** One calendar of a connection, and where its sync stands. */
export const calCalendars = pgTable("cal_calendars", {
  /** Per-calendar secret for stable availability identities. Never included in an account export or feed. */
  availabilityKey: uuid("availability_key").defaultRandom().notNull(),
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  providerId: text("provider_id").notNull(),
  name: text("name").notNull().default(""),
  color: text("color"),
  localColor: text("local_color"),
  access: text("access").notNull().default("reader"),
  nativeMove: boolean("native_move").notNull().default(false),
  autoSchedule: boolean("auto_schedule").notNull().default(false),
  shown: boolean("shown").notNull().default(true),
  timeZone: text("time_zone"),
  syncToken: text("sync_token"),
  readCheckpoint: text("read_checkpoint"),
  readOwner: uuid("read_owner"),
  fetchEtag: text("fetch_etag"),
  /** The two dates the last comparison covered; empty means never fetched. */
  windowStart: date("window_start"),
  windowEnd: date("window_end"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  /** When a reading last ended, whether it changed anything or not: a provider's notice is spaced from it. No device reads it. */
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  /** The readers' revision under which a reading of the whole calendar last ended (Google, Outlook), or their own zones were worked out (CalDAV, a subscription); null for none. No device reads it. */
  readerRevision: integer("reader_revision"),
  /** The provider's wait after a refused whole reading, independent of cursor and checkpoint changes. */
  wholeReadWait: jsonb("whole_read_wait").$type<{ readonly untilMs: number; readonly failures: number }>(),
  nextPollAt: timestamp("next_poll_at", { withTimezone: true }),
  errorCode: text("error_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqAccount: uniqueIndex("cal_calendars_id_account_uq").on(t.id, t.accountId),
  uqProvider: uniqueIndex("cal_calendars_provider_uq").on(t.accountId, t.connectionId, t.providerId),
  fkConnection: foreignKey({
    name: "cal_calendars_connection_id_account_fk",
    columns: [t.connectionId, t.accountId], foreignColumns: [calConnections.id, calConnections.accountId],
  }),
  ckWindow: check("cal_calendars_window_whole",
    sql`(${t.windowStart} IS NULL) = (${t.windowEnd} IS NULL) AND (${t.windowStart} IS NULL OR ${t.windowStart} <= ${t.windowEnd})`),
}));

/** An event: a series' master, an exception to one, or a single event. Expanded by the reader. */
export const calEvents = pgTable("cal_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  calendarId: uuid("calendar_id").notNull(),
  providerId: text("provider_id").notNull(),
  versionTag: text("version_tag"),
  /** The last known Outlook modification time for this provider object. */
  providerModifiedAt: timestamp("provider_modified_at", { withTimezone: true }),
  uid: text("uid").notNull(),
  /** The calendar core's `recurrenceKeyString` of the occurrence this row replaces; `''` for none. */
  recurrenceId: text("recurrence_id").notNull().default(""),
  sequence: integer("sequence").notNull().default(0),
  status: text("status").notNull().default("confirmed"),
  title: text("title").notNull().default(""),
  notes: text("notes"),
  place: text("place"),
  callLink: text("call_link"),
  /** The start as written: `date | instant | zoned | floating`, the core's text, the zone's name. */
  startKind: text("start_kind").notNull(),
  startLocal: text("start_local").notNull(),
  startZone: text("start_zone"),
  /** The end as written, the same three; all empty when the event gives a length or nothing. */
  endKind: text("end_kind"),
  endLocal: text("end_local"),
  endZone: text("end_zone"),
  /** A length as written (`PT1H`), never beside an end. */
  duration: text("duration"),
  thisAndFuture: boolean("this_and_future").notNull().default(false),
  /** Derived (`derivedRange`): the first moment the event can touch. */
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  /** Derived: the last moment it can touch; empty only for a series that does not end. */
  endsAt: timestamp("ends_at", { withTimezone: true }),
  /** Derived: the moment of the occurrence this row replaces; empty when it replaces none. */
  occurrenceAt: timestamp("occurrence_at", { withTimezone: true }),
  /** One grammar for every provider: iCalendar's RRULE values, one per line. */
  repeatRule: text("repeat_rule"),
  excludedDates: jsonb("excluded_dates"),
  /** Server-side provenance for Google's combined excluded dates. */
  googleExclusionSources: jsonb("google_exclusion_sources"),
  addedDates: jsonb("added_dates"),
  busy: boolean("busy").notNull().default(true),
  private: boolean("private").notNull().default(false),
  organizer: text("organizer"),
  organizerName: text("organizer_name"),
  myAnswer: text("my_answer"),
  /** The iMIP answer on a personal calendar copy made from a letter. */
  mailAnswer: text("mail_answer"),
  removedOccurrences: jsonb("removed_occurrences").$type<(string | { hide: string; attendee: string; organizer: string; uid: string; calendarId: string })[]>(),
  heldBack: boolean("held_back").notNull().default(false),
  /** A desktop's copy received this event cut to fit the feed: no notes, no invitees. */
  partial: boolean("partial").notNull().default(false),
  original: text("original"),
  portableCopy: boolean("portable_copy").notNull().default(false),
  googleDefaultEvent: boolean("google_default_event").notNull().default(false),
  /** The provider identifies this calendar's copy as the meeting it organizes. */
  calendarOrganizer: boolean("calendar_organizer").notNull().default(false),
  /** The generation that saw this row, or the separately stamped plan that selected it as absent. */
  seenInReading: uuid("seen_in_reading"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqAccount: uniqueIndex("cal_events_id_account_uq").on(t.id, t.accountId),
  uqProvider: uniqueIndex("cal_events_provider_uq").on(t.accountId, t.calendarId, t.providerId, t.recurrenceId),
  byRange: index("cal_events_account_range_idx").on(t.accountId, t.startsAt, t.endsAt),
  byUid: index("cal_events_account_uid_idx").on(t.accountId, t.uid, t.recurrenceId),
  byOccurrence: index("cal_events_account_occurrence_idx").on(t.accountId, t.occurrenceAt)
    .where(sql`${t.occurrenceAt} IS NOT NULL`),
  fkCalendar: foreignKey({
    name: "cal_events_calendar_id_account_fk",
    columns: [t.calendarId, t.accountId], foreignColumns: [calCalendars.id, calCalendars.accountId],
  }),
  ckStartKind: check("cal_events_start_kind_closed", sql.raw(`"start_kind" in ${CALENDAR_TIME_KINDS_SQL}`)),
  ckEndKind: check("cal_events_end_kind_closed", sql.raw(`"end_kind" IS NULL OR "end_kind" in ${CALENDAR_TIME_KINDS_SQL}`)),
  ckStartZone: check("cal_events_start_zone_when_zoned", sql`(${t.startKind} = 'zoned') = (${t.startZone} IS NOT NULL)`),
  ckEndZone: check("cal_events_end_zone_when_zoned", sql`coalesce(${t.endKind} = 'zoned', false) = (${t.endZone} IS NOT NULL)`),
  ckEndWhole: check("cal_events_end_whole", sql`(${t.endKind} IS NULL) = (${t.endLocal} IS NULL)`),
  ckEndOrDuration: check("cal_events_end_or_duration", sql`${t.endLocal} IS NULL OR ${t.duration} IS NULL`),
  ckOccurrence: check("cal_events_occurrence_when_replacing", sql`(${t.recurrenceId} = '') = (${t.occurrenceAt} IS NULL)`),
  ckEnds: check("cal_events_ends_unless_endless", sql`${t.endsAt} IS NOT NULL OR ${t.repeatRule} IS NOT NULL`),
}));

/** Who is invited to an event, and what each answered. */
export const calAttendees = pgTable("cal_attendees", {
  accountId: uuid("account_id").notNull(),
  eventId: uuid("event_id").notNull(),
  address: text("address").notNull(),
  name: text("name"),
  role: text("role").notNull().default("required"),
  answer: text("answer").notNull().default("none"),
}, (t) => ({
  pk: primaryKey({ name: "cal_attendees_pk", columns: [t.accountId, t.eventId, t.address] }),
  byAddress: index("cal_attendees_account_address_idx").on(t.accountId, t.address),
  fkEvent: foreignKey({
    name: "cal_attendees_event_id_account_fk",
    columns: [t.eventId, t.accountId], foreignColumns: [calEvents.id, calEvents.accountId],
  }),
}));

/** A reminder: of one event, or a calendar's default. Exactly one of the two owners. */
export const calAlarms = pgTable("cal_alarms", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  eventId: uuid("event_id"),
  calendarId: uuid("calendar_id"),
  minutesBefore: integer("minutes_before").notNull(),
  method: text("method").notNull().default("notice"),
}, (t) => ({
  oneOwner: check("cal_alarms_one_owner", sql`(${t.eventId} IS NULL) <> (${t.calendarId} IS NULL)`),
  byEvent: index("cal_alarms_account_event_idx").on(t.accountId, t.eventId),
  byCalendar: index("cal_alarms_account_calendar_idx").on(t.accountId, t.calendarId)
    .where(sql`${t.calendarId} IS NOT NULL`),
  fkEvent: foreignKey({
    name: "cal_alarms_event_id_account_fk",
    columns: [t.eventId, t.accountId], foreignColumns: [calEvents.id, calEvents.accountId],
  }),
  fkCalendar: foreignKey({
    name: "cal_alarms_calendar_id_account_fk",
    columns: [t.calendarId, t.accountId], foreignColumns: [calCalendars.id, calCalendars.accountId],
  }),
}));

/** A change a person made, owed to the provider: the calendar's desired state. */
export const calWrites = pgTable("cal_writes", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  calendarId: uuid("calendar_id").notNull(),
  /** The event the write is about, where it has one yet. A plain column. */
  eventId: uuid("event_id"),
  op: text("op").notNull(),
  payload: jsonb("payload").notNull(),
  baseVersionTag: text("base_version_tag"),
  idempotencyKey: text("idempotency_key").notNull(),
  state: text("state").notNull().default("pending"),
  refusal: text("refusal"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  uqIdempotency: uniqueIndex("cal_writes_idempotency_uq").on(t.accountId, t.idempotencyKey),
  pending: index("cal_writes_pending_idx").on(t.accountId, t.nextAttemptAt, t.id).where(sql`${t.state} = 'pending'`),
  fkCalendar: foreignKey({
    name: "cal_writes_calendar_id_account_fk",
    columns: [t.calendarId, t.accountId], foreignColumns: [calCalendars.id, calCalendars.accountId],
  }),
}));

/** A letter that speaks of an event. The letter and its mailbox are named by plain columns. */
export const calLinks = pgTable("cal_links", {
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull(),
  uid: text("uid").notNull(),
  recurrenceId: text("recurrence_id").notNull().default(""),
  kind: text("kind").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ name: "cal_links_pk", columns: [t.accountId, t.messageId, t.uid, t.recurrenceId] }),
  byUid: index("cal_links_account_uid_idx").on(t.accountId, t.uid, t.recurrenceId),
}));

/** An event a letter seems to propose, until a person decides. The letter is a plain column. */
export const calSuggestions = pgTable("cal_suggestions", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  messageId: uuid("message_id").notNull(),
  mailboxId: uuid("mailbox_id").notNull(),
  evidence: text("evidence").notNull(),
  proposed: jsonb("proposed").notNull(),
  sourceWords: text("source_words"),
  state: text("state").notNull().default("open"),
  eventId: uuid("event_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
}, (t) => ({
  open: index("cal_suggestions_account_open_idx").on(t.accountId, t.createdAt, t.id).where(sql`${t.state} = 'open'`),
  byMessage: index("cal_suggestions_account_message_idx").on(t.accountId, t.messageId),
}));

/** The account's calendar settings: one row. */
export const calSettings = pgTable("cal_settings", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  secondZone: text("second_zone"),
  weekNumbers: boolean("week_numbers").notNull().default(false),
  dayFromMinute: integer("day_from_minute"),
  dayToMinute: integer("day_to_minute"),
  newEventsCalendarId: uuid("new_events_calendar_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * The mail-domain half as one object, for `drizzle(client, { schema })`.
 *
 * Spread into `schema` by `./schema.js` for every consumer that wants both halves. A local
 * install passes THIS one and nothing else — see `apps/sidecar/src/db.ts`.
 */
export const mailSchema = {
  mailboxes, mailboxCredentials, mailboxFolders, messages, messageInstances, messageFailures, folderState, flagState, rules, contacts, auditLog, accountSyncState, changeLog, threads, messageThreadCitations, messageBodies, routingDecisions, approvals, messageStates, graduations, learningSignals, accounts, users, devices, sessions, refreshTokens, pairingTokens, idempotencyKeys, trackerEvents, contactNotes, threadNotes, snippets, notifyRules, awayResponders, attachments, kbEntries, drafts, outboundSends, workflows, workflowRuns, workflowProposals, tags, messageTags, unsubscribeRecords, unsubscribeExamined, unsubscribeDrainState, passProgress, messageInvitations,
  calConnections, calCredentials, calCalendars, calEvents, calAttendees, calAlarms, calWrites, calLinks, calSuggestions, calSettings, accountSettings, messageSearch,
};
