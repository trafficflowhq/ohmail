import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  checkBackgroundWrite,
  lockThreadStructure, mailboxes, mailboxCredentials, isOrganizerRole, organizerDisplayName, capabilitiesColumn, type Tx,
  organizerKindColumn, closedSetValue, fenceErased, lockSettingsStamp, MailboxErasedError,
  type OrganizerRole, type OrganizerKind, type OrganizerState,
  rules, recordMailboxProfileChange, type LedgerTx, parkedResumeWhere, parkedResumeSet, mailboxRowsInIdOrder,
} from "@trafficflow/db";
import { makeDb } from "@trafficflow/db/cloud";
import { workerHeartbeats, pushSubscriptions, reopenedSyncBlockSet } from "@trafficflow/db/cloud";
import type { KeyProvider, OAuthTokenProvider } from "@trafficflow/core";
import { decryptMailboxCredential, mailboxCredentialAssociatedData } from "@trafficflow/core/mail";
import {
  buildImapAuth, oauthSmtpEndpoint, type ImapAuth, type CredMetaAuth,
} from "@trafficflow/core/adapters/imap";
import { makeDrizzleRepo, type DrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import type { OrganizerIntent } from "@trafficflow/core/adapters/organizer-lease";
import { asDatabaseFault, markDatabaseFaults } from "./db-fault.js";
import { withIngestRuns } from "./ingest-run.js";
// The RULE the fence answers with, from the module that owns the refusal it becomes. This
// direction only: `sync.ts` must never import this file, which reaches `@trafficflow/db/cloud`
// and would carry the hosted half into the engine bundle `apps/sidecar` builds from `sync.ts`.
import { mailboxIsGoneForWrites, type FenceVerdict, type SyncWriteFence } from "@ohmail/organizer/sync";
import { carryDialect, dialect } from "@trafficflow/db/dialect";
import { gapKeyFrom, handBackStart, heldElsewhereUntilOnLeave, travellingGapColumns } from "@ohmail/organizer/gap-window";
export { markOrganizedThrough } from "@ohmail/organizer/gap-window";

// The always-on worker reads its per-mailbox credentials from `mailbox_credentials`
// (envelope-encrypted at rest) instead of a single env mailbox. This module is
// the worker's creds boundary: it depends on @trafficflow/core + @trafficflow/db
// ONLY and decrypts with an injected KeyProvider — never on services.

type WorkerDb = ReturnType<typeof makeDb>;

/**
 * A per-transport connection profile: non-secret params (from `meta`) + the assembled `auth`.
 *
 * `auth` is the `ImapConfig` union, built by the SHARED {@link buildImapAuth} — a password row
 * yields `{ user, pass }` exactly as before, an oauth2 row yields the `fetchAccessToken` callback.
 * It is not a flat `{ user, pass }` any more precisely so this boundary cannot hand a refresh token
 * to imapflow as a password.
 */
export interface TransportCreds {
  host: string;
  port: number;
  secure: boolean;
  /**
   * `meta.insecureConsent` — the connect flow proved this server offers no TLS and the user
   * opted in to plaintext, per transport. A CLAIM, not a dial setting: only `checkedDial` turns it
   * into `allowInsecure`, at an address on the person's own network. Dropped anywhere on this
   * path, a consented mailbox strands on its first sync or send with a STARTTLS refusal.
   */
  allowInsecure?: boolean;
  auth: ImapAuth;
}

export interface MailboxCreds {
  imap: TransportCreds;
  smtp?: TransportCreds;
}

export interface EnabledMailbox {
  accountId: string;
  mailboxId: string;
  provider: string;
  address: string;
  initialImportPending: boolean;
  /** Lifecycle status as stored: 'connected' | 'error' (quarantined) | anything but 'disabled'. */
  status: string;
  /**
   * Mail migration 0027. When a human explicitly asked THIS organizer to take this mailbox over from
   * another one — the ONLY thing that lets the gate proceed past a live foreign `local`
   * claim. NULL for every mailbox nobody has authorized, which today is
   * all of them: the connect flow that stamps it lands separately.
   */
  takeoverAuthorizedAt: Date | null;
  /**
   * Mail 0104. WHAT that press asked for. `takeover` asks for the mailbox whoever holds it;
   * `join` asks only for one nobody is organizing and yields at the fence to a live foreign
   * claim. Cloud's own door writes `takeover`, so every press made here reads that; the field
   * exists because the fence is shared with an install that has no takeover verb. On the roster
   * row for `takeoverAuthorizedAt`'s reason exactly — another process writes the pair.
   */
  takeoverIntent: OrganizerIntent;
  /**
   * Mail 0027. A lease reason left over from a previous stand-down that a human has since
   * re-enabled past. Read only so the gate knows there is something to CLEAR — nothing decides
   * on it. **It gains no new writer in the mailbox-removal design**: a stand-down now writes the ROLE, and
   * `disabled` means tombstone or plan-disable. This column is read for the clear and for nothing
   * else, and existing rows carry it until their next promotion clears it.
   */
  disabledReason: string | null;
  /**
   * Mail 0083. ORGANIZER OR READER — the field the whole roster now turns on. A reader is CONNECTED
   * and SYNCING, so it is on this roster like an organizer and the `status <> 'disabled'` predicate
   * admits it with no change (the migration's backfill put the existing stood-down population here).
   * What branches on it is the attach (a reader creates no folders, runs no kickstart and publishes
   * no profile) and the cycle, which passes it to `runSyncCycle` as `SyncDeps.role`. COERCED at the
   * read, not trusted: an unrecognised value reads as `reader`, because the direction an unreachable
   * state must fail in is "do not organize somebody else's mailbox".
   */
  organizerRole: OrganizerRole;
  /**
   * Mail 0083. WHO holds the lease when we do not — carried on the roster row so the attach can
   * decide whether the holder columns need refreshing without a second query, and so a promotion
   * knows what it is clearing.
   */
  organizedByKind: string | null;
  organizedByName: string | null;
  organizedSince: Date | null;
  organizerState: string | null;
  /**
   * Mail 0089. WHAT the holder offers a reader — the fifth of the roster's holder columns, on
   * `organizedByKind`'s own reason: carried here so the attach seeds `holderSeen` without a
   * second query.
   */
  organizedByCapabilities: string | null;
  /**
   * Mail 0092. WHICH install holds it — the sixth holder column, on the roster because the reader
   * peek writes only on a CHANGE detected by comparing this snapshot against the folder. A column the
   * snapshot does not carry cannot be compared, so cannot be found stale, so is never written — which
   * is how it shipped: every row before 0092 had a NULL id and five holder columns already agreeing
   * with the folder, so the compare returned early every cycle and the id stayed NULL for ever. NULL
   * fails closed in the release arm, so the hand-back was refused permanently on exactly the mailboxes
   * the feature was built for, while a freshly claimed row worked and every guard stayed green.
   */
  organizedByInstallId: string | null;
  /**
   * Mail 0083. When a human asked THIS install to organize this mailbox. NULL means nobody has —
   * a consent-less reader, which is what `POST /mailboxes` now creates. Read by the attach so a
   * mailbox nobody has consented to organize is never promoted by an empty `ohmail/_meta`.
   */
  organizeConsentedAt: Date | null;
  /**
   * Mail 0088. THE PERSON ASKED THIS INSTALL TO STOP ORGANIZING THIS MAILBOX AND KEEP THE MAIL.
   *
   * On the roster row for `takeoverAuthorizedAt`'s reason exactly: it is written by ANOTHER
   * process while this one is already organizing, so a value read once at attach would leave the
   * press doing nothing until the worker restarted. The gate honours it before it reads the lease
   * at all — reading the lease first would renew a claim this install is about to delete.
   */
  releaseRequestedAt: Date | null;
  /** Mail 0088. WHEN THE PERSON'S STOP WAS RECORDED, or NULL — a released mailbox never resumes by itself. */
  organizerReleasedAt: Date | null;
  /**
   * Mail 0135. WHEN THE WALL RELEASED THIS MAILBOX, or NULL. Read so the roster can resume it once
   * the account is open again ({@link resumeParkedMailbox}); a release the person asked for is NULL
   * here and is never resumed.
   */
  organizerParkedAt: Date | null;
  /**
   * `sync_requested_at` AS TEXT, as this roster read it — the kick's own compare-and-clear form,
   * exact to the microsecond. A kicked row's account has its refusal asked again, and the
   * `account_closed` write lands only while the stamp is still this value: the reopening door
   * clears the block and kicks in one statement, so a stamp that moved means a clear this pass
   * did not see.
   */
  kickStamp: string | null;
  /**
   * Mail 0029. What the row currently says about why this mailbox is not being synced. READ SO THE
   * WORKER KNOWS WHETHER THERE IS ANYTHING TO CLEAR, and for no other purpose — nothing decides on it,
   * like `disabledReason` above. It is in this narrow projection rather than re-read on demand because
   * of the trap the alternative walks into: `attach` ends with `if (mb.status !== "connected") await
   * markRecovered(mb)`, and in the whole sync-blocked scenario `status` IS `connected`, so
   * `markRecovered` never runs and never clears. Without this column the worker could only clear for
   * every healthy mailbox on every pass, or never clear at all.
   */
  syncBlockedReason: string | null;
  syncBlockedSince?: Date | null;
  /**
   * Mail 0055. The RFC 1870 `SIZE` this mailbox's submission server announced, or NULL when it has
   * never been probed. READ ONLY SO THE WORKER KNOWS WHETHER THERE IS ANYTHING TO LEARN — the
   * back-fill in `smtp-size.ts` dials once for a NULL and records what it hears, and nothing here
   * decides on the value. It is in this projection rather than re-read per mailbox because the
   * common answer is "already known", and that answer should cost no query of its own.
   */
  smtpMaxSizeBytes: number | null;
  /** The current failure and when it began, used to stop retrying rejected sign-ins. */
  errorCode: string | null;
  failedAt: Date | null;
  /**
   * Mail 0039. WHEN the leader may next attach this mailbox, or NULL for "no backoff in force". THIS
   * ONE IS DECIDED ON, unlike the two above, and it is the only column in this projection that is. It
   * makes a quarantine survive a restart and — the point of the whole column — releasable by somebody
   * who is not this process. The in-memory `quarantine` map is still the ladder; this is its durable
   * mirror, and the roster gate prefers it whenever the durable write for that mailbox actually
   * landed. A worker that reads NULL here for a mailbox it believes it quarantined has been told by an
   * operator to try again now.
   */
  retryAfter: Date | null;
  /**
   * Mail 0023's counter, read for ONE purpose: seeding the ladder on a takeover.
   *
   * A fresh leader that finds a live `retryAfter` on a row it has never quarantined has no
   * attempt count of its own, and starting at 1 would put a mailbox that has failed forty times
   * back on the base delay. This is the durable estimate — the SIZE of the current outage — and
   * it is deliberately the better one to resume from. Nothing else decides on it.
   */
  retryCount: number;
}

/**
 * Which mailboxes THIS process is responsible for. There is DELIBERATELY no account filter.
 * `TF_ACCOUNT_ID` used to narrow this, so a value left in the production environment silently
 * un-synced every OTHER account — the silently-unsynced-second-account defect, which a loud log line
 * does not remediate. The roster is now, by construction, the shard's full duty; `TF_ACCOUNT_ID` is
 * bootstrap-only (it pairs with `TF_MAILBOX_ID` to seed the legacy env mailbox and scopes the
 * single-mailbox reconcile backstop). `shards`/`shardIndex` are the shard SEAM (shipped `shards = 1`):
 * with `shards > 1` each process serves a DISJOINT slice hashed on `account_id`, so the per-account
 * seq row-lock and the per-shard leader lock still serialize one account to one process.
 */
export interface MailboxSelection {
  shards?: number;
  shardIndex?: number;
}

function validateShard(selection: MailboxSelection): { shards: number; shardIndex: number } {
  const shards = selection.shards ?? 1;
  const shardIndex = selection.shardIndex ?? 0;
  if (!Number.isInteger(shards) || shards < 1) throw new Error(`shards must be >= 1 (got ${String(shards)})`);
  if (!Number.isInteger(shardIndex) || shardIndex < 0 || shardIndex >= shards) {
    throw new Error(`shardIndex must be in [0, ${shards}) (got ${String(shardIndex)})`);
  }
  return { shards, shardIndex };
}

/**
 * `hashtext` is int4 and CAN be negative, so `%` alone would never match a positive shardIndex for
 * half the accounts — normalize into [0, shards). Postgres-internal and stable within a major
 * version: re-sharding is a deploy decision, not runtime. PERFORMANCE NOTE (for when shards > 1
 * ships): this predicate is not index-supported, so a sharded deployment seq-scans `mailboxes` once
 * per roster pass — free at beta scale, but before shards > 1 ships add an expression index on
 * `((hashtext(account_id::text) % n + n) % n) WHERE status <> 'disabled'` for the deployed `n`, or
 * materialize a `shard` column maintained by the mailbox writer.
 */
function accountShard(accountId: SQL | AnyPgColumn, shards: number): SQL<number> {
  return sql<number>`((hashtext(${accountId}::text) % ${shards}) + ${shards}) % ${shards}`;
}

function shardPredicate(shards: number, shardIndex: number): SQL {
  return sql`${accountShard(mailboxes.accountId, shards)} = ${shardIndex}`;
}

/** THIS shard's slice of `mailboxes`, or `undefined` on an unsharded deployment — the roster's rule, for a pass over rows the roster does not serve. */
export function shardFilter(selection: MailboxSelection = {}): SQL | undefined {
  const { shards, shardIndex } = validateShard(selection);
  return shards > 1 ? shardPredicate(shards, shardIndex) : undefined;
}

/** The same rule over any account id column (`accounts.id`), for a pass that lists accounts itself. */
export function accountShardFilter(selection: MailboxSelection, accountId: SQL | AnyPgColumn): SQL | undefined {
  const { shards, shardIndex } = validateShard(selection);
  return shards > 1 ? sql`${accountShard(accountId, shards)} = ${shardIndex}` : undefined;
}

/**
 * Which accounts the roster must skip — composed by the host, absent on a deployment that meters
 * nothing. It used to be one query over this database's own subscription and suspension rows, shared
 * with the API side so the two could not disagree about which row is an account's current one. Those
 * rows belong to whoever operates metering now, and the entitlements port answers per account rather
 * than in bulk — so the reader is a parameter, and ABSENT means NO ACCOUNT IS PARKED: every enabled
 * mailbox syncs, which is a self-hosted install's truth and the fail-open direction, since a missing
 * reader can only sync more and never drop a customer.
 */
export type ParkedAccountsReader = (
  accountIds: readonly string[], now: Date,
  recheck?: { accounts: ReadonlySet<string>; since: number },
  /** Accounts whose rows this read found `account_closed`: an unanswered plane read keeps them parked. */
  stored?: ReadonlySet<string>,
) => Promise<Set<string>>;

const rosterEnabled = ne(mailboxes.status, "disabled");

async function parkedRosterAccounts(
  rows: readonly { accountId: string; kicked: boolean; storedClosed: boolean }[],
  now: Date, reader?: ParkedAccountsReader,
): Promise<Set<string>> {
  if (!reader || rows.length === 0) return new Set();
  const ids = [...new Set(rows.map((row) => row.accountId))];
  const kicked = new Set(rows.filter((row) => row.kicked).map((row) => row.accountId));
  const stored = new Set(rows.filter((row) => row.storedClosed).map((row) => row.accountId));
  return reader(ids, now, { accounts: kicked, since: Date.now() }, stored);
}

/** Counts use the organizer's own partition and parking rules and expose only shard totals. */
export async function loadRosterCapacity(
  db: Pick<WorkerDb, "select">, shards: number, cap: number, now: Date = new Date(), reader?: ParkedAccountsReader,
): Promise<{ occupancy: number[]; maximum: number; eligible: number; verdict: "ok" | "warning" | "overflow" }> {
  validateShard({ shards });
  if (shards > 1024) throw new Error("capacity check supports up to 1024 shards");
  if (!Number.isSafeInteger(cap) || cap < 1) throw new Error("mailbox capacity must be a positive integer");
  const partition = accountShard(mailboxes.accountId, shards);
  const rows = await db.select({
    accountId: mailboxes.accountId,
    shard: partition,
    count: sql<number>`count(*)::int`,
    kicked: sql<boolean>`bool_or(${mailboxes.syncRequestedAt} is not null)`,
    storedClosed: sql<boolean>`coalesce(bool_or(${mailboxes.syncBlockedReason} = 'account_closed'), false)`,
  }).from(mailboxes).where(rosterEnabled).groupBy(mailboxes.accountId);
  const parked = await parkedRosterAccounts(rows, now, reader);
  const occupancy = Array<number>(shards).fill(0);
  for (const row of rows) {
    if (!parked.has(row.accountId)) occupancy[row.shard] = occupancy[row.shard]! + row.count;
  }
  const maximum = occupancy.reduce((max, count) => Math.max(max, count), 0);
  return {
    occupancy, maximum, eligible: occupancy.reduce((sum, count) => sum + count, 0),
    verdict: maximum > cap ? "overflow" : maximum >= Math.ceil(cap * 0.8) ? "warning" : "ok",
  };
}

/**
 * Every syncable mailbox in the selection: anything not soft-disabled (`status != 'disabled'`) whose
 * account is not parked, oldest first so the `maxMailboxes` cap truncates DETERMINISTICALLY (the same
 * processes keep the same mailboxes across restarts). A quarantined mailbox (`status='error'`) IS
 * returned — quarantine is a retry state, not a terminal one; the worker's per-mailbox backoff
 * decides when to try it again. The parking gate is {@link ParkedAccountsReader}, supplied by the
 * host. Dropping an account here is not destructive: `reconcileRoster` detaches its runtimes and
 * leaves the rows alone, so an account that comes back is straight on the next pass with nothing to migrate.
 */
export async function loadEnabledMailboxes(
  db: WorkerDb, selection: MailboxSelection = {}, now: Date = new Date(),
  parkedAccounts?: ParkedAccountsReader,
): Promise<EnabledMailbox[]> {
  return (await loadRosterMailboxes(db, selection, now, parkedAccounts)).served;
}

/**
 * {@link loadEnabledMailboxes} with the PARKED half visible: the roster pass needs the rows a
 * parked account keeps — to stand their organizer down once and to write
 * `sync_blocked_reason = 'account_closed'` — and a loader that filtered them away made the park
 * indistinguishable from a disabled mailbox. `served` is exactly what `loadEnabledMailboxes`
 * answers; `parked` is the same projection for the accounts the reader named.
 */
export async function loadRosterMailboxes(
  db: WorkerDb, selection: MailboxSelection = {}, now: Date = new Date(),
  parkedAccounts?: ParkedAccountsReader,
): Promise<{ served: EnabledMailbox[]; parked: EnabledMailbox[] }> {
  const { shards, shardIndex } = validateShard(selection);

  const filters: SQL[] = [rosterEnabled];
  if (shards > 1) filters.push(shardPredicate(shards, shardIndex));

  // Tagged at its origin (`db-fault.ts`): this read is the first statement a new leader's pool sends,
  // and a refused or reset dial here is the database being away, never a mail host.
  const rows = await asDatabaseFault("roster.load", () => db
    .select({
      id: mailboxes.id, accountId: mailboxes.accountId,
      provider: mailboxes.provider, address: mailboxes.address, status: mailboxes.status,
      initialImportCompletedAt: mailboxes.initialImportCompletedAt,
      takeoverAuthorizedAt: mailboxes.takeoverAuthorizedAt,
      // Mail 0104 — the VERB behind the stamp, in the same statement as the stamp.
      takeoverIntent: mailboxes.takeoverIntent,
      disabledReason: mailboxes.disabledReason,
      organizerRole: mailboxes.organizerRole,
      organizedByKind: mailboxes.organizedByKind,
      organizedByName: mailboxes.organizedByName,
      organizedSince: mailboxes.organizedSince,
      organizerState: mailboxes.organizerState,
      organizedByCapabilities: mailboxes.organizedByCapabilities,
      organizedByInstallId: mailboxes.organizedByInstallId,
      organizeConsentedAt: mailboxes.organizeConsentedAt,
      releaseRequestedAt: mailboxes.releaseRequestedAt,
      organizerReleasedAt: mailboxes.organizerReleasedAt,
      organizerParkedAt: mailboxes.organizerParkedAt,
      kickStamp: sql<string | null>`${mailboxes.syncRequestedAt}::text`,
      syncBlockedReason: mailboxes.syncBlockedReason,
      syncBlockedSince: mailboxes.syncBlockedSince,
      errorCode: mailboxes.errorCode,
      failedAt: mailboxes.failedAt,
      retryAfter: mailboxes.retryAfter,
      retryCount: mailboxes.retryCount,
      smtpMaxSizeBytes: mailboxes.smtpMaxSizeBytes,
    })
    .from(mailboxes)
    .where(and(...filters))
    .orderBy(asc(mailboxes.createdAt), asc(mailboxes.id)));

  const parked = await parkedRosterAccounts(rows.map((row) => ({
    accountId: row.accountId,
    kicked: row.kickStamp !== null,
    storedClosed: row.syncBlockedReason === "account_closed",
  })), now, parkedAccounts);
  const shape = (r: (typeof rows)[number]): EnabledMailbox => ({
    accountId: r.accountId, mailboxId: r.id, provider: r.provider, address: r.address, status: r.status,
    initialImportPending: r.initialImportCompletedAt === null,
    takeoverAuthorizedAt: r.takeoverAuthorizedAt ?? null,
    // COERCED, never trusted — `join` is the safe direction, as `reader` is below.
    takeoverIntent: r.takeoverIntent === "takeover" ? "takeover" : "join",
    disabledReason: r.disabledReason ?? null,
    // COERCED, never trusted — see the field. `reader` is the safe direction.
    organizerRole: isOrganizerRole(r.organizerRole) ? r.organizerRole : "reader",
    organizedByKind: r.organizedByKind ?? null,
    organizedByName: r.organizedByName ?? null,
    organizedSince: r.organizedSince ?? null,
    organizerState: r.organizerState ?? null,
    organizedByCapabilities: r.organizedByCapabilities ?? null,
    organizedByInstallId: r.organizedByInstallId ?? null,
    organizeConsentedAt: r.organizeConsentedAt ?? null,
    releaseRequestedAt: r.releaseRequestedAt ?? null,
    organizerReleasedAt: r.organizerReleasedAt ?? null,
    organizerParkedAt: r.organizerParkedAt ?? null,
    kickStamp: r.kickStamp ?? null,
    syncBlockedReason: r.syncBlockedReason ?? null,
    syncBlockedSince: r.syncBlockedSince ?? null,
    errorCode: r.errorCode ?? null,
    failedAt: r.failedAt ?? null,
    retryAfter: r.retryAfter ?? null,
    retryCount: r.retryCount ?? 0,
    smtpMaxSizeBytes: r.smtpMaxSizeBytes ?? null,
  });
  return {
    served: rows.filter((r) => !parked.has(r.accountId)).map(shape),
    parked: rows.filter((r) => parked.has(r.accountId)).map(shape),
  };
}

/**
 * Does this account belong to the given shard? The cron backstops need it to refuse work
 * outside their own shard (a shard-1 cron must never mutate shard-0 accounts, which a
 * shard-0 worker is concurrently serving under a DIFFERENT lock key).
 */
export async function accountInShard(
  db: WorkerDb, accountId: string, selection: MailboxSelection = {},
): Promise<boolean> {
  const { shards, shardIndex } = validateShard(selection);
  if (shards === 1) return true;
  const rows = await db.execute<{ ok: boolean }>(
    sql`SELECT ((hashtext(${accountId}::text) % ${shards}) + ${shards}) % ${shards} = ${shardIndex} AS ok`,
  );
  const row = (rows as unknown as Array<{ ok: boolean }>)[0];
  return row?.ok === true;
}

/**
 * One mailbox row by id (the reconcile backstop validates its configured mailbox with it).
 *
 * It returns the SAME three fields {@link EnabledMailbox} carries for the organizer lease —
 * `status`, `takeoverAuthorizedAt`, `disabledReason` — and not merely `accountId`, because the
 * backstop has to run the same lease gate the roster path runs and the gate needs all three. The
 * roster loader gets them from `loadEnabledMailboxes`; the backstop is single-mailbox by
 * construction and gets them here, so that "which columns does the gate read" has one answer
 * rather than two. `index.ts`'s credential bootstrap reads only `accountId` and is unaffected.
 */
export async function loadMailboxById(
  db: WorkerDb, mailboxId: string,
): Promise<
  {
    accountId: string; status: string; takeoverAuthorizedAt: Date | null;
    /** Mail 0104 — the VERB behind the stamp; the backstop runs the same gate the roster does. */
    takeoverIntent: OrganizerIntent;
    disabledReason: string | null;
    /**
     * Mail 0090. The SALT of the request key's derivation, so the backstop derives the same key
     * every other install does — an address is public and stable, and its job here is to keep two
     * mailboxes that share a password from sharing a signing key.
     */
    address: string;
    /** Mail 0083. The reconcile backstop is an ORGANIZER pass and must refuse a reader row. */
    organizerRole: OrganizerRole;
    /**
     * Mail 0088. AND IT MUST REFUSE A MAILBOX SOMEBODY HAS ASKED IT TO STOP ORGANIZING, which the
     * role above cannot tell it: a pending release deliberately leaves the row an `organizer`
     * until the gate that performs the release runs.
     */
    releaseRequestedAt: Date | null;
  }
  | null
> {
  const rows = await db
    .select({
      accountId: mailboxes.accountId, status: mailboxes.status,
      takeoverAuthorizedAt: mailboxes.takeoverAuthorizedAt,
      takeoverIntent: mailboxes.takeoverIntent,
      disabledReason: mailboxes.disabledReason,
      organizerRole: mailboxes.organizerRole,
      releaseRequestedAt: mailboxes.releaseRequestedAt,
      address: mailboxes.address,
    })
    .from(mailboxes).where(eq(mailboxes.id, mailboxId)).limit(1);
  const r = rows[0];
  if (!r) return null;
  // COERCED, `reader` on anything unrecognised — see `EnabledMailbox.organizerRole`.
  return {
    ...r,
    organizerRole: isOrganizerRole(r.organizerRole) ? r.organizerRole : "reader",
    takeoverIntent: r.takeoverIntent === "takeover" ? "takeover" : "join",
  };
}

/** The DISTINCT accounts of a mailbox set, in selection order (the per-account cron loop). */
export function accountsOf(mbs: readonly EnabledMailbox[]): string[] {
  return [...new Set(mbs.map((m) => m.accountId))];
}

/**
 * THE MAILBOXES OF ONE ACCOUNT THIS HOST ORGANIZES — the scope an account-wide pass that writes mail
 * state is given, because the organizer lease is per MAILBOX. The role is the lease as the hosted store
 * records it (`mailboxes.organizer_role`, NOT NULL and coerced to `reader` at the read above), so a
 * mailbox this process merely READS for another organizer is out of the set, and an account it reads
 * entirely yields an EMPTY set — which means no rows rather than every row.
 */
export function organizedMailboxIdsOf(
  mbs: readonly EnabledMailbox[], accountId: string,
): string[] {
  return mbs
    .filter((m) => m.accountId === accountId && m.organizerRole === "organizer")
    .map((m) => m.mailboxId);
}

/** The accounts this process is responsible for — the outer loop of every per-account pass. */
export async function loadServedAccounts(db: WorkerDb, selection: MailboxSelection = {}): Promise<string[]> {
  return accountsOf(await loadEnabledMailboxes(db, selection));
}

const PORT_DEFAULT = { imap: 993, smtp: 587 } as const;
const SECURE_DEFAULT = { imap: true, smtp: false } as const;

/** `meta` is the non-secret jsonb blob (host/port/user/secure + optional oauth fields); the secret
 *  is decrypted separately (a PASSWORD, or an oauth2 mailbox's KEK-encrypted REFRESH TOKEN). */
async function toTransport(
  row: { secretEnc: string; keyVersion: number; meta: unknown; accountId: string; mailboxId: string },
  transport: "imap" | "smtp",
  keyProvider: KeyProvider,
  makeFetcher?: import("@trafficflow/core/adapters/imap").AccessTokenFetcherFactory,
): Promise<TransportCreds> {
  const meta = (row.meta ?? {}) as CredMetaAuth & {
    host?: string; port?: number; secure?: boolean; insecureConsent?: boolean;
  };
  const secret = await decryptMailboxCredential(keyProvider, {
    ...row, transport, accountId: row.accountId, mailboxId: row.mailboxId,
  });
  // A row written before the create path validated its body can hold the port as DIGITS, which the
  // organizer dialled as that number; read as text, the port rule would stop the mailbox receiving.
  // Digits only: anything else stays as stored and the rule refuses it by name.
  const stored: unknown = meta.port;
  const port = typeof stored === "string" && /^[0-9]{1,5}$/.test(stored) ? Number(stored) : meta.port;
  return {
    host: meta.host ?? "",
    port: port ?? PORT_DEFAULT[transport],
    secure: meta.secure ?? SECURE_DEFAULT[transport],
    // `=== true` so a row whose marker was rewritten to `false` (a re-probe that found TLS)
    // reads exactly like a row that never had one. Each transport's row carries its OWN consent.
    ...(meta.insecureConsent === true ? { allowInsecure: true } : {}),
    // The SHARED builder is the only reader of `meta.authType` — an oauth2 row here becomes a
    // callback, never a password, and an unhandled authType THROWS rather than leaking the secret.
    auth: buildImapAuth(meta, secret, makeFetcher),
  };
}

/**
 * What the attach pool uses to allow one concurrent attach per provider host.
 * Read each account's IMAP metadata together. Nothing is decrypted or logged.
 */
export async function loadAttachHosts(
  scheduled: readonly Pick<EnabledMailbox, "accountId" | "mailboxId">[],
  forAccount: (accountId: string) => { db: WorkerDb },
): Promise<Map<string, string>> {
  const grouped = new Map<string, string[]>();
  for (const { accountId, mailboxId } of scheduled) {
    const ids = grouped.get(accountId);
    if (ids) ids.push(mailboxId);
    else grouped.set(accountId, [mailboxId]);
  }
  const hosts = new Map<string, string>();
  for (const [accountId, mailboxIds] of grouped) {
    const rows = await forAccount(accountId).db
      .select({ mailboxId: mailboxCredentials.mailboxId, meta: mailboxCredentials.meta })
      .from(mailboxCredentials)
      .where(and(inArray(mailboxCredentials.mailboxId, mailboxIds), eq(mailboxCredentials.transport, "imap")));
    for (const row of rows) {
      const host = (row.meta as { host?: unknown } | null)?.host;
      if (typeof host === "string") hosts.set(row.mailboxId, host);
    }
  }
  return hosts;
}

/**
 * Load + decrypt a mailbox's credentials. Reads its `mailbox_credentials` rows,
 * decrypts each `secret_enc` via the KeyProvider (KEK version per-row, so rotation
 * works), and merges with the non-secret `meta`. Returns null when there is no
 * 'imap' row — nothing for the worker to connect to yet (e.g. an oauth-only or
 * not-yet-provisioned mailbox), which the caller SKIPS rather than errors.
 */
export async function loadMailboxCreds(
  db: WorkerDb, mailboxId: string, keyProvider: KeyProvider,
  tokenProvider?: OAuthTokenProvider,
): Promise<MailboxCreds | null> {
  const rows = await db.select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, mailboxId));
  const byTransport = new Map(rows.map((r) => [r.transport, r]));

  const imapRow = byTransport.get("imap");
  if (!imapRow) return null;
  // The token source, bound to THIS mailbox, so a rotated refresh token persists to its own row and
  // the per-mailbox access-token cache keys correctly. Absent ⇒ oauth rows refuse (see buildImapAuth).
  const makeFetcher = tokenProvider?.forMailbox(mailboxId);
  const imap = await toTransport({ ...imapRow, mailboxId }, "imap", keyProvider, makeFetcher);

  const smtpRow = byTransport.get("smtp");
  // An oauth mailbox has no `smtp` row, and it still has a submission endpoint. One refresh token
  // covers both transports, so the connect flow stores no second row and the submission
  // host/port/secure live in the imap row's `meta.smtp`. Returning `undefined` for `smtp` — which is
  // what this did — told every caller "this mailbox cannot submit", and the one caller that believed
  // it was the `SIZE` back-fill: an oauth mailbox was reported as having no SMTP credentials and never
  // learned what its server accepts, on ANY host. The `auth` handed back is `imap.auth` ITSELF, not a
  // second assembly of it (same token callback, same access-token cache, same rotated-refresh write) —
  // `makeSendAdapter`'s resolution on the API host, with coordinates from the shared `oauthSmtpEndpoint`.
  const smtp = smtpRow
    ? await toTransport({ ...smtpRow, mailboxId }, "smtp", keyProvider, makeFetcher)
    : oauthSmtpFor(imapRow.meta, imap);

  return smtp ? { imap, smtp } : { imap };
}

