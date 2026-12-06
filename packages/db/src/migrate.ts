import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { readMigrationFiles, type MigrationConfig, type MigrationMeta } from "drizzle-orm/migrator";
import { onNotice } from "./notices.js";
import { pgTlsOptions } from "./pg-tls.js";
import postgres, { type Sql } from "postgres";
import { adoptBaseline, adoptReissuedOriginals, type JournalSpec } from "./baseline.js";
import { validateCalendarSessionScope } from "./calendar-session-scope.js";
import { assertNoActiveAddressDuplicates } from "./mailbox-dedup.js";
import { JOURNALS } from "./journal-specs.js";
import { OLD_HEADS, type ServerJournal } from "./journal-heads.js";
import {
  TransitionFailed, TransitionRefused, describeEvent, runTransition, transitionState,
  type SealedOpener, type TransitionInput, type TransitionLog,
} from "./transition/index.js";
import { sampleCloudSealed } from "./transition/sealed.js";
import { ensureConcurrentIndexes } from "./concurrent-index.js";
import { SEARCH_FOLDER_PREBUILD_SPECS } from "./search-setup.js";

/**
 * The journal SPECS — folders and pinned migrations tables — are pure data in `journal-specs.ts`,
 * a leaf with no server driver. Re-exported here so every host that runs a migration keeps a
 * single import, and so the desktop engine can reach the specs through `@trafficflow/db/journal`
 * WITHOUT this module — which pulls `postgres` and its dependency tree, none of which belongs in
 * a shipped engine that migrates via PGlite. Folders are composed with `node:path`, deliberately
 * NOT `new URL("../drizzle", import.meta.url)`: webpack treats that form as a static ASSET
 * reference and `next build` in `apps/api-vercel` failed with `Module not found`. `node:path` is
 * opaque to the bundler and identical at runtime.
 */
export {
  MAIL_MIGRATIONS_DIR, LEGACY_MIGRATIONS_DIR, CLOUD_MIGRATIONS_DIR,
  MAIL_JOURNAL, CLOUD_JOURNAL, JOURNALS,
} from "./journal-specs.js";

/**
 * The migration's advisory lock, in a leaf with no server driver: `concurrent-index.ts` takes the
 * same lock, and the desktop engine reaches it through `search-setup.ts` without this module.
 * Re-exported so every existing import keeps its path.
 */
export { MIGRATION_LOCK_KEY, MIGRATION_LOCK_TIMEOUT_MS } from "./migration-lock.js";
import { MIGRATION_LOCK_KEY, MIGRATION_LOCK_TIMEOUT_MS } from "./migration-lock.js";

/**
 * The session a setup took the migration lock on closed while the setup was still using it. A
 * session-level advisory lock dies with its backend, so nothing ran after the loss: re-run
 * `pnpm db:setup:prod`, every pass is idempotent.
 */
export class MigrationSessionLostError extends Error {
  constructor() {
    super(
      "the database session holding the migration lock was lost mid-setup, and the lock went " +
        "with it, so nothing further ran. Re-run 'pnpm db:setup:prod' — every pass is idempotent.",
    );
    this.name = "MigrationSessionLostError";
  }
}

/** A migration session: the guarded client, whether it was lost, and its own end. */
interface MigrationSession {
  readonly sql: Sql;
  lost(): MigrationSessionLostError | null;
  end(): Promise<void>;
  /**
   * Hear the text of every notice the session's one connection says, until the returned stop is
   * called: for a step that reads what a statement it sent says (the row lock's postcondition reads
   * the runtime roles' check's names this way). The process's notice sink still gets each notice's
   * severity and code alone; a listener that throws is ignored.
   */
  hear(listener: (message: string) => void): () => void;
}

/**
 * RESET BEFORE THE CLOSE. Every session opened here lifts these ceilings with a session-level SET
 * (runMigrations, setupProdDatabase's two provisioning sessions, the concurrent index builds). A
 * session pooler hands the backend to its next client with the session's settings intact, so a
 * closed session would leave a pooled backend with no statement, lock or idle ceiling at all. A
 * live session RESETs all three to the role defaults as the last thing before it ends, and every
 * caller ends it in a `finally`, so the success path and the throw path hand back the same clean
 * backend. A lost session has nothing to reset on; a RESET that fails is logged by its error class.
 */