/**
 * The submission profile of an OAUTH mailbox, or `undefined` for anything else.
 *
 * Keyed on `meta.authType` rather than on the shape of `imap.auth`, because the question being asked
 * is "does this mailbox's stored credential describe an oauth submission endpoint" — a property of
 * the row — and `buildImapAuth` has already refused anything oauth-shaped it cannot serve by the
 * time this runs.
 */
function oauthSmtpFor(meta: unknown, imap: TransportCreds): TransportCreds | undefined {
  const m = (meta ?? {}) as CredMetaAuth & { smtp?: { host?: string; port?: number; secure?: boolean } };
  if (m.authType !== "oauth2") return undefined;
  return { ...oauthSmtpEndpoint(m.smtp), auth: imap.auth };
}

export interface BootstrapInput {
  mailboxId: string;
  imap: { host: string; port: number; secure: boolean; user: string; pass: string };
  smtp?: { host: string; port: number; secure: boolean; user?: string; pass?: string };
}

/**
 * ONE-SHOT idempotent env→DB creds bootstrap (RC3). Keeps the legacy single env
 * mailbox syncing across the 0007 cutover with no manual step: if NO
 * `(mailboxId,'imap')` row exists yet, encrypt the env creds and INSERT the imap
 * (+ smtp when present) rows. If an imap row already exists, DO NOTHING — env
 * NEVER overwrites DB creds. The gate is the imap row alone (the single leader
 * lock guarantees no concurrent bootstrap, so a check-then-insert is safe).
 *
 * IT REFUSES A TOMBSTONE. A removed mailbox and an erased account are both states a restart
 * must not undo — see the refusal inside.
 */
export class BootstrapRefusedError extends Error {
  constructor(readonly mailboxId: string, readonly why: "mailbox_erased" | "account_erased") {
    super(`mailbox ${mailboxId} has been removed; env credentials will not be recreated for it`);
    this.name = "BootstrapRefusedError";
  }
}

export async function bootstrapEnvCreds(
  db: WorkerDb, keyProvider: KeyProvider, input: BootstrapInput,
): Promise<void> {
  const d = dialect(db as unknown as Tx);
  await (db as unknown as {
    transaction: <R>(f: (t: unknown) => Promise<R>) => Promise<R>;
  }).transaction(async (raw) => {
    const tx = carryDialect(db as unknown as Tx, raw as object) as unknown as Tx;

    /* A TOMBSTONE IS NOT A TEMPLATE.
     *
     * A removal leaves the `mailboxes` row standing and deletes the credentials, so an
     * environment-bootstrap deployment restarting after one would put the person's IMAP and SMTP
     * passwords back on a mailbox they took them off. `disabled` is the status BOTH removals write
     * — plain disconnect and erase; an `error` row is a live mailbox whose last cycle failed.
     * FIRST, and inside the transaction that writes, so a removal committing mid-bootstrap loses
     * the race rather than the person losing the erasure. ONE fence call, account AND mailbox: a
     * credential re-minted for an erased mailbox is a live way back into it.
     */
    const [row] = await tx.select({
      accountId: mailboxes.accountId, status: mailboxes.status,
    }).from(mailboxes).where(eq(mailboxes.id, input.mailboxId)).limit(1);
    if (!row) return;
    try {
      await fenceErased(tx, d, { accountId: row.accountId, mailboxId: input.mailboxId });
    } catch (err) {
      // The mailbox arm answers in this module's own class: `index.ts` keys its skip on it.
      if (!(err instanceof MailboxErasedError)) throw err;
      throw new BootstrapRefusedError(input.mailboxId, "mailbox_erased");
    }
    if (row.status === "disabled") {
      throw new BootstrapRefusedError(input.mailboxId, "mailbox_erased");
    }

    const existing = await tx
      .select({ transport: mailboxCredentials.transport })
      .from(mailboxCredentials)
      .where(and(eq(mailboxCredentials.mailboxId, input.mailboxId), eq(mailboxCredentials.transport, "imap")))
      .limit(1);
    if (existing.length > 0) return; // RC3: a DB row wins — never overwrite it with env

    const now = new Date();
    const imapMeta = { host: input.imap.host, port: input.imap.port, secure: input.imap.secure, user: input.imap.user };
    const imapEnc = await keyProvider.encrypt(input.imap.pass, mailboxCredentialAssociatedData({
      accountId: row.accountId, mailboxId: input.mailboxId, transport: "imap", meta: imapMeta,
    }));
    await tx.insert(mailboxCredentials).values({
      mailboxId: input.mailboxId, accountId: row.accountId, transport: "imap",
      secretEnc: imapEnc.ciphertext, keyVersion: imapEnc.keyVersion,
      meta: imapMeta,
      updatedAt: now,
    });

    if (input.smtp) {
      // A generic IMAP mailbox usually shares its password/user with SMTP.
      const smtpPass = input.smtp.pass ?? input.imap.pass;
      const smtpMeta = {
        host: input.smtp.host, port: input.smtp.port, secure: input.smtp.secure,
        user: input.smtp.user ?? input.imap.user,
      };
      const smtpEnc = await keyProvider.encrypt(smtpPass, mailboxCredentialAssociatedData({
        accountId: row.accountId, mailboxId: input.mailboxId, transport: "smtp", meta: smtpMeta,
      }));
      await tx.insert(mailboxCredentials).values({
        mailboxId: input.mailboxId, accountId: row.accountId, transport: "smtp",
        secretEnc: smtpEnc.ciphertext, keyVersion: smtpEnc.keyVersion,
        meta: smtpMeta,
        updatedAt: now,
      });
    }
  });
}

/* Why a mailbox failed (mail 0023). `status` used to be the ENTIRE record of a failure. In one
   disk-full incident the fault quarantined a real production mailbox and the only thing anyone could
   read afterwards was `status='error'` — the diagnostic lived in the worker's memory and a log line,
   and the process had since restarted; Settings said "Sync failed" and the admin console's
   `lastError` was a hardcoded `null` with a comment apologising. These two functions are now the
   ONLY way the worker writes `mailboxes.status`. The former `setMailboxStatus(db, id, status)` is
   deliberately gone: a generic status setter is a call site that can flip a mailbox to `error` and
   forget the reason, and the whole point of this slice is that such a call site should not exist. */

/**
 * The failure taxonomy is defined ONCE, in `@trafficflow/db` beside the column it constrains
 * — it used to be written out here, again in `services/dto/types.ts`, and again in a
 * comment on the column, with nothing keeping the three in step. Re-exported so this module's
 * existing importers do not have to care where it moved.
 */
import type { MailboxErrorCode } from "@trafficflow/db";
export type { MailboxErrorCode };

/**
 * The evidence sets and the `error_detail` allowlist moved to `@trafficflow/db` for one reason:
 * the ADMIN PROJECTION has to ask the same set the write door asks, and a set that lives in the
 * worker is unreachable from `@trafficflow/services`. Classification stays here — which errno
 * means `connect` is IMAP judgement — and re-exports keep this module's importers unchanged.
 */
import {
  CONNECT_ERRNOS, SERVER_UNAVAILABLE_CODES, SERVER_UNAVAILABLE_RESPONSE_CODES,
  TIMEOUT_ERRNOS, STORAGE_SQLSTATES, CERT_CODES,
  MAILBOX_ERROR_DETAIL_MAX, MAILBOX_ERROR_DETAIL_TOKENS, isSafeMailboxErrorDetail,
  staffChannelValue,
} from "@trafficflow/db";
export { MAILBOX_ERROR_DETAIL_MAX, MAILBOX_ERROR_DETAIL_TOKENS, isSafeMailboxErrorDetail };

/** Where the throw came from. It decides only the FALLBACK, never a positive classification. */
export type MailboxErrorPhase = "attach" | "sync";

function isTlsCode(code: string): boolean {
  return code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_") || CERT_CODES.has(code);
}

/** The shapes a thrown value can carry that we are willing to READ. */
interface ErrorShape {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  authenticationFailed?: unknown;
  serverResponseCode?: unknown;
}

const codeOf = (err: unknown): string =>
  typeof (err as ErrorShape | null)?.code === "string" ? String((err as ErrorShape).code) : "";