const SESSION_CEILINGS = ["statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout"] as const;

/** The RESET before a close, shared with the operator CLIs that lift some of the same ceilings. */
export async function resetCeilings(
  raw: Pick<Sql, "unsafe">,
  log: ((msg: string) => void) | undefined,
  gucs: readonly string[] = SESSION_CEILINGS,
): Promise<void> {
  for (const guc of gucs) {
    try {
      await raw.unsafe(`reset ${guc}`);
    } catch (err) {
      const cls = (err as { code?: unknown }).code ?? (err instanceof Error ? err.name : typeof err);
      log?.(`could not reset ${guc} before closing a session (${String(cls)}): ` +
        "a pooled backend may keep it at 0");
    }
  }
}

/**
 * ONE CONNECTION FOR THE LOCK AND EVERYTHING DONE UNDER IT, NEVER REPLACED. postgres.js reopens
 * a closed connection on the next statement and recycles an idle one after 30-60 min on its own,
 * so a lost backend ran the rest of a setup without the lock and without this session's SETs.
 * Here a close after open marks the session lost and every later statement throws before it
 * reaches the driver. A transaction is BEGIN/COMMIT on this connection rather than postgres.js
 * `begin`, whose rollback after a lost backend writes to a closed socket and crashes the process.
 */