const responseCodeOf = (err: unknown): string =>
  typeof (err as ErrorShape | null)?.serverResponseCode === "string"
    ? String((err as ErrorShape).serverResponseCode) : "";

/**
 * Classify a throw into {@link MailboxErrorCode}. IT MAY READ THE MESSAGE. IT MAY NOT STORE IT.
 * Everything structural is preferred (`err.code`, imapflow's `authenticationFailed` and
 * `serverResponseCode`) and one narrow message probe remains for authentication, because a rejected
 * password is the commonest real failure and several servers report it with no structured marker; that
 * probe is safe because its OUTPUT is a seven-value enum ({@link mailboxErrorDetail} is where the
 * storage rule lives). The `authenticationFailed` flag now sits BELOW the two named refusal sets and
 * the errno probe, not above them: imapflow stamps it in the LOGIN catch unconditionally, so it means
 * "LOGIN did not succeed", not "credentials rejected", and reading it first rendered a provider's busy minute as "the mailbox rejected the password" and quarantined on the first dial. `OVERQUOTA` stays below it, deliberately.
 */
export function classifyMailboxError(err: unknown, phase: MailboxErrorPhase): MailboxErrorCode {
  const e = err as ErrorShape | null;

  // ── ABOVE THE FLAG: what the server or the socket NAMED. See the block above. ──────────
  const server = responseCodeOf(err);
  if (SERVER_UNAVAILABLE_RESPONSE_CODES.has(server)) return "connect";

  const code = codeOf(err);
  if (code) {
    // ── OAuth token-refresh verdicts, keyed on the code the token client stamped. ──────────
    // `invalid_grant` is the ONE auth outcome: the stored refresh token is dead, the user must
    // reconnect. A token-endpoint outage carries `OAUTH_TOKEN_ENDPOINT_UNAVAILABLE` and is
    // `connect` — "retry later" — NEVER auth, so a Microsoft blip cannot quarantine every oauth
    // mailbox as bad credentials. `OAUTH_CONFIG_MISSING` (a deployment with no client secret) and
    // `OAUTH_CLIENT_REFUSED` (the endpoint refused our client) are our fault, not the mailbox's:
    // `unknown` in either phase, never `auth` and never a sync failure.
    if (code === "OAUTH_INVALID_GRANT") return "auth";
    if (code === "OAUTH_TOKEN_ENDPOINT_UNAVAILABLE") return "connect";
    if (code === "OAUTH_CLIENT_REFUSED" || code === "OAUTH_CONFIG_MISSING") return "unknown";
    if (isTlsCode(code)) return "tls";
    if (TIMEOUT_ERRNOS.has(code)) return "timeout";
    if (CONNECT_ERRNOS.has(code) || SERVER_UNAVAILABLE_CODES.has(code)) return "connect";
    if (STORAGE_SQLSTATES.has(code)) return "storage";

    // `dial-host-guard.ts`'s refusal, read by CLASS through the closed code it carries. `connect`
    // because that is what it is — no connection was made — never `auth` (nothing was presented)
    // and never `unknown`, which is where it fell before this arm existed.
    if (code === "MAILBOX_HOST_REFUSED" || code === "MAILBOX_PORT_REFUSED" || code === "MAILBOX_PLAINTEXT_REFUSED") {
      return "connect";
    }
  }

  // ── THE FLAG: "the LOGIN command did not succeed", and nothing above it explained why. ──
  if (e?.authenticationFailed === true) return "auth";

  // ── BELOW THE FLAG, UNCHANGED: reachable only when no flag was set, i.e. from a command
  //    other than LOGIN. Read the block above before moving either line. ──────────────────
  if (server === "AUTHENTICATIONFAILED" || server === "AUTHORIZATIONFAILED") return "auth";
  if (server === "OVERQUOTA") return "storage";

  const message = typeof e?.message === "string" ? e.message : "";
  if (/\b(authentication|login|credentials|password)\b.*\b(fail|refus|reject|invalid|denied)/i.test(message)
    || /\b(invalid|incorrect)\b.*\b(credentials|password|login)\b/i.test(message)) {
    return "auth";
  }

  // A throw out of the sync cycle that we cannot name is still a SYNC failure, and saying so
  // is more useful than "unknown": it tells the reader the mailbox connected and authenticated
  // and then something went wrong while reading it.
  return phase === "sync" ? "sync" : "unknown";
}

export { isProviderRefusal } from "@trafficflow/core/adapters/imap";

/**
 * The ONLY value that may be written to `mailboxes.error_detail`. NEVER `err.message`, `err.stack`,
 * or server free-text. This column is read by the account's own user AND the admin console, so what
 * goes in it is an account-isolation question before a usability one: a throw out of `runSyncCycle`
 * can embed RFC822 header bytes (a sender, a subject), and a failed login's server text can echo the
 * login argument. `packages/core/src/log.ts` already settled the same question for every log line
 * (`err` serialised to CLASS + CODE, never message + stack); this inherits that contract. The detail
 * is a MEMBERSHIP test against {@link MAILBOX_ERROR_DETAIL_TOKENS}, never a shape test — see the
 * block above that Set for the attacker-chosen token a shape test admits.
 */
export function mailboxErrorDetail(err: unknown): string | null {
  for (const candidate of [responseCodeOf(err), codeOf(err)]) {
    if (isSafeMailboxErrorDetail(candidate)) return candidate.slice(0, MAILBOX_ERROR_DETAIL_MAX);
  }
  return null;
}

/* Fencing the two lifecycle writes. Both used to be `WHERE id = ?` and nothing else —
   last-writer-wins across two boundaries the worker does not control. A LEADER HANDOFF: worker A
   loses its lock mid-flight, worker B acquires the shard, and A's late write lands, so completion
   ORDER decides the persisted truth (a healthy mailbox quarantined, or a dead one reported
   connected). THE USER'S OWN DISCONNECT: a recovery from an `error` snapshot lands after the user
   disconnected the mailbox and writes `connected`, putting it back on the roster — the user's most
   consequential action silently undone. Both are closed with a predicate IN the statement:
   `status <> 'disabled'` (the worker never has authority to un-disable) and an EXISTS against
   `worker_heartbeats` for (shard, instance, leader) — the leader epoch, one definition, not two.
   `.returning()` rather than a driver row count, so "was I fenced out?" is answerable everywhere. */

/** Who is claiming to write: this shard, and this process. Absent ⇒ unfenced (tests, backstops). */
export interface LeaderFence {
  shardIndex: number;
  instanceId: string;
}

/** `worker_heartbeats` still names THIS instance as the live leader of THIS shard. */
function leaderStillOurs(fence: LeaderFence): SQL {
  return sql`exists (
    select 1 from ${workerHeartbeats}
    where ${workerHeartbeats.shardIndex} = ${fence.shardIndex}
      and ${workerHeartbeats.instanceId} = ${fence.instanceId}
      and ${workerHeartbeats.leader} = true
  )`;
}

function lifecycleWhere(mailboxId: string, fence?: LeaderFence): SQL {
  const parts: SQL[] = [
    sql`${mailboxes.id} = ${mailboxId}`,
    // The user's disconnect outranks every worker write, whenever it happened.
    sql`${mailboxes.status} <> 'disabled'`,
  ];
  if (fence) parts.push(leaderStillOurs(fence));
  return sql.join(parts, sql` and `);
}

/**
 * Run a fenced lifecycle write — the row is CLAIMED first, and only then is the fence asked.
 * `leaderStillOurs` is an UNCORRELATED `EXISTS` over another table, and READ COMMITTED answers such a
 * subquery, when the statement carrying it has to WAIT, with the leadership the statement BEGAN with —
 * `worker_heartbeats` is another row. So a single fenced `UPDATE` that blocks on the mailbox row is
 * answered with stale leadership: the fence FAILS OPEN in exactly the handover it exists for (measured
 * against real Postgres). The fix is one transaction, two statements: a bare `SELECT … FOR UPDATE`
 * absorbs the lock wait and asserts nothing, then the fenced `UPDATE` takes a FRESH snapshot at its
 * own start (after the wait) and cannot block, because we already hold the only row it names. Unfenced callers are unchanged — one statement, no transaction, nothing to be raced out of.
 */
async function applyFenced<R extends { id: string } = { id: string }>(
  db: WorkerDb, mailboxId: string, fence: LeaderFence | undefined,
  write: (db: WorkerDb) => Promise<R[]>,
  /**
   * A CONSEQUENCE OF THE WRITE, IN THE SAME TRANSACTION — run only if the write landed.
   *
   * Present only for the promotion (see {@link clearOrganizerStandDown}), whose consequence must
   * not be able to land without the role flip or the flip without it. Its presence FORCES the
   * transaction even with no fence, because "same transaction" is the whole property: two
   * statements outside one would leave a role flipped with its consequence missing whenever the
   * process dies between them, and that is a state nothing would ever repair.
   */
  also?: (db: WorkerDb, landed: R[]) => Promise<void>,
): Promise<boolean> {
  if (!fence && !also) return (await write(db)).length > 0;
  return db.transaction(async (tx) => {
    // The claim. `.for("update")` is the point of the statement; the columns are irrelevant.
    // A row that has vanished is refused here rather than by the write that follows.
    if (fence) {
      const held = await tx.select({ id: mailboxes.id }).from(mailboxes)
        .where(eq(mailboxes.id, mailboxId)).for("update");
      if (held.length === 0) return false;
    }
    // The same cast the services layer uses between a `Db` and a `Tx`: the transaction exposes
    // the query surface these writers use, and typing every one of them against both would say
    // nothing the callers do not already state.
    const rows = await write(tx as unknown as WorkerDb);
    if (rows.length > 0 && also) await also(tx as unknown as WorkerDb, rows);
    return rows.length > 0;
  });
}

/**
 * A promotion re-opens every owed retro walk on the account — one statement, at the event.
 * `rules.retro_cursor` is the resume point of "apply this rule to existing mail" (the last committed
 * page's `messages.id`), and `messages.id` is a RANDOM uuid, so that cursor is a fence across the id
 * space, trustworthy only for the set of mailboxes the walk could see when it was written. A promotion
 * changes that set: a walk that ran while this mailbox was a READER offered none of its rows, so the
 * ones sorting BELOW the fence stay behind the walk and the next pass reads a short page as the end,
 * stamps `retro_done_at`, and never files the older half. So the fence comes down HERE, where the set
 * changes — `retro_requested_at IS NOT NULL AND retro_done_at IS NULL` is the one definition of owed work. A newly CONNECTED mailbox is deliberately not here: its mail is routed by the rule at arrival.
 */
export async function clearOwedRetroFences(db: WorkerDb, mailboxId: string): Promise<void> {
  await db.update(rules)
    .set({ retroCursor: null })
    .where(sql`${rules.retroRequestedAt} is not null
                 and ${rules.retroDoneAt} is null
                 and ${rules.accountId} = (
                   select mb.account_id from ${mailboxes} mb where mb.id = ${mailboxId}
                 )`);
}

/**
 * The same fence, over the mail-bearing writes — `SyncDeps.fence` for one mailbox. `applyFenced`
 * covers the two LIFECYCLE writes; this covers everything `runSyncCycle` persists, with the SAME
 * leadership definition and the SAME two-statement shape, for the same EvalPlanQual reason: a bare
 * `SELECT … FOR UPDATE` on the MAILBOX row absorbs the lock wait, then the leadership check is its
 * own statement with a fresh snapshot. That first statement READS `status` off the row it already
 * holds and reports it as the third outcome (`removed`), so the removal question costs every fenced
 * writer nothing and `sync.ts` still decides what a status means. A LOST SHARD and a GONE MAILBOX
 * are different verdicts; a zero-row read reported the second as the first. `lost` is the tripwire.
 */
export function makeSyncWriteFence(
  db: WorkerDb, mailboxId: string, fence: LeaderFence, lost: () => boolean = () => false,
): SyncWriteFence {
  const leaderRow = () => and(
    eq(workerHeartbeats.shardIndex, fence.shardIndex),
    eq(workerHeartbeats.instanceId, fence.instanceId),
    eq(workerHeartbeats.leader, true),
  );
  return {
    lost,
    async stillLeader(): Promise<boolean> {
      if (lost()) return false;
      // Tagged for the same reason the transaction below is: this read is our database, and a
      // failure of it must not be read as the customer's IMAP host refusing a mutation. See
      // `db-fault.ts`.
      const rows = await asDatabaseFault("fence.stillLeader", () =>
        db.select({ shardIndex: workerHeartbeats.shardIndex })
          .from(workerHeartbeats).where(leaderRow()));
      return rows.length > 0;
    },
    async transaction<T>(
      fn: (repo: DrizzleRepo) => Promise<T>,
      folderAccountId?: string,
      ingestAccount?: string,
      incoming?: string | null,
    ): Promise<FenceVerdict<T>> {
      if (lost()) return { fenced: true };
      // The other half of the sync loop's database surface. `SyncDeps.repo` is wrapped where the
      // worker builds it; this is the seam that does not go through it — the fence's own `BEGIN`, its
      // two guard statements, and the `COMMIT`. A connection that dies between the claim and the
      // commit throws from HERE, and untagged it was indistinguishable from a mailbox fault
      // (`rt.failures++`, and at `maxSyncFailures` a customer's row saying `error` because our pooler
      // dropped a connection). The callback's own throws are already tagged (it is handed a wrapped
      // repo) and the tag is idempotent, so a per-message `23505` still arrives as itself under one
      // wrapper and classifies to the message domain.
      return asDatabaseFault("fence.transaction", () => db.transaction(async (tx) => {
        const w = tx as unknown as WorkerDb;
        const bound = carryDialect(db, tx) as unknown as Tx;
        // Ingest may take the rule-key lock. Folder retirement needs settings instead.
        if (ingestAccount !== undefined) {
          if (folderAccountId !== undefined) throw new Error("Cannot retire a folder during message ingest");
          await lockThreadStructure(bound, ingestAccount, incoming);
        } else if (folderAccountId !== undefined) {
          await lockSettingsStamp(
            bound as unknown as LedgerTx,
            folderAccountId,
            new Date(),
            "existing",
          );
        }
        // `status` rides the statement that was already taking this row — the whole of the third
        // outcome's cost. Under EvalPlanQual the value is the one the row carries AFTER any lock
        // wait this statement absorbed, which is why a removal that held the row first is read as
        // its tombstone rather than as the state it had when this transaction began.
        const held = await w.select({ id: mailboxes.id, status: mailboxes.status }).from(mailboxes)
          .where(and(eq(mailboxes.id, mailboxId), ingestAccount ? eq(mailboxes.accountId, ingestAccount) : undefined)).for("update");
        if (held.length === 0) return { fenced: false as const, removed: null };
        const status = held[0]!.status;
        if (mailboxIsGoneForWrites(status)) return { fenced: false as const, removed: status };
        const still = await w.select({ shardIndex: workerHeartbeats.shardIndex })
          .from(workerHeartbeats).where(leaderRow());
        if (still.length === 0) return { fenced: true as const };
        // The tx-scoped repo, exactly as `WorkerRepo.transaction` would have built it — the
        // group's writes commit with the leadership verdict or not at all. Wrapped, so a write
        // that fails inside the group names the database as its origin rather than being
        // classified from a code that a dead IMAP host produces identically.
        return {
          fenced: false as const,
          // `carryDialect`, not the bare `tx`: the transaction object does not inherit the
          // connection's dialect brand, and a repository built straight from it refuses on its
          // first locking statement — which is every write this fence exists to group.
          // And the batched ingest's door (`ingest-run.ts`), over the same transaction.
          result: await fn(markDatabaseFaults(withIngestRuns(makeDrizzleRepo(bound)), "repo")),
        };
      }));
    },
  };
}

interface FailureWriteOptions {
  preserveOrganizerFolderBlock?: boolean;
  fence?: LeaderFence;
  now?: Date;
  retryAfter?: Date | null;
  kickAsRead?: string | null;
}

// A connection change leaves subscription closure and known folder refusals in force.
function syncBlockAfterConnectionChange(
  preserveOrganizerFolderBlock: boolean | undefined, reason: MailboxSyncBlockReason | null = null,
  since: SQL | null = null,
): { syncBlockedReason: SQL | MailboxSyncBlockReason | null; syncBlockedSince: SQL | null } {
  if (!preserveOrganizerFolderBlock) return { syncBlockedReason: reason, syncBlockedSince: since };
  const keep = inArray(mailboxes.syncBlockedReason, ["organizer_folders_unavailable", "account_closed"]);
  return {
    syncBlockedReason: sql`case when ${keep} then ${mailboxes.syncBlockedReason} else ${reason} end`,
    syncBlockedSince: sql`case when ${keep} then ${mailboxes.syncBlockedSince} else ${since} end`,
  };
}

function kickMatches(stamp: string | null): SQL {
  return sql`${mailboxes.syncRequestedAt}::text is not distinct from ${stamp}`;
}

function failureWriteWhere(mailboxId: string, opts: FailureWriteOptions): SQL | undefined {
  return and(lifecycleWhere(mailboxId, opts.fence),
    opts.kickAsRead === undefined ? undefined : kickMatches(opts.kickAsRead));
}

const AUTH_RETRY_WINDOW_MS = 24 * 60 * 60_000;

export function authRetryDeadline(mb: Pick<EnabledMailbox, "status" | "errorCode" | "failedAt">): number {
  return mb.status === "error" && mb.errorCode === "auth" && mb.failedAt !== null
    ? mb.failedAt.getTime() + AUTH_RETRY_WINDOW_MS
    : Infinity;
}

/**
 * Record that a mailbox is quarantined AND why — one statement, so `status` and its reason can never
 * disagree. Returns false when the write was fenced out. `failed_at` holds the start of the
 * outage, or the start of the new failure when it changes to or from a sign-in rejection.
 * `retry_count` increments in SQL so the size of the outage survives
 * the restart that resets the in-memory backoff map. Those two counters answer different questions and
 * are ALLOWED to disagree after a deploy. THE DETAIL IS RE-CHECKED HERE: `detail` is `string | null`,
 * so `{ detail: err.message }` typechecked and was stored verbatim into a column both the account
 * owner and admin console read, with no database constraint behind it — so the allowlist is applied AT THE WRITE, and an unrecognised detail is dropped to NULL rather than refused.
 */
export async function markMailboxFailed(
  db: WorkerDb, mailboxId: string,
  failure: { code: MailboxErrorCode; detail: string | null },
  opts: FailureWriteOptions = {},
): Promise<boolean> {
  const now = opts.now ?? new Date();
  const at = sql`${now.toISOString()}::timestamptz`;
  const sameFailure = sql`(${mailboxes.errorCode} is not distinct from 'auth') = ${failure.code === "auth"}`;
  const failedAt = sql`case when ${sameFailure} then coalesce(${mailboxes.failedAt}, ${at}) else ${at} end`;
  const retryAfter = failure.code === "auth" && opts.retryAfter
    ? sql`least(${opts.retryAfter.toISOString()}::timestamptz,
        ${failedAt} + ${AUTH_RETRY_WINDOW_MS} * interval '1 millisecond')`
    : opts.retryAfter;
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes).set({
    status: "error",
    // The column is TEXT with no CHECK, so `MailboxErrorCode` is a compiler claim and a cast
    // ends it. The door REFUSES a non-member rather than coercing: a code we did not choose
    // means the caller has a defect, and writing `unknown` over it would hide that.
    errorCode: staffChannelValue("mailboxes.error_code", failure.code),
    // COERCES, and it is the one channel in the registry that does — see `staffChannelValue`'s
    // block. The candidate comes off the wire, so refusing would let a mail server fail the
    // quarantine write by answering with a word we do not know.
    errorDetail: isSafeMailboxErrorDetail(failure.detail) ? failure.detail : null,
    // The caller supplies the backoff. For rejected sign-ins it is bounded by the cutoff.
    // Only an explicit null clears the existing backoff.
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    failedAt,
    retryCount: sql`${mailboxes.retryCount} + 1`,
    // Mail migration 0029: a quarantine is an ANSWER, so the "we declined to serve this" note goes. A row
    // that said both would tell the mailbox's owner "your mailbox rejected the password" and "we could not
    // read the organizer lease" at once, and only one of those can be the reason it is not syncing.
    ...syncBlockAfterConnectionChange(opts.preserveOrganizerFolderBlock),
  }).where(failureWriteWhere(mailboxId, opts)).returning({ id: mailboxes.id }));
}

/**
 * Record recovery after a successful sync or, with an attach stamp, after a successful
 * sign-in for a mailbox that was rejected. Status and failure are cleared together.
 *
 * Atomic with the status flip on purpose — a `status='connected'` row sitting next to a stale
 * `error_code` would be exactly the kind of half-truth this slice exists to remove, and the UI
 * would render "connected" and "the mailbox rejected the password" side by side.
 */
export async function markMailboxConnected(
  db: WorkerDb, mailboxId: string, opts: {
    fence?: LeaderFence; authKickAsRead?: string | null; preserveOrganizerFolderBlock?: boolean;
  } = {},
): Promise<boolean> {
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes).set({
    status: "connected", errorCode: null, errorDetail: null, failedAt: null, retryCount: 0,
    retryAfter: null,
    // A successful login or sync invalidates the previous block. The roster will record
    // a new reason if the mailbox is still blocked.
    ...syncBlockAfterConnectionChange(opts.preserveOrganizerFolderBlock),
  }).where(and(
    lifecycleWhere(mailboxId, opts.fence),
    opts.authKickAsRead === undefined ? undefined
      : and(eq(mailboxes.errorCode, "auth"), kickMatches(opts.authKickAsRead)),
  )).returning({ id: mailboxes.id }));
}

/* Standing down is not failing (mail 0027). A mailbox another organizer holds is a mailbox in perfect
   health that we must stop touching. It gets its own write site rather than a `markMailboxFailed`
   with a creative code: `status='error'` would put it in the retry rotation with an exponential
   backoff, page nobody's attention, and tell the account's user their mailbox is broken. It is
   `status='disabled'`, which `loadEnabledMailboxes` already excludes and `reconcileRoster` already
   detaches — no new teardown machinery. THE FOUR FAILURE COLUMNS ARE CLEARED IN THE SAME STATEMENT,
   for the reason `markMailboxConnected` clears them: a row that says "organized elsewhere" beside a
   stale "the mailbox rejected the password" is the half-truth 0023 exists to remove. */

import { type MailboxDisabledReason, isMailboxDisabledReason } from "@trafficflow/db";
export type { MailboxDisabledReason };

/**
 * The one-shot asks AS THE DECISION READ THEM at its start. A role change happens at the END of a
 * gate that began by reading this row, and the person can press a button during it.
 */
export interface OneShotsAsRead {
  /** `release_requested_at` when this decision began. `undefined` ⇒ the caller named no reading. */
  releaseRequestedAt?: Date | null;
  /** `takeover_authorized_at` when this decision began. Same rule, same reason. */
  takeoverAuthorizedAt?: Date | null;
}

/**
 * SPEND A ONE-SHOT ONLY WHERE THE DECISION SPENDING IT ACTUALLY SAW IT.
 *
 * A one-shot is spent by the event that CAUSED it, never by a later event passing through: an
 * unconditional `null` cannot tell the ask the gate read from one pressed while the gate ran, so
 * the second press — the person's latest word — was erased by a promotion that predates it.
 * `asRead` is the value at the decision's START, so `<=` keeps anything newer and clears exactly
 * what the decision judged. `null` read ⇒ clear nothing (nothing standing now is ours to spend).
 * `undefined` ⇒ no reading named, the unconditional clear, as `fence` treats its own absence.
 *
 * AT THE READING'S PRECISION. The column keeps microseconds and `asRead` is a `Date`, which keeps
 * milliseconds, so a stamp the database clock wrote never compared `<=` its own reading and was
 * never spent: every visit promoted again. The column is truncated for the compare only (never
 * written back); a press counts as newer from the next millisecond on. Every product writer stamps
 * a JavaScript `Date`, so two of its presses inside one millisecond are already one value.
 */
function spendOneShot(db: unknown, column: AnyPgColumn, asRead: Date | null | undefined): SQL | null {
  if (asRead === undefined) return null;
  if (asRead === null) return sql`${column}`;
  const d = dialect(db);
  return sql`case when ${d.truncMs(column)} <= ${d.ts(asRead)} then null else ${column} end`;
}

/**
 * Stand a mailbox down: `organizer_role='reader'` plus the holder columns, atomically. Returns false
 * when FENCED OUT. This used to write `disabled` with the lease reason; mail 0083 moved the decision
 * onto the role and left `disabled_reason` with no writer here. An unrecognised reason is COERCED,
 * never dropped and never thrown: `markMailboxFailed` drops an unsafe `error_detail` to NULL because a
 * mailbox must never stay un-quarantined over a bookkeeping value, and the same principle points the
 * other way — a mailbox must never keep ORGANIZING because its stand-down reason was unrecognised, and
 * it must not land with `disabled_reason` NULL (which means "disabled for a non-lease reason", a lie
 * the UI reads). So an unrecognised value becomes `organized_elsewhere:unknown`: imprecise, true, and inside mail 0027's CHECK constraint. The parameter is already a `MailboxDisabledReason`, so this guards a call site nobody has written.
 */
export interface StandDownHolder {
  /** The winning claim's kind. `null` when the claim was malformed — 'unknown' is then written. */
  kind?: OrganizerKind | null;
  /**
   * `X-Ohmail-Install-Id` — WHICH install, as opposed to which KIND of one. The kind is one of three
   * words and answers "what sort of thing holds this mailbox"; it was read as "is this us", which is
   * only the same question when there is one install per kind. `lease.ts` scopes the Cloud id by
   * environment precisely so that it is not (two Cloud deployments over one mailbox is a designed-for
   * state), and the claim removal matches on this id, so this is the unit the row must carry for the
   * API tier to decide on the same one. `null` when the claim was malformed or carried none; that
   * writes NULL, which every caller must read as NOT ours.
   */
  installId?: string | null;
  /** `X-Ohmail-Display-Name`, header-safe and capped at the write. */
  displayName?: string | null;
  /** `X-Ohmail-Claimed-At` — when they became the organizer. */
  claimedAt?: Date | null;
  /** The lease's occupancy as this read saw it. */
  state?: OrganizerState | null;
  /**
   * `X-Ohmail-Capabilities` off the winning claim (0.14.1) — what the holder offers a reader.
   * `undefined`/`null`/`[]` all write NULL (via {@link capabilitiesColumn}), which reads as "we
   * have not looked" or "nothing offered" — the same fail-safe absence {@link state}'s own NULL
   * already carries.
   */
  capabilities?: readonly string[] | null;
}