export async function openMigrationSession(
  url: string,
  opts: { log?: (msg: string) => void } = {},
): Promise<MigrationSession> {
  let open = false;
  let ending = false;
  let lost: MigrationSessionLostError | null = null;
  const listeners = new Set<(message: string) => void>();
  const heard = (n: postgres.Notice): void => {
    onNotice(n);
    for (const listener of listeners) {
      try { listener(String(n.message ?? "")); } catch { /* a listener never becomes a database error */ }
    }
  };
  const raw = postgres(url, {
    ...pgTlsOptions(url), max: 1, onnotice: heard, max_lifetime: null,
    onclose: () => { if (open && !ending && lost === null) lost = new MigrationSessionLostError(); },
  });
  const refuse = (): void => { if (lost !== null) throw lost; };
  let guarded: Sql | undefined;
  const begin = async (...args: unknown[]): Promise<unknown> => {
    const fn = args[0];
    if (args.length !== 1 || typeof fn !== "function") {
      throw new Error("the migration session's begin takes one callback and no options");
    }
    refuse();
    await raw.unsafe("begin");
    try {
      const out: unknown = await (fn as (tx: Sql) => unknown)(guarded!);
      refuse();
      await raw.unsafe("commit");
      return out;
    } catch (err) {
      if (lost === null) await raw.unsafe("rollback").catch(() => undefined);
      throw lost ?? err;
    }
  };
  const unsupported = (name: string) => (): never => {
    throw new Error(`the migration session has no ${name}: everything runs on its one connection`);
  };
  guarded = new Proxy(raw, {
    apply: (target, self, args) => { refuse(); return Reflect.apply(target, self, args) as unknown; },
    get: (target, prop, receiver) => {
      if (prop === "unsafe") {
        return (...a: Parameters<Sql["unsafe"]>) => { refuse(); return target.unsafe(...a); };
      }
      if (prop === "begin") return begin;
      if (prop === "reserve" || prop === "savepoint" || prop === "listen" || prop === "end") {
        return unsupported(String(prop));
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
  try {
    await raw`select 1`;
  } catch (err) {
    await raw.end({ timeout: 0 });
    throw err;
  }
  open = true;
  return {
    sql: guarded,
    lost: () => lost,
    hear: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // A lost connection keeps its dead statement referenced, and a graceful end would wait out
    // the whole timeout for it; there is nothing left to flush, so it is destroyed at once.
    end: async () => {
      if (lost === null) await resetCeilings(raw, opts.log);
      ending = true;
      await raw.end({ timeout: lost === null ? 5 : 0 });
    },
  };
}

/**
 * The mail pass committed and the cloud pass did not — reachable, and named here rather than
 * discovered in an incident. Two journals are two transactions, so a cloud failure leaves the
 * whole mail schema and a partial Cloud one. Shared-first makes that the RECOVERABLE direction:
 * re-running `runMigrations` is idempotent (the mail pass applies nothing, the cloud pass
 * resumes); `GET /health` answers 503 `schema_incomplete` while it lasts, because the cloud
 * SCHEMA_MARKERS are missing — the deployment reports the truth instead of serving requests that
 * would 500; and nothing in the mail half depends on the cloud half, so the reverse order would
 * have left an unusable database.
 */
export class PartialMigrationError extends Error {
  constructor(
    readonly journal: string,
    readonly applied: readonly string[],
    cause: unknown,
  ) {
    super(
      `the ${journal} migration pass FAILED after ${applied.join(" then ")} committed. The ` +
        `database is in a known, recoverable state: re-run 'pnpm db:setup:prod' — every pass is ` +
        `idempotent and the completed ones will apply nothing` +
        `${applied[0] === "transition" ? " (the 2.0 transition too: the head is no longer 1.0.11's)" : ""}. Until the ${journal} pass ` +
        `completes, GET /health answers 503 schema_incomplete for this deployment, which is ` +
        `correct. Cause: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "PartialMigrationError";
    this.cause = cause;
  }
}

/** The handle a pass runs on: the guarded session's drizzle. */
type MigrationDb = ReturnType<typeof drizzle>;

/** Bound metadata DDL independently of waiting for another migration to finish. */
export const MIGRATION_DDL_LOCK_TIMEOUT_MS = 2_000;

export async function setMigrationDdlLockTimeout(
  sql: Pick<Sql, "unsafe">, timeoutMs = MIGRATION_DDL_LOCK_TIMEOUT_MS,
): Promise<void> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("migration DDL lock timeout must be a positive integer in milliseconds");
  }
  await sql.unsafe(`set lock_timeout = ${timeoutMs}`);
}

/**
 * Take the migration's advisory lock on one {@link openMigrationSession}, run `body` under it,
 * release, end the session. Every road into a journal goes through here, so none of them can run
 * beside another or outlive its lock.
 */
async function underMigrationLock(
  url: string,
  log: (msg: string) => void,
  body: (db: MigrationDb, session: MigrationSession) => Promise<void>,
  ddlLockTimeoutMs?: number,
): Promise<void> {
  const session = await openMigrationSession(url, { log });
  const sql = session.sql;
  // postgres.js takes bigint params at runtime; its published types omit bigint, so the cast
  // keeps the 64-bit advisory-lock key EXACT while satisfying the compiler. Same treatment as
  // `apps/worker/src/leader-lock.ts`, for the same reason.
  const key = MIGRATION_LOCK_KEY as unknown as number;
  try {
    // `SET` is a utility statement and takes no bind parameters: postgres-js turns every template
    // `${}` into a placeholder, so the obvious tagged-template form emits `set lock_timeout = $1`
    // and the server answers `syntax error at or near "$1"`. Every migration then throws, and the
    // failure surfaces downstream as `relation "messages" does not exist` — pointing at the
    // schema rather than the one broken line. Third interpolation bite in this project
    // (Date-as-TEXT and an escaping aborted transaction were the others), all invisible to
    // PGlite. `unsafe` is correct here rather than a smell: the value is this module's own
    // constant, asserted a non-negative integer immediately before interpolation.
    if (!Number.isInteger(MIGRATION_LOCK_TIMEOUT_MS) || MIGRATION_LOCK_TIMEOUT_MS < 0) {
      throw new Error(`MIGRATION_LOCK_TIMEOUT_MS must be a non-negative integer`);
    }
    // Neutralize the role's server-side defaults before anything else on this session.
    // `setupProdDatabase` applies `ROLE_DEFAULT_TIMEOUTS` as `ALTER ROLE … SET`, which reaches
    // THIS connection too, before the advisory-lock call. Two live-tested consequences:
    // `statement_timeout` (55 s) would cut the `pg_advisory_lock` wait short of the 120 s
    // `MIGRATION_LOCK_TIMEOUT_MS` — a lock wait is one long statement to the server; and
    // `idle_in_transaction_session_timeout` (60 s) would end a long journal pass the moment a
    // statement left the connection briefly idle between drizzle calls, which the two-pass
    // migrator does routinely. Reset to 0 HERE, before the lock dance, so every later line keeps
    // meaning what its comments say regardless of the role default it runs against.
    await sql`set statement_timeout = 0`;
    await sql`set idle_in_transaction_session_timeout = 0`;
    await sql.unsafe(`set lock_timeout = ${MIGRATION_LOCK_TIMEOUT_MS}`);
    try {
      await sql`select pg_advisory_lock(${key})`;
    } catch (err) {
      if (session.lost() !== null) throw session.lost()!;
      throw new Error(
        `could not take the migration advisory lock (${MIGRATION_LOCK_KEY}) within ` +
          `${MIGRATION_LOCK_TIMEOUT_MS}ms — another migration is running against this database. ` +
          `Wait for it and re-run; both passes are idempotent. Cause: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      await setMigrationDdlLockTimeout(sql, ddlLockTimeoutMs);
      await body(drizzle(sql), session);
    } finally {
      // A lost session has no lock to release, and asking would throw over the error on its way up.
      if (session.lost() === null) {
        await sql`select pg_advisory_unlock(${key})`.catch(() => {
          /* the lock dies with the session two lines below; a failed unlock must not mask a
           * migration error that is on its way up the stack. */
        });
      }
    }
  } catch (err) {
    // A partial pass already names the loss as its cause and keeps what committed before it.
    throw err instanceof PartialMigrationError ? err : session.lost() ?? err;
  } finally {
    await session.end();
  }
}

/**
 * drizzle's migrator, reachable with a list of entries of our choosing: `migrate` is
 * `dialect.migrate(readMigrationFiles(config), session, config)`, and the pair it reads off the
 * handle is marked `@internal` in the published types rather than absent.
 */
interface EntrywiseMigrator {
  dialect?: { migrate?: (migrations: MigrationMeta[], session: unknown, config: MigrationConfig) => Promise<void> };
  session?: unknown;
}

/**
 * `spec`'s journal up to 1.0.11's head and no further, by drizzle's own migrator over the journal's
 * own files: the entries stamped at or below the head, with their real hashes, in one transaction
 * as a 1.0 release applies them. The 2.0 window is not this pass's to run. Without the pair there
 * is no way to stop at the head, and the whole-journal call would run the window too: refused.
 */
async function migrateToOldHead(db: MigrationDb, spec: JournalSpec): Promise<void> {
  const head = OLD_HEADS[spec.name as ServerJournal].when;
  const config: MigrationConfig = { migrationsFolder: spec.dir, migrationsSchema: spec.migrationsSchema };
  const entrywise = db as unknown as EntrywiseMigrator;
  if (typeof entrywise.dialect?.migrate !== "function") {
    throw new TransitionRefused([{ what: `the ${spec.name} journal cannot be walked to 1.0.11's head and no further by this migrator`, n: 1 }]);
  }
  const old = readMigrationFiles(config).filter((m) => m.folderMillis <= head);
  await entrywise.dialect.migrate.call(entrywise.dialect, old, entrywise.session, config);
}

/**
 * One pass per journal of `specs`, in order: adopt, migrate, the reissue's bookkeeping. `done`
 * collects what committed, so a failure after the first pass is a {@link PartialMigrationError}.
 */
async function passOver(
  db: MigrationDb,
  session: MigrationSession,
  specs: readonly JournalSpec[],
  done: string[],
  log: (msg: string) => void,
  road: "the whole journal" | "the 1.0 road" = "the whole journal",
  ddlLockTimeoutMs?: number,
): Promise<void> {
  for (const spec of specs) {
    try {
      await adoptBaseline(db, spec, log);
      if (road === "the 1.0 road") await migrateToOldHead(db, spec);
      else {
        if (spec.name === "mail") {
          await ensureConcurrentIndexes(db, SEARCH_FOLDER_PREBUILD_SPECS, {
            label: "the folder search index prebuild",
            log,
          });
          await setMigrationDdlLockTimeout(session.sql, ddlLockTimeoutMs);
        }
        await migrate(db, { migrationsFolder: spec.dir, migrationsSchema: spec.migrationsSchema });
        if (spec.name === "mail") await validateCalendarSessionScope(db);
      }
      // AFTER the pass: a journal entry that exists twice (an original plus its reissue)
      // owes the original's bookkeeping row wherever only the reissue could run — the
      // skipped-window population, whose watermark had already passed the original. See
      // `REISSUED_ORIGINALS` in baseline.ts for the one case and the whole argument.
      await adoptReissuedOriginals(db, spec, log);
    } catch (err) {
      let cause = session.lost() ?? err;
      if ((cause as { code?: unknown } | null)?.code === "55P03"
        || (cause as { cause?: { code?: unknown } } | null)?.cause?.code === "55P03") {
        cause = new Error(`the ${spec.name} journal is still pending after a table lock timed out; retry after the table is available`, { cause });
      }
      if (done.length > 0) throw new PartialMigrationError(spec.name, done, cause);
      throw cause;
    }
    done.push(spec.name);
  }
}

const SEALED_PROOF_REFUSAL = "the configured ring could not open the store's sealed values";

async function verifyCloudRing(db: MigrationDb, opener: SealedOpener, log: (msg: string) => void): Promise<void> {
  const samples = await db.transaction(
    (tx) => sampleCloudSealed(tx, opener),
    { accessMode: "read only", isolationLevel: "repeatable read" },
  ).catch(() => { throw new Error(SEALED_PROOF_REFUSAL); });
  for (const s of samples) log(`sealed values of ${s.site}: ${s.rows} sampled, ${s.opened} opened, ${s.failed} failed`);
  if (samples.some((s) => s.failed > 0)) throw new Error(SEALED_PROOF_REFUSAL);
}


/**
 * Replay BOTH journals against `url`: adopt → mail → cloud, under one session advisory lock, on
 * one {@link openMigrationSession}. A LIBRARY function — production reaches it only through
 * `setupProdDatabase`; no caller can run half of it. `adopt` runs before each pass — without it
 * the mail pass would REPLAY 21 migrations over a database built by the single journal.
 * Deliberately NO CLI here: the old one accepted a POOLER URL, skipped `ensureSearchExtensions`
 * and verified nothing. The one entry point, `pnpm db:setup:prod`, pins the endpoint, migrates,
 * installs extensions and PROVES the properties. An unsafe shortcut beside the safe path will be
 * taken eventually; the fix is to not ship it.
 */
export async function runMigrations(
  url: string,
  opts: MigrateOptions = {},
): Promise<void> {
  const log = opts.log ?? (() => {});
  await underMigrationLock(url, log, async (db, session) => {
    // Before any journal statement: refuse a database whose data 0021 would destroy. Mail 0021
    // opens with a dedup prelude that keeps the OLDEST duplicate and deletes the others'
    // credentials — "oldest" is not evidence of health, and the failure is silent. This is the
    // only place the rule can be corrected: 0021 is applied and unmodifiable, and an appended
    // entry runs AFTER it on the one population that matters, so only something before the
    // migrator can stop the deletion — the check REFUSES rather than repairs
    // (`mailbox-dedup.ts` carries the full argument and the operator's tool). The cost where it
    // does not apply: one catalog query on an indexed database, two on a virgin one — read from
    // the CATALOG, not `__drizzle_migrations`, so a database whose index was dropped by hand is
    // still checked.
    await assertNoActiveAddressDuplicates(db);

    // WHERE THE STORE STANDS decides the road, before any journal statement. A new store walks
    // both journals whole, as it always did, and a store past the 2.0 window carries on. A store
    // on the 1.0 road walks to 1.0.11's heads first, as two passes, exactly as 1.0 migrates; at
    // those heads the 2.0 window is not the ordinary migrator's to apply (it would commit the mail
    // journal's entries and then the Cloud's, and a failure between leaves a store neither
    // release starts on): the transition applies it, in one transaction, or nothing.
    let state = await transitionState(db, { cloud: true });
    if (typeof state === "object") throw new TransitionRefused([{ what: state.refused, n: 1 }]);
    const sealedProof = opts.transition?.kind === "cloud" && opts.transition.verifyExistingSealed
      ? opts.transition.openSealed : undefined;
    if (state === "moved" && sealedProof) await verifyCloudRing(db, sealedProof, log);
    if (opts.beforeJournals) {
      await opts.beforeJournals(db, session.sql);
      await setMigrationDdlLockTimeout(session.sql, opts.ddlLockTimeoutMs);
    }
    if (state === "below-old-head") {
      await passOver(db, session, JOURNALS, [], log, "the 1.0 road");
      state = await transitionState(db, { cloud: true });
      if (state === "below-old-head") state = { refused: "the store is still below 1.0.11's heads after walking the 1.0 road" };
    }
    if (typeof state === "object") throw new TransitionRefused([{ what: state.refused, n: 1 }]);
    const done: string[] = [];
    if (state === "at-old-head") {
      // No kind, no run: which store this is is its runner's word, never read off the store.
      if (!opts.transition) throw new TransitionNeedsRunner();
      const said: TransitionLog = opts.transition.log ?? ((e) => log(describeEvent(e)));
      try {
        await runTransition({
          kind: opts.transition.kind, db, openSealed: opts.transition.openSealed, log: said,
          ...(opts.transition.afterEntries ? { afterEntries: opts.transition.afterEntries } : {}),
        });
      } catch (err) {
        // Nothing of it committed, so this is never a partial migration; a lost session says so itself.
        if (sealedProof && err instanceof TransitionFailed && err.at.stage === "sealed") {
          log(err.message);
          throw new Error(SEALED_PROOF_REFUSAL);
        }
        throw session.lost() ?? err;
      }
      done.push("transition");
    }
    await passOver(db, session, JOURNALS, done, log, "the whole journal", opts.ddlLockTimeoutMs);
    if (sealedProof) {
      if (state === "fresh") await verifyCloudRing(db, sealedProof, log);
      log("SEALED_VALUES_OK");
    }
  }, opts.ddlLockTimeoutMs);
}

/** What {@link runMigrations} takes. */
export interface MigrateOptions {
  log?: (msg: string) => void;
  ddlLockTimeoutMs?: number;
  /** Setup's pre-migration provisioning on the locked session after any existing ring is verified. */
  beforeJournals?: (db: MigrationDb, sql: Sql) => Promise<void>;
  /**
   * What a store at 1.0.11's heads needs to become a 2.0 store: which kind of store it is, and an
   * opener for its sealed values. A managed command can also require proof on a later invocation.
   */
  transition?: {
    readonly kind: "cloud" | "server";
    readonly openSealed: SealedOpener;
    /** Certify the Cloud ring on every run, sampling the store if the transition already ran. */
    readonly verifyExistingSealed?: boolean;
    /** Each event of the transition; by default its line goes to `log`. */
    readonly log?: TransitionLog;
    /** A rehearsal's own step inside the transaction, after the entries and before the checks. */
    readonly afterEntries?: TransitionInput["afterEntries"];
  };
}

/**
 * The store stands at 1.0.11's heads and nobody said what it is. The 2.0 transition treats a
 * self-hosted server and the Cloud differently (a table that is not the product's is its owner's
 * on one and a fault on the other) and opens every sealed value, so it takes both from its runner
 * and guesses neither. Nothing was changed.
 */
export class TransitionNeedsRunner extends Error {
  readonly code = "transition_needs_runner";
  constructor() {
    super(
      "this database is at 1.0.11's schema and the move to 2.0 was not told what kind of store " +
        "it is. Nothing was changed. A self-hosted server names itself at start; the setup " +
        "command takes '--store cloud' or '--store server' and needs the key ring to open the " +
        "store's sealed values.",
    );
    this.name = "TransitionNeedsRunner";
  }
}

/**
 * THE 1.0 ROAD AND NOTHING AFTER IT: both journals as they stood at `OLD_HEADS`, on a store that
 * is empty or somewhere on that road. It is how a store in 1.0.11's shape is made (the
 * transition's tests, the nightly rehearsal) and never how a deployment is migrated: it leaves
 * the store where 2.0 has not begun.
 */
export async function migrateToOldHeads(
  url: string,
  opts: { log?: (msg: string) => void } = {},
): Promise<void> {
  const log = opts.log ?? (() => {});
  await underMigrationLock(url, log, async (db, session) => {
    await assertNoActiveAddressDuplicates(db);
    await passOver(db, session, JOURNALS, [], log, "the 1.0 road");
  });
}