export async function markMailboxStoodDown(
  db: WorkerDb, mailboxId: string, reason: MailboxDisabledReason,
  opts: {
    fence?: LeaderFence; by?: StandDownHolder; now?: Date;
    /** The one-shots as this decision read them at its start. See {@link OneShotsAsRead}. */
    asRead?: OneShotsAsRead;
    /**
     * A CONSEQUENCE OF THE DEMOTION, IN THE SAME TRANSACTION — {@link applyFenced}'s `also`,
     * exposed here for the one caller that has one: the stand-down's HANDOVER of pending local
     * moves. Two transactions could leave a demotion with its handover missing (every not-yet-
     * exported intent stranded on a reader for ever) or a handover with its demotion missing
     * (requests minted for a mailbox this install still believes it organizes). It also runs
     * after `applyFenced`'s `FOR UPDATE`, which is what makes the handover's own read complete —
     * see `exportPendingMovesOnStandDown`.
     */
    also?: (db: WorkerDb) => Promise<void>;
  } = {},
): Promise<boolean> {
  const safe: MailboxDisabledReason =
    isMailboxDisabledReason(reason) ? reason : "organized_elsewhere:unknown";
  // The kind, from the CLAIM where there is one and from the reason otherwise. The fallback keeps the
  // column populated for a malformed claim, whose reason is the honest `organized_elsewhere:unknown`.
  // The claim's kind is the ENGINE's name for it (`holderKind`): a claim from a future protocol
  // reads `unknown` here as it does on the reader's peek, whatever its kind header says, so the
  // stand-down and the next cycle's peek name one holder one way
  // (STAND-DOWN-AND-PEEK-NAME-AN-UNRANKABLE-HOLDER-TWO-WAYS).
  // THROUGH THE WRITE DOOR, not a cast: the middle term is a word cut out of a reason string,
  // so the assertion was making a claim the expression cannot keep. `organized_by_kind` is a
  // widenable set, which the device store carries no CHECK for at all — this is the refusal on
  // both dialects, and an unrankable peer becomes `unknown` exactly as it did.
  const kind = organizerKindColumn(opts.by?.kind ?? safe.split(":")[1]);
  const installId = opts.by?.installId ?? null;
  const holderName = organizerDisplayName(opts.by?.displayName ?? null);
  const state = opts.by?.state ?? null;
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes).set({
    // Mail 0083: the role, not the status. This used to write `status: "disabled"` plus the reason,
    // and the mailbox left the roster. A loser is now a READER — connected, syncing, mirroring — so
    // the status is untouched and the role carries the whole decision. Four consequences, each once
    // handled by the status flip and now by this column: `loadEnabledMailboxes` keeps returning the
    // row, so the mirror keeps growing; `closeStoodDownAppointments` keys on `organizer_role =
    // 'reader'` (it used to key on `disabled` + a reason, which nothing writes now); `disabled` goes
    // back to meaning tombstone or plan-disable, with no second reading; and `disabled_reason` gains
    // NO writer here — the column stays for the rows that carry it and for the clear, nothing new.
    organizerRole: "reader",
    /* ── THE ASK GOES WITH THE ROLE IT WAS MADE UNDER ──────────────────────────────────────
     *
     * `release_requested_at` outlived every role change but the release's own, so a takeover left
     * the loser's standing "stop organizing" on a row that now names the WINNER — one row carrying
     * one install's request while another organizes the mailbox. The read side already refuses to
     * treat the stamp as an authority on who organizes, so nothing false renders today; the write
     * side still let the two disagree, which a later reader can only be right about by accident.
     * Every writer that makes the statement untrue clears it in the same statement — the one it
     * READ, and not one pressed while this gate ran, which is the person's latest word and outlives
     * a demotion decided before it. Literally the same function as the promotion's. */
    releaseRequestedAt: spendOneShot(db, mailboxes.releaseRequestedAt, opts.asRead?.releaseRequestedAt),
    organizedByKind: kind,
    // Mail 0092 — WHICH install, beside WHAT kind. See `StandDownHolder.installId`.
    organizedByInstallId: installId,
    // Header-safe and capped at the write site — this is a CUSTOMER'S MACHINE NAME arriving out
    // of another install's RFC822 header. Empty becomes NULL: "the claim did not say" is a
    // different fact from "the claim named the empty string", and only one of them renders.
    organizedByName: holderName,
    organizedSince: opts.by?.claimedAt ?? null,
    // The occupancy as THIS read saw it. Persisted now  because a reader cycle
    // refreshes it every pass — see the column's own note for why `lease.ts` argued it must not
    // be, and why that premise moved.
    organizerState: state,
    // Mail 0089 — the fifth holder column, on the same read. Whether a request may be OFFERED to
    // this reader rests on this and `organizerState` together (`readRequestEligibility`).
    organizedByCapabilities: capabilitiesColumn(opts.by?.capabilities),
    // Standing down is not failing. See the block above.
    errorCode: null, errorDetail: null, failedAt: null, retryCount: 0,
    // The new holder answers who organizes. A folder refusal stays until the scan verifies recovery.
    ...syncBlockAfterConnectionChange(true),
    // Mail 0039, for the same reason as the four failure columns above it: standing down is not
    // failing, so there is no attempt to schedule. A leftover backoff on a mailbox somebody else
    // is organizing would also outlive the stand-down — a user who takes this mailbox back to
    // Cloud would find it parked behind a wait that was never about them.
    retryAfter: null,
    // The authorization is spent by definition: we are no longer the organizer, so becoming one
    // again is a new BECOMING and needs a new explicit action (§4, "No seize-back"). The one this
    // gate READ, on the promotion's rule: "Organize here", pressed while the gate was losing the
    // election, asks for a becoming this demotion never weighed, and clearing it would spend a
    // press on its own refusal — the same defect wearing the other column's name.
    takeoverAuthorizedAt: spendOneShot(db, mailboxes.takeoverAuthorizedAt, opts.asRead?.takeoverAuthorizedAt),
    // Mail 0088 — and BEING BEATEN IS NOT RELEASING. A row that carried both would report the
    // quieter of the two events to a person whose mailbox somebody else has just taken, and the
    // claim-back screen would name no previous holder on the one occasion there is one.
    organizerReleasedAt: null,
    // Mail 0135 — and a resume that lost to a live holder is answered: no second stamp next pass.
    organizerParkedAt: null,
    // Mail 0088: the organizing situation just changed, so say when. One of the five writers of the
    // (role, state, holder) triple, and every one stamps this in the SAME statement as the fact it is
    // announcing — not a second write, for the reason the holder columns ride this statement: a row
    // that says `reader` while its event instant still describes the previous situation is a client
    // rendering yesterday's sentence, with nothing anywhere to notice it. `organizer_event_seen_at` is
    // deliberately NOT cleared — the notice is `event_at > seen_at`, so advancing `event_at` is the
    // whole of "show this again", and clearing the acknowledgement would lose the record of an older
    // dismissal for no gain. AND ONLY ON A CHANGE: a row already a reader of this same holder in
    // this same state (a standing press that lost to it again) keeps its instant, or a notice the
    // person dismissed comes back about nothing. The SET reads the PRE-update row.
    organizerEventAt: sql`case when ${mailboxes.organizerRole} = 'reader'
      and ${mailboxes.organizedByKind} is not distinct from ${kind}
      and ${mailboxes.organizedByInstallId} is not distinct from ${installId}
      and ${mailboxes.organizedByName} is not distinct from ${holderName}
      and ${mailboxes.organizerState} is not distinct from ${state}
      then ${mailboxes.organizerEventAt} else ${dialect(db as unknown as Tx).ts(opts.now ?? new Date())} end`,
    // Another install's claim won: a held look, so the gap window and its offer close (mail 0151).
    gapSince: null, gapLetters: null, gapPressedAt: null, gapStrangers: null,
    // Mail 0169 — this tenure's drains are no longer a start for anybody's window.
    organizedThrough: null,
    // Mail 0169 — a verdict that is not `held` ends a held stretch the row recorded.
    ...(state === "held" ? {} : { heldElsewhereUntil: heldElsewhereUntilOnLeave(dialect(db as unknown as Tx)) }),
  }).where(lifecycleWhere(mailboxId, opts.fence)).returning({ id: mailboxes.id, accountId: mailboxes.accountId }),
  // The handover, then the arrangement's doorbell: a reader serves the organizer's document for
  // this mailbox from here on, and a surface learns it from the delta, not at its next boot.
  async (w, landed) => {
    await opts.also?.(w);
    await ringMailboxProfile(w, landed, mailboxId);
  });
}

/** The `mailbox_profile` change for a role flip that landed, inside the flip's own transaction. */
async function ringMailboxProfile(
  w: WorkerDb, landed: ReadonlyArray<{ accountId: string }>, mailboxId: string,
): Promise<void> {
  const accountId = landed[0]?.accountId;
  if (accountId !== undefined) await recordMailboxProfileChange(w as unknown as LedgerTx, accountId, mailboxId);
}

/**
 * The person asked this install to stop organizing this mailbox, and keep the mail (0.14.1) — the
 * third way a row stops being an organizer, and the first nobody else caused (`markMailboxStoodDown`
 * names a winner; `MailboxService.delete` retires the row; this keeps credentials, consent and mirror
 * and the next cycle is a READER cycle). EVERY HOLDER COLUMN IS CLEARED, the difference from a
 * stand-down: there is no winner, so leaving them would put "organized by ohmail Cloud" on a mailbox
 * nothing is organizing — the banner lying just as the person pressed the button that stops it.
 * `organizer_state` goes to NULL so `standDownMemory` reads reader/consented/no-holder/no-state as the
 * RELEASED arm and answers `null`. The release request is SPENT here (like `takeover_authorized_at`), or it would answer every later gate and an install asked to stop could never be asked to start. FENCED like every lifecycle write.
 */
export async function markMailboxReleased(
  db: WorkerDb, mailboxId: string,
  opts: {
    fence?: LeaderFence; now?: Date;
    /**
     * WHAT AUTHORIZED THIS RELEASE (mail 0124, the wall). The default is the person's standing
     * request, guarded below by `releaseRequestedAt IS NOT NULL` so a stale write cannot undo a
     * newer "Organize here" press. `account_parked` is the roster standing Cloud down because the
     * account's subscription ended: there is no request to spend, so the guard is
     * `organizer_role = 'organizer'` instead — once per closure by the row's own state, and a row
     * already a reader (somebody else organizes, or the park already ran) is never touched.
     */
    cause?: "release_request" | "account_parked";
  } = {},
): Promise<boolean> {
  // One instant for the release, its marker and its event, so the three agree to the millisecond.
  const now = opts.now ?? new Date();
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes).set({
    organizerRole: "reader",
    // Nobody holds it. See the header — this is the whole difference from a stand-down.
    organizedByKind: null,
    // Mail 0092 — nobody holds it, so no id names anybody.
    organizedByInstallId: null,
    organizedByName: null,
    organizedSince: null,
    organizerState: null,
    // Mail 0089 — the fifth holder column. Nobody holds it, so nobody offers anything.
    organizedByCapabilities: null,
    // Spent. One ceasing, not a standing refusal.
    releaseRequestedAt: null,
    // AND THE RECORD THAT IT HAPPENED. The ask is gone; without this the row is byte-identical to a
    // stood-down reader whose winner has since gone away, and `standDownMemory` would have to
    // derive "released" from an absence three other writers also produce. See the column.
    organizerReleasedAt: now,
    // Mail 0135 — WHO released it. Only the wall's park writes the marker; the person's own release
    // clears one, so a mailbox they stopped is never resumed on its own.
    organizerParkedAt: opts.cause === "account_parked" ? now : null,
    // AND ANY UNSPENT TAKEOVER GOES WITH IT. The two stamps are contradictory instructions about
    // the same mailbox, and a release that left a becoming authorized would be promoted straight
    // back by the very next gate — the control undoing itself, which is this feature's own named
    // risk. The `FOR UPDATE` on the service side keeps the two presses ordered; this is what makes
    // the LOSING order harmless rather than merely unlikely.
    takeoverAuthorizedAt: null,
    // A subscription closure leaves the mailbox's own failure and retry schedule in place.
    ...(opts.cause === "account_parked" ? {} : {
      errorCode: null, errorDetail: null, failedAt: null, retryCount: 0, retryAfter: null,
    }),
    ...syncBlockAfterConnectionChange(true),
    // Mail 0088 — the fifth writer of the triple. See `markMailboxStoodDown`'s note.
    organizerEventAt: now,
    /* THE GAP WINDOW OPENS WHERE THIS TENURE'S LAST FINISHED DRAIN BEGAN (mail 0169), never after
       the person's press (mail 0151) — but never earlier than a holder this row recorded since the
       promotion: a release withheld behind another install's live claim starts at `now()`, so the
       window never reaches back over that tenure. The holder columns are the look's, written on
       every visit that withholds. The wall's park opens no window: organizing resumes by its join.
       `coalesce` keeps an earlier start. */
    ...(opts.cause === "account_parked" ? {} : {
      gapSince: sql`coalesce(${mailboxes.gapSince}, case when ${mailboxes.organizedByKind} is null
        and ${mailboxes.organizedByName} is null and ${mailboxes.organizedByInstallId} is null
        then ${handBackStart(dialect(db as unknown as Tx), sql`${mailboxes.releaseRequestedAt}`)} end, now())`,
    }),
    organizedThrough: null,
    // Mail 0169 — a release past a holder this row recorded ends that held stretch.
    heldElsewhereUntil: heldElsewhereUntilOnLeave(dialect(db as unknown as Tx)),
  }).where(and(
    lifecycleWhere(mailboxId, opts.fence),
    /* THE REQUEST MUST STILL BE STANDING (the default cause). A worker carries a release decision
       from the start of its cycle to the write at the end of it, and in between the person can
       press "Organize here" — which cancels the request and writes a takeover. Without this the
       stale write won: it cleared the newer takeover and released a mailbox against the person's
       LAST press, which is the control undoing itself. Requiring the stamp it was authorised by
       to still be there makes the losing order harmless rather than merely unlikely — the same
       argument the `FOR UPDATE` on the service side already makes for two presses racing.
       The PARK cause has no request to spend; its guard is the role itself (see `cause`). */
    opts.cause === "account_parked"
      ? eq(mailboxes.organizerRole, "organizer")
      : isNotNull(mailboxes.releaseRequestedAt),
  )).returning({ id: mailboxes.id, accountId: mailboxes.accountId }),
  // A reader again: the cached document, where there is one, is what a surface presents.
  (w, landed) => ringMailboxProfile(w, landed, mailboxId));
}

/* Declining to serve is neither failing nor standing down (mail 0029). A third state, needing its
   own pair of writes. The founding incident: the first real production mailbox did not sync for half
   an hour while its row said `connected`, `error_code = NULL`, `last_sync_at = NULL` — the worker knew
   the answer (`attach_lease_unavailable`, every 30 s) and wrote it only to stdout. Three branches
   behave this way, and none may reuse an existing write site: `markMailboxFailed` would be WRONG
   (`status='error'` puts the mailbox into the retry rotation and tells the user it is broken — "an
   infrastructure fault can never quarantine a mailbox"), and `markMailboxStoodDown` would be worse
   (`disabled` is STICKY, so a transient hiccup would permanently disconnect). So `status` IS NOT
   TOUCHED and neither are the four failure columns: these functions write exactly two columns and read
   none, safe on a mailbox in any state, and the four sites that own `status` each clear these two. */

import { type MailboxSyncBlockReason, isMailboxSyncBlockReason } from "@trafficflow/db";
export type { MailboxSyncBlockReason };
export { isMailboxSyncBlockReason };

/**
 * Record that this process is NOT SERVING a mailbox it knows is expected, and why. Returns false when
 * FENCED OUT — deliberately fenced even though it touches no lifecycle column, because the two columns
 * describe THIS process's relationship to the mailbox and a surrendered leader's late note is as stale
 * as its late failure write. Idempotent by `COALESCE`, which is why the caller may repeat it:
 * `reconcileRoster` calls this every pass while the block lasts, `sync_blocked_since` holds the start
 * of the CURRENT block, and the repeat is what converges the row when ANOTHER writer clears the columns
 * (a `PATCH /mailboxes/:id`) while the block is still in force. `.toISOString()` plus an EXPLICIT CAST,
 * copied from `markMailboxFailed`: inside a raw `sql` fragment postgres-js binds a bare `Date` as TEXT while PGlite accepts it, so the unit suite stays green while production throws (bitten twice).
 */
export async function markMailboxSyncBlocked(
  db: WorkerDb, mailboxId: string, reason: MailboxSyncBlockReason,
  opts: {
    fence?: LeaderFence; now?: Date;
    /** The row's kick stamp as the decision read it: the write lands only while it is unchanged. */
    kickAsRead?: string | null;
  } = {},
): Promise<boolean> {
  const now = opts.now ?? new Date();
  // THE WRITE DOOR for a widenable set (mail 0029 opened it, mail 0102 widened it). The device
  // store carries no CHECK for it, so the membership test is the refusal on both dialects — and
  // the typed parameter is not one: this function is reachable from code the compiler never saw.
  const member = closedSetValue("mailboxes_sync_blocked_reason_shape", reason);
  const at = sql`${now.toISOString()}::timestamptz`;
  const hadFolderBlock = eq(mailboxes.syncBlockedReason, "organizer_folders_unavailable");
  const closingWithFolderBlock = reason === "account_closed" ? hadFolderBlock : sql`false`;
  const folderRefusal = reason === "organizer_folders_unavailable";
  const refusalWhileParked = folderRefusal ? eq(mailboxes.syncBlockedReason, "account_closed") : sql`false`;
  const folderBlockSince = sql`coalesce(${mailboxes.organizerFolderBlockSince},
    case when ${hadFolderBlock} then ${mailboxes.syncBlockedSince} end, ${at})`;
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes).set({
    syncBlockedReason: sql`case when ${refusalWhileParked} then ${mailboxes.syncBlockedReason} else ${member} end`,
    syncBlockedSince: sql`case
      when ${closingWithFolderBlock} then ${at}
      when ${refusalWhileParked} then ${mailboxes.syncBlockedSince}
      when ${folderRefusal} then ${folderBlockSince}
      else coalesce(${mailboxes.syncBlockedSince}, ${at}) end`,
    // Track filing independently so a closure can replace the visible block while a cycle finishes.
    organizerFolderBlockSince: reason === "account_closed" || folderRefusal ? sql`case
      when ${closingWithFolderBlock} or ${folderRefusal} then ${folderBlockSince}
      else ${mailboxes.organizerFolderBlockSince} end` : undefined,
  }).where(and(
    lifecycleWhere(mailboxId, opts.fence),
    opts.kickAsRead === undefined ? undefined : kickMatches(opts.kickAsRead),
    reason === "account_closed" || folderRefusal ? undefined : sql`
      ${mailboxes.syncBlockedReason} is distinct from 'account_closed'
      and ${mailboxes.syncBlockedReason} is distinct from 'organizer_folders_unavailable'`,
  )).returning({ id: mailboxes.id }));
}

/**
 * The mailbox answered and sent more than one pass takes. Record the block and backoff,
 * clearing any earlier sign-in rejection. A read limit leaves other failure counts alone.
 * On a mailbox no cycle has completed yet it also stamps `sync_progress_at` (mail 0130), as
 * {@link stampImportProgress} does after one: the `sync_lag` alert then calls a first import alive.
 */
export async function markMailboxReadLimited(
  db: WorkerDb, mailboxId: string,
  opts: FailureWriteOptions = {},
): Promise<boolean> {
  return markMailboxSoftBlocked(db, mailboxId, "read_limited", opts);
}

/**
 * The mail server declined to serve this cycle for now (mail 0130) — a throttle, or RFC 5530
 * `UNAVAILABLE`/`LIMIT`. The same soft block and backoff as {@link markMailboxReadLimited}, and no
 * progress stamp: the server answered and read nothing out.
 */
export async function markMailboxProviderUnavailable(
  db: WorkerDb, mailboxId: string,
  opts: FailureWriteOptions = {},
): Promise<boolean> {
  return markMailboxSoftBlocked(db, mailboxId, "provider_unavailable", opts);
}

/**
 * A cycle read this never-completed mailbox and ended on one of our ceilings (mail 0130): stamp
 * `sync_progress_at` and nothing else, so the `sync_lag` rule reads the first import as alive.
 * The cycle's failure arm calls it on every such end, because one bounded cycle is not yet a
 * quarantine and would otherwise stamp nothing. Guarded on `last_sync_at IS NULL` in the statement;
 * `false` when there was nothing to stamp or the fence refused. A completed cycle with a backlog
 * moves the same column through {@link stampImportProgress}.
 */
export async function stampSyncProgress(
  db: WorkerDb, mailboxId: string, opts: { fence?: LeaderFence; now?: Date } = {},
): Promise<boolean> {
  const now = opts.now ?? new Date();
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes)
    .set({ syncProgressAt: sql`${now.toISOString()}::timestamptz` })
    .where(and(lifecycleWhere(mailboxId, opts.fence), isNull(mailboxes.lastSyncAt)))
    .returning({ id: mailboxes.id }));
}

async function markMailboxSoftBlocked(
  db: WorkerDb, mailboxId: string, reason: "read_limited" | "provider_unavailable",
  opts: FailureWriteOptions,
): Promise<boolean> {
  const now = opts.now ?? new Date();
  const at = sql`${now.toISOString()}::timestamptz`;
  // A temporary refusal or a read limit supersedes a previous sign-in rejection.
  const wasAuthError = sql`${mailboxes.status} = 'error' and ${mailboxes.errorCode} = 'auth'`;
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes).set({
    status: sql`case when ${wasAuthError} then 'connected' else ${mailboxes.status} end`,
    errorCode: sql`case when ${wasAuthError} then null else ${mailboxes.errorCode} end`,
    errorDetail: sql`case when ${wasAuthError} then null else ${mailboxes.errorDetail} end`,
    failedAt: sql`case when ${wasAuthError} then null else ${mailboxes.failedAt} end`,
    retryCount: sql`case when ${wasAuthError} then 0 else ${mailboxes.retryCount} end`,
    ...syncBlockAfterConnectionChange(
      opts.preserveOrganizerFolderBlock, reason, sql`coalesce(${mailboxes.syncBlockedSince}, ${at})`,
    ),
    ...(reason === "read_limited"
      ? { syncProgressAt: sql`case when ${mailboxes.lastSyncAt} is null then ${at} else ${mailboxes.syncProgressAt} end` }
      : {}),
    // `undefined` leaves the column alone; only an explicit `null` clears — `markMailboxFailed`'s
    // rule, so a caller cannot release a mailbox by omission.
    ...(opts.retryAfter !== undefined ? { retryAfter: opts.retryAfter } : {}),
  }).where(failureWriteWhere(mailboxId, opts)).returning({ id: mailboxes.id }));
}

/** Clear the observed block if it still applies. Reopening restores any saved filing restriction. */
export async function clearMailboxSyncBlock(
  db: WorkerDb, mailboxId: string, opts: { fence?: LeaderFence; reason: string },
): Promise<Pick<EnabledMailbox, "syncBlockedReason" | "syncBlockedSince"> | undefined> {
  let updated: Pick<EnabledMailbox, "syncBlockedReason" | "syncBlockedSince"> | undefined;
  await applyFenced(db, mailboxId, opts.fence, async (w) => {
    const rows = await w.update(mailboxes)
      .set(opts.reason === "account_closed" ? reopenedSyncBlockSet() : {
        syncBlockedReason: null, syncBlockedSince: null,
        organizerFolderBlockSince: opts.reason === "organizer_folders_unavailable" ? null : undefined,
      })
      .where(and(lifecycleWhere(mailboxId, opts.fence), eq(mailboxes.syncBlockedReason, opts.reason)))
      .returning({ id: mailboxes.id, syncBlockedReason: mailboxes.syncBlockedReason, syncBlockedSince: mailboxes.syncBlockedSince });
    [updated] = rows;
    return rows;
  });
  return updated;
}

/**
 * Spend the one-shot takeover authorization, and record that this mailbox is ours again. Called after
 * a gate returns `organize`. `takeover_authorized_at` authorizes ONE becoming, not a standing right:
 * leaving it set would mean a lapse-then-resubscribe months later silently seizes the mailbox back
 * from whatever a human deliberately moved it to — the seize-back §4 forbids. `disabled_reason` is
 * cleared with it, so a mailbox a user re-enabled after a stand-down does not carry the old reason
 * while it is being organized again. A no-op UPDATE every cycle would be a write per mailbox per
 * minute for nothing, so the caller only invokes this when there is something to clear.
 */
export async function clearOrganizerStandDown(
  db: WorkerDb, mailboxId: string,
  opts: { fence?: LeaderFence; now?: Date; asRead?: OneShotsAsRead } = {},
): Promise<boolean> {
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes)
    .set({
      // ── MAIL 0083: THIS IS THE PROMOTION ────────────────────────────────────────────────
      //
      // It used to clear two columns; it now performs the role flip that IS becoming the
      // organizer, and the four holder columns go with it. They must: a row that says
      // `organizer` while still naming who organizes it is a banner that contradicts itself, and
      // the banner reads the ROW rather than a live dial precisely so it can be read cheaply
      // everywhere.
      //
      // `disabledReason` is still cleared — for rows written before 0083, which carry one, and
      // for the mailbox a human re-enabled past an old stand-down. Nothing writes it any more.
      organizerRole: "organizer",
      organizedByKind: null,
      // Mail 0092 — this row names no holder now.
      organizedByInstallId: null,
      organizedByName: null,
      organizedSince: null,
      organizerState: null,
      // Mail 0089 — the fifth holder column goes with the other four; this row now names no
      // holder at all, and a stale capability set would answer a request-eligibility check about
      // an install that is no longer organizing this mailbox.
      organizedByCapabilities: null,
      disabledReason: null,
      // The authorization is spent by this one becoming. See the header — and only the one this
      // gate READ: a press that arrived while the gate ran authorises a becoming this promotion
      // is not, and spending it would make the next press pay for the last one.
      takeoverAuthorizedAt: spendOneShot(db, mailboxes.takeoverAuthorizedAt, opts.asRead?.takeoverAuthorizedAt),
      /* And the OTHER one-shot: a promotion must not inherit a stop somebody asked of the role
         this row used to hold — but it must not erase one asked DURING it either. Same rule as
         the demotion's, and literally the same function — see `markMailboxStoodDown`. */
      releaseRequestedAt: spendOneShot(db, mailboxes.releaseRequestedAt, opts.asRead?.releaseRequestedAt),
      // Mail 0088 — a mailbox organized here again is not a released one. NOT a one-shot ask: a
      // marker of the CURRENT state, which the flip in this statement makes untrue outright, so it
      // is cleared unconditionally. Left standing it would make the next claim-back report "you
      // stopped organizing this" about a mailbox this install is organizing.
      organizerReleasedAt: null,
      // Mail 0135 — the resume this promotion answers is spent with its stamp.
      organizerParkedAt: null,
      // Mail 0169 — a new tenure: no drain of it has finished yet.
      organizedThrough: null,
      // Mail 0169 — a promotion over a holder ends the held stretch the row recorded.
      heldElsewhereUntil: heldElsewhereUntilOnLeave(dialect(db as unknown as Tx)),
      // Mail 0088 — the second writer of the (role, state, holder) triple: another door reads
      // `elsewhere` off this stamp. AN EVENT IS A FLIP, NEVER A RE-RUN: a row already `organizer`
      // (a press standing past the promotion that spent an older one) keeps its instant, or a
      // dismissed notice comes back on the next cycle. The SET reads the row's PRE-update role.
      organizerEventAt: sql`case when ${mailboxes.organizerRole} = 'reader'
        then ${dialect(db as unknown as Tx).ts(opts.now ?? new Date())} else ${mailboxes.organizerEventAt} end`,
    })
    .where(lifecycleWhere(mailboxId, opts.fence))
    .returning({ id: mailboxes.id, accountId: mailboxes.accountId }),
  // ── AND THE CONSEQUENCE THE ROLE FLIP HAS FOR WORK ALREADY OWED ────────────────────────
  //
  // Becoming the organizer widens what every owed "apply to existing mail" walk may look at, and
  // those walks carry a resume point that predates this mailbox. See
  // {@link clearOwedRetroFences} for what a stale one costs. In the SAME transaction, because a
  // role flipped without it is precisely the state that loses mail, and it must not be reachable
  // by a crash between two statements.
  // And the arrangement's doorbell: the local rules are this mailbox's configuration now, so the
  // entity a reading surface holds for it must drain as a tombstone.
  async (w, landed) => {
    await clearOwedRetroFences(w, mailboxId);
    await ringMailboxProfile(w, landed, mailboxId);
  });
}

/**
 * RESUME A MAILBOX THE WALL RELEASED (mail 0135), once its account is open again: the `join` stamp
 * `parkedResumeWhere` admits, FENCED like every lifecycle write. It writes a request, never the role
 * — the gate decides, and a live foreign claim wins. `false` is a row that did not qualify (already
 * stamped, released by the person, no longer a reader) or a fenced-out write; the caller mirrors
 * the stamp into its roster row only on `true`.
 */
export async function resumeParkedMailbox(
  db: WorkerDb, mailboxId: string, opts: { fence?: LeaderFence; now?: Date } = {},
): Promise<boolean> {
  const now = opts.now ?? new Date();
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes)
    .set(parkedResumeSet(now))
    .where(and(lifecycleWhere(mailboxId, opts.fence), parkedResumeWhere()))
    .returning({ id: mailboxes.id }));
}

/**
 * THE PARK'S PUSH ROWS GO WITH ITS BLOCK (mail 0124, narrowed by 0135): an account's rows are
 * deleted only while every live mailbox of it says `account_closed`, read by the delete itself.
 * The reopening door clears that block before any tab can re-announce, so a subscription made
 * after the payment is never taken by a pass that decided on a refusal from before it.
 */
export async function deleteParkedPushRows(db: WorkerDb, accountIds: readonly string[]): Promise<number> {
  if (accountIds.length === 0) return 0;
  const gone = await db.delete(pushSubscriptions).where(and(
    inArray(pushSubscriptions.accountId, [...accountIds]),
    sql`not exists (select 1 from ${mailboxes} m where m.account_id = ${pushSubscriptions.accountId}
      and m.status <> 'disabled' and m.sync_blocked_reason is distinct from 'account_closed')`,
  )).returning({ id: pushSubscriptions.id });
  return gone.length;
}

/**
 * Refresh what a reader's last look saw — the four holder columns, from a `peekLease` read. A reader
 * stays on the roster and cycles, which is what makes these columns maintainable at all (see
 * `schema-mail.ts#organizerState`). One write per reader cycle, and only when something CHANGED: the
 * steady state of a reader whose organizer is quietly renewing is zero writes, like
 * `clearMailboxSyncBlock`'s. FENCED, like every write that describes this process's relationship to a
 * mailbox. It does NOT touch `organizerRole` — a peek is a look, never a decision, and the only two
 * writers of the role are the stand-down and the promotion above.
 */
export async function refreshOrganizerHolder(
  db: WorkerDb, mailboxId: string, by: StandDownHolder,
  opts: {
    fence?: LeaderFence; now?: Date; stateChanged?: boolean;
    /** The gap window this look writes: `open` found no live holder, `close` found one (mail 0151). */
    gap?: "open" | "close";
    /** Where an `open` starts ({@link gapOpenStart}); absent = today's `coalesce(gap_since, now())`. */
    opensAt?: SQL;
  } = {},
): Promise<boolean> {
  return applyFenced(db, mailboxId, opts.fence, (w) => w.update(mailboxes)
    .set({
      organizedByKind: by.kind ?? null,
      // Mail 0092 — refreshed on the SAME peek as the kind, because the two must never disagree
      // about one claim: a stale id beside a fresh kind is exactly the confusion this closes.
      organizedByInstallId: by.installId ?? null,
      organizedByName: organizerDisplayName(by.displayName ?? null),
      organizedSince: by.claimedAt ?? null,
      organizerState: by.state ?? null,
      // Mail 0089 — the fifth holder column, refreshed on the SAME per-cycle peek as the other
      // four. Not part of the `stateChanged` occupancy-flip test below: a capability set changing
      // while occupancy does not (a holder's build upgrading mid-tenure) is not the notice's
      // business, the same argument `organizedSince` shifting under a renewed tenure already makes.
      organizedByCapabilities: capabilitiesColumn(by.capabilities),
      /* Mail 0088: the third writer, and the only one that stamps conditionally. It stamps
       * `organizer_event_at` ONLY WHEN `organizer_state` FLIPS, and the narrowness is the point. This
       * runs once per reader cycle and writes whenever ANY of the four columns moved — including
       * `organized_since` shifting because the holder renewed under a new tenure, or a display name
       * changing — and those are not events in the sense the notice means: nothing about who organizes
       * the mailbox changed, and a person would be told the same thing every time a peer restarted.
       * `held` → `stopped` and `stopped` → `held` ARE events (and either direction to or from NULL,
       * a holder appearing or vanishing). The caller decides, because the caller holds the previous
       * value — this function takes no read of its own, or that would be a second round trip per cycle. */
      ...(opts.stateChanged ? { organizerEventAt: opts.now ?? new Date() } : {}),
      /* THE GAP THIS READER IS LOOKING AT NOW: `coalesce`, so the earliest instant nothing organized
         stands; a held look closes it with the offer made from it. */
      ...(opts.gap === "open" ? { gapSince: opts.opensAt ?? sql`coalesce(${mailboxes.gapSince}, now())` } : {}),
      ...(opts.gap === "close" ? { gapSince: null, gapLetters: null, gapPressedAt: null, gapStrangers: null } : {}),
      /* Mail 0169 — a look that finds no live holder ends a held stretch the row recorded: what this
         store took in by now was taken in while held, and the gap pass's clock allowance stops here. */
      ...(by.state === "held" ? {} : { heldElsewhereUntil: heldElsewhereUntilOnLeave(dialect(db as unknown as Tx)) }),
    })
    .where(lifecycleWhere(mailboxId, opts.fence))
    .returning({ id: mailboxes.id }));
}

/**
 * WHERE THIS ORGANIZER'S HAND-BACK SAYS THE GAP BEGAN, read from its row before the release clears it
 * ({@link travellingGapColumns}): the key its release flush leaves in the settings document. One
 * SELECT, no write; `null` when the row is gone.
 */
export async function readTravellingGapSince(
  db: WorkerDb, mailboxId: string, by: string,
): Promise<{ since: string; by: string; at: string } | null> {
  const cols = travellingGapColumns(dialect(db as unknown as Tx), { sibling: false });
  const [row] = await db.select({ since: cols.since, at: cols.at }).from(mailboxes).where(eq(mailboxes.id, mailboxId));
  return row === undefined ? null : gapKeyFrom(row, by);
}

/**
 * Record that these mailboxes completed a sync cycle. THE WRITER `last_sync_at` NEVER HAD. The column
 * was read in three places and written in none: `MailboxDTO.lastSyncAt` (the panel and Settings said
 * "not synced yet" forever, including for a demonstrably syncing mailbox), the admin console's "seconds
 * since last sync", and — the one that bites operations — `alerts.ts`'s sync-lag rule, which measures
 * `coalesce(last_sync_at, created_at)` against 15 minutes, so with the column permanently NULL every
 * healthy mailbox crosses the threshold 15 minutes after connecting and stays over it for life, firing
 * for everyone forever and being tuned out. This is `rt.lastSuccessAt` made durable. EVERY SUCCESSFUL
 * CYCLE, not every ingested message (a quiet mailbox is a success). ONE STATEMENT, batched across the rotation and best-effort; a single-id call inside the loop stamps a runtime's FIRST cycle eagerly.
 */
export async function stampMailboxSync(
  db: WorkerDb, mailboxIds: string[], now: Date,
): Promise<void> {
  if (mailboxIds.length === 0) return;
  checkBackgroundWrite("sync_stamp", await db.update(mailboxes).set({ lastSyncAt: now })
    .where(mailboxRowsInIdOrder(dialect(db), inArray(mailboxes.id, mailboxIds))), new Set(mailboxIds).size);
}

/** A removal during the visit is normal. Recheck only misses on the roster,
 * which can still see mailboxes hidden from a wrongly scoped writer. */
async function checkVisitStamp(
  roster: WorkerDb, operation: "sync_stamp" | "inbox_stamp", ids: string[], changed: { id: string }[],
): Promise<void> {
  const missing = new Set(ids);
  for (const row of changed) missing.delete(row.id);
  if (!missing.size) return;
  const live = await roster.select({ id: mailboxes.id }).from(mailboxes)
    .where(and(inArray(mailboxes.id, [...missing]), rosterEnabled, isNull(mailboxes.erasedAt)));
  checkBackgroundWrite(operation, changed, changed.length + live.length);
}

/**
 * {@link stampMailboxSync} at the DATABASE's own clock — `last_sync_at = now() - <elapsed>`. The
 * cycle's call sites use this rather than passing `new Date()`, because the pull affordance's honest
 * settle compares this column against `sync_requested_at` (stamped with SQL `now()`), and two columns
 * compared with each other must come off ONE clock — a worker-host `Date` put the worker's wall clock
 * into that comparison, where skew either settles a spinner before its scan or never settles it.
 * `backdateMs` makes the stamp claim the scan's START, never its finish: a stamp at COMPLETION claims
 * an instant later than the IMAP read it reports, so a pull landing in that gap is "settled" by a scan
 * that could not have seen its mail — so the caller passes how long ago its scan started and the write is `now() - elapsed`. The Date-taking form survives for callers that mean a SPECIFIC instant (alert tests).
 */
export async function stampMailboxSyncNow(
  db: WorkerDb, mailboxIds: string[], backdateMs = 0, roster: WorkerDb = db,
): Promise<void> {
  if (mailboxIds.length === 0) return;
  // Each account batch keeps the same row lock order as a Screener press.
  const changed = await db.update(mailboxes)
    .set({ lastSyncAt: scanStart(mailboxes.lastSyncAt, backdateMs) })
    .where(mailboxRowsInIdOrder(dialect(db), inArray(mailboxes.id, mailboxIds)))
    .returning({ id: mailboxes.id });
  await checkVisitStamp(roster, "sync_stamp", mailboxIds, changed);
}

/** A partial visit settles a pull but says nothing about flag reconciliation or filing lag. */
export async function stampInboxChecked(db: WorkerDb, mailboxId: string, backdateMs: number, roster: WorkerDb = db): Promise<void> {
  const changed = await db.update(mailboxes)
    .set({ inboxCheckedAt: scanStart(mailboxes.inboxCheckedAt, backdateMs) })
    .where(eq(mailboxes.id, mailboxId)).returning({ id: mailboxes.id });
  await checkVisitStamp(roster, "inbox_stamp", [mailboxId], changed);
}

function scanStart(column: typeof mailboxes.lastSyncAt | typeof mailboxes.inboxCheckedAt, backdateMs: number) {
  const behind = Math.max(0, Math.round(backdateMs));
  // GREATEST: this writer only ever RAISES the column. The pass-end batch backdates to the PASS's
  // start, and a woken visit inside that pass already stamped its own later visit-start instant, so an
  // unconditional write would overwrite the newer claim with the older, un-settling a pull the eager
  // stamp had just honestly settled. GREATEST ignores a NULL column, so a first stamp still lands. …AND
  // A FUTURE EXISTING VALUE IS REPLACED by this write's own candidate: a host-clock writer (an older
  // deployment, or the Date form) can plant a stamp in the DATABASE's future, and a bare GREATEST
  // would immortalize it; clamping to `now()` was still a lie (it claims a scan that COMPLETED this
  // instant), so the only truthful claim for a corrupted row is this write's own scan start. `behind`
  // is inlined via sql.raw, NOT bound — drizzle maps a bound parameter through PgTimestamp's
  // `.toISOString()` on a plain number — and is `Math.max(0, Math.round(...))`, a bare integer by construction.
  const candidate = sql`now() - interval '1 millisecond' * ${sql.raw(String(behind))}`;
  return sql`case
    when ${column} > now() then ${candidate}
    else greatest(${column}, ${candidate})
  end`;
}

/**
 * Stamp `initial_import_completed_at` the FIRST time this mailbox's import has genuinely drained (mail
 * 0038) — the per-mailbox floor the client reads as `IS NULL ⇒ still importing`. Not `stampMailboxSync`:
 * `last_sync_at` is stamped after every successful cycle whether or not a backlog remains and is
 * batched across the rotation, both wrong here — this must land ONLY once a cycle completed with
 * `hasBacklog === false`, and it is a property of ONE mailbox, so a single-id write. `IS NULL` is what
 * makes it once-per-mailbox: the first no-backlog cycle sets the column and every later one matches
 * zero rows, with no read-then-write so two concurrent cycles cannot both stamp. Clearing it back to
 * NULL makes the client speak "still importing" again. BEST-EFFORT, like `stampMailboxSync`: the mailbox is serving, and a failed bookkeeping write must not tear that down.
 */
export async function stampInitialImportComplete(
  db: WorkerDb, mailboxId: string, now: Date,
): Promise<void> {
  await db.update(mailboxes)
    .set({ initialImportCompletedAt: now })
    .where(and(eq(mailboxes.id, mailboxId), isNull(mailboxes.initialImportCompletedAt)));
}

/**
 * Durable work during the first import moves `sync_progress_at`, including on
 * the final batch before the completion stamp. Search uses it to report partial
 * coverage while cycles still owe mail. The sync-lag rule reads it while
 * `last_sync_at` is null.
 */
export async function stampImportProgress(
  db: WorkerDb, mailboxId: string, now: Date, fence?: LeaderFence,
): Promise<void> {
  await applyFenced(db, mailboxId, fence, (w) => w.update(mailboxes)
    .set({ syncProgressAt: now })
    .where(and(lifecycleWhere(mailboxId, fence), isNull(mailboxes.initialImportCompletedAt)))
    .returning({ id: mailboxes.id }));
}
