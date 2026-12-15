import fs, { closeSync, constants as fsConstants, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { uptime as osUptime } from "node:os";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PGlite, type Transaction as PgliteTransaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { btree_gin } from "@electric-sql/pglite/contrib/btree_gin";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { readMigrationFiles, type MigrationConfig, type MigrationMeta } from "drizzle-orm/migrator";
import { mailSchema } from "@trafficflow/db/mail";
import {
  MAIL_JOURNAL, NOTHING_OPENS, OLD_HEADS, TransitionFailed, TransitionRefused, adoptBaseline, adoptReissuedOriginals,
  ensureSearchExtensions, readJournalOf, runTransition, sealedOpener, transitionState,
  validateCalendarSessionScope, type Decrypts,
} from "@trafficflow/db/journal";
import {
  INGEST_FOLD_WAL_BYTES, brandDialect, dialect,
  type LogBounds, type LogMark,
} from "@trafficflow/db/dialect";
import {
  SCHEDULED_STORE_METHODS, STORE_FLUSH, UPKEEP_DEFER_MAX_MS, WINDOW_QUIET_MS, createStoreScheduler,
  currentStoreLane, inStoreLane, outsideStoreLanes, scheduleStoreLanes, untilWindowQuiet, windowIsQuiet,
  type StoreLaneCensus,
} from "./store-lanes.js";
import { LocalStoreFs, StoreFsyncMissingError, type StoreSyncCount } from "./pglite-transport.js";
import { writeAtomicFileSynced } from "./fs-atomic.js";
import { afterFirstPage } from "./first-page-gate.js";
import { makeStoreInMemory, syncStoreTree } from "./fresh-store.js";
import { keepIngestPlans } from "./pglite-plans.js";
import { startStoreThread, type StoreBackend, type StoreClient } from "./store-thread.js";
import { mailboxCredentialSiteAssociatedData, markStoreStatement } from "@trafficflow/core/mail";
import { anyWrite, statementKind, storeWriteGauge } from "./store-writes.js";
import {
  PARTIAL_SUFFIX, REFILL_SET_ASIDE_PREFIX, SET_ASIDE_PREFIX as COPIES_SET_ASIDE_PREFIX, STORE_COPY_DIR, finishOwedRemoval,
  markProven, removeCopyLeftovers, removeProvenCopies, removeStoreCopy, storeCopyStands,
} from "./store-copies.js";
import type { Diagnostic } from "./log.js";

/**
 * The local mirror: PGlite on disk, migrated by the SAME sequence production runs — over the MAIL
 * half, and only the mail half. PGlite is the store because it takes the same Drizzle journal, so
 * the "one pipeline" argument holds, narrowed to the half a mailbox is made of. The Cloud pass was
 * removed because it minted the Cloud schema locally (a credential store, billing ledger and staff
 * directory in a database belonging to somebody with no account) AND put the Cloud journal's `.sql`
 * inside the shipped app. A bundler cannot see either — both journals are read through `node:path` —
 * so this is stated in the loop, not trusted to a census. The mail journal is closed under itself (a
 * test asserts no mail statement names a Cloud object); re-running applies only what is missing.
 */

export type LocalDb = PgliteDatabase<typeof mailSchema>;

/**
 * THE SERVER'S SEARCH EXTENSIONS, LOADED INTO EVERY LOCAL STORE. PGlite ships both as contrib
 * modules; loaded, `hasTrgm` probes true and the substring and typo arms read the same trigram
 * indexes the server reads. ONE list: the opener and the test template's key read it. A store
 * whose indexes use an operator class from these must be opened with them from then on.
 */
export const LOCAL_STORE_EXTENSIONS = { pg_trgm, btree_gin } as const;

/**
 * THE INGEST'S OWN TRANSACTION DOES NOT WAIT FOR THE FLUSH — that transaction, and nothing else on
 * this database or any other (`local-store-durability.test.ts` says so, from both sides).
 *
 * It does NOT make the write asynchronous: the log's pages reach the page cache as written, so a
 * kill takes what is in `wal_buffers`, not everything since the last checkpoint. It stops a commit
 * FORCING the partial page out and its sync ({@link WAL_SYNC_METHOD}); those forced writes are what
 * bound an import. The scope is the TRANSACTION: gone session-wide, a statement dirtying hundreds
 * of buffers pays the flush at every eviction instead, 2 474 ms against 77 ms.
 */
const INGEST_SYNCHRONOUS_COMMIT = "off";

/**
 * …AND THE STORE WRITES THE LOG OUT ITSELF, ON A CLOCK — the walwriter PGlite does not have.
 *
 * This long after a relaxed commit, one durable commit of the store's own ({@link createLogFlush})
 * flushes every record before it. So a kill loses at most this much of the ingest's work, and the
 * log is written in bulk rather than a page per eviction, whatever the writer's transactions look
 * like. It replaced a count of the ingest's own transactions, which lost its bound the moment a
 * writer stopped opening them.
 */
export const INGEST_LOG_FLUSH_MS = 1_000;

/** A checkpoint at least this slow is logged whatever it reclaimed: a reader waited that long. */
export const CHECKPOINT_SLOW_MS = 250;

/**
 * THE GIN PENDING LIST, BOUNDED — in kB, the one session this store has. New index entries of the
 * search's GIN indexes wait in a pending list, and the insert that overflows it merges the list
 * inside its own transaction. At Postgres' 4 MB that was one message's commit holding the store for
 * seconds (a 74k import: 9.2 s, and a list read beside it 893 ms); single-row updates on that store
 * paid at most 3 211 ms at 4 MB and 42 ms at 256 kB, in 8 % less total time.
 */
export const GIN_PENDING_LIST_KB = 256;

/** One row, written durably by {@link createLogFlush}. Store-local: no journal names it. */
const LOG_FLUSH_TABLE = "local_store_flush";

/**
 * The store's own flush transaction, marked so {@link relaxIngestCommits} commits it `on` and counts
 * nothing. A mark on the callback, not an async context: every AsyncLocalStorage in use is paid for
 * on every promise the process makes, and this one would be read once a second.
 */
const flushTransaction = Object.assign(
  (tx: PgliteTransaction): Promise<unknown> => tx.query(
    `INSERT INTO ${LOG_FLUSH_TABLE} (id, flushed_at) VALUES (1, now()) `
    + "ON CONFLICT (id) DO UPDATE SET flushed_at = excluded.flushed_at"),
  { [STORE_FLUSH]: true as const },
);

/**
 * HOW THE LOG REACHES THE DISK: `fsync`. Postgres writes the log plainly and syncs it at each commit
 * through `LocalStoreFs`'s fsync (`pglite-transport.ts`), the route every other durable write takes.
 * `open_datasync` leaned on the descriptor instead, and PGlite maps that flag to Node's `O_SYNC`,
 * which Node on Windows does not have: there the log stayed in the cache. On Linux a commit measured
 * the same either way and a bulk transaction a fifth. `fdatasync` would sync nothing (PGlite's
 * Emscripten answers it without a call). Set by {@link configureStoreLog}, read back at every open,
 * and proved by one commit ({@link assertCommitSynced}): a process kill keeps the page cache, so
 * no other test would see it go.
 */
const WAL_SYNC_METHOD = "fsync";

/** Thrown when the store would open with a log this build cannot vouch for. See {@link WAL_SYNC_METHOD}. */
export class ForeignWalSyncMethodError extends Error {
  constructor(readonly found: string) {
    super(
      `the local store would open with wal_sync_method = ${found}, not ${WAL_SYNC_METHOD}: a `
      + "commit's log record would not be synced to the disk, and a rule, a draft or a send-lock "
      + "claim would stop surviving a power loss",
    );
    this.name = "ForeignWalSyncMethodError";
  }
}

/** What the server says the log's method is: the setting in force, never the file's. */
async function walSyncMethodOf(client: StoreClient): Promise<string> {
  const rows = await client.query<Record<string, string>>("show wal_sync_method");
  return String(Object.values(rows.rows[0] ?? {})[0]);
}

/** Read it back from the server and refuse anything else — never from a config file. */
async function assertWalSyncMethod(client: StoreClient): Promise<void> {
  const found = await walSyncMethodOf(client);
  if (found !== WAL_SYNC_METHOD) throw new ForeignWalSyncMethodError(found);
}

/**
 * THE STORE'S LOG SETTINGS, written to its `postgresql.auto.conf`. Beside the method, one that
 * changes no durability: PGlite's log segments are 1 MB, so with Postgres' default a first import's
 * flush zero-filled and synced each new segment on the engine's thread. Recycling stays on: a
 * segment a checkpoint freed is reused, so a later import's flush creates none.
 */
const STORE_LOG_SETTINGS: Readonly<Record<string, string>> = {
  wal_sync_method: WAL_SYNC_METHOD,
  wal_init_zero: "off",
};

/** A line an earlier build wrote (`wal_recycle = 'off'`), dropped so the default holds again. */
const RETIRED_LOG_LINE = /^\s*wal_recycle\s*=\s*'?off'?\s*$/;

/** The data directory's own settings file, which Postgres reads at a start and ALTER SYSTEM writes. */
const STORE_AUTO_CONF = "postgresql.auto.conf";
const AUTO_CONF_HEAD = ["# Do not edit this file manually!", "# It will be overwritten by the ALTER SYSTEM command."];

/**
 * Put {@link STORE_LOG_SETTINGS} in the store's `postgresql.auto.conf` before Postgres reads it:
 * the method is read at a start and cannot be SET in a session. Every other line is kept, the file
 * is written only when it says something else, and it is synced and renamed into place, so a cut
 * leaves the old file or the new one. `true` when it wrote.
 */
async function configureStoreLog(pgDataDir: string): Promise<boolean> {
  const path = join(pgDataDir, STORE_AUTO_CONF);
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  const ours = (line: string): boolean => Object.keys(STORE_LOG_SETTINGS).some((k) => new RegExp(`^\\s*${k}\\s*=`).test(line));
  const kept = current.split("\n").filter((line) => line.trim() !== "" && !ours(line) && !RETIRED_LOG_LINE.test(line));
  const set = Object.entries(STORE_LOG_SETTINGS).map(([k, v]) => `${k} = '${v}'`);
  const next = `${[...(kept.length > 0 ? kept : AUTO_CONF_HEAD), ...set].join("\n")}\n`;
  if (next === current) return false;
  await writeAtomicFileSynced(path, next, 0o600);
  return true;
}

/**
 * Read the performance settings back (the method has its own refusal): one that differs is said
 * once and the store serves, since none of them is a durability claim. Returns how many differ.
 */
export async function noteLogSettings(client: Pick<PGlite, "query">, log: Diagnostic | undefined): Promise<number> {
  let differ = 0;
  for (const [name, want] of Object.entries(STORE_LOG_SETTINGS)) {
    if (name === "wal_sync_method") continue;
    const rows = await client.query<Record<string, string>>(`show ${name}`);
    if (String(Object.values(rows.rows[0] ?? {})[0]) !== want) differ += 1;
  }
  if (differ > 0) {
    log?.("local_db_log_settings_differ", {
      count: differ,
      reason: "the store's log settings read back otherwise, so its flushes sync more files than "
        + "they need to; the store serves as before",
    });
  }
  return differ;
}

/**
 * THE LOG'S ROUTE, PROVED AT THE OPEN: one commit, and its record must reach the disk through the
 * store's fsync. The setting read back says what Postgres will do; this says it does, on this
 * platform with this PGlite — a method that syncs nothing, or a route that bypasses the fsync,
 * refuses here by name. The commit writes one transactional log message and touches no table; a
 * commit that wrote no log record of its own (`txid_current()`) is flushed lazily and proves nothing.
 */
export async function assertCommitSynced(
  client: Pick<PGlite, "query">, synced: { readonly files: number },
): Promise<void> {
  const before = synced.files;
  await client.query("SELECT pg_logical_emit_message(true, 'ohmail', 'commit synced')");
  if (synced.files <= before) throw new StoreFsyncMissingError("a commit's log record did not go through it");
}

/**
 * Put {@link INGEST_SYNCHRONOUS_COMMIT} inside the ingest's transactions, in place on the client
 * this module constructed, and tell `noteRelaxed` each time — the log flush arms on it. The store's
 * own flush runs in the same lane and commits `on`. `SET LOCAL` reverts at the commit, and the lane
 * is read INSIDE the transaction because that is where the drain's async context is live
 * (`store-lanes.ts`). Unnamed work is interactive and keeps Postgres' default. Returns the client
 * it patched, for {@link assertOneStoreClient}.
 */
function relaxIngestCommits(client: StoreClient, noteRelaxed: () => void): StoreClient {
  const inner = client.transaction.bind(client);
  Object.defineProperty(client, "transaction", {
    configurable: true,
    writable: true,
    value: function relaxed<T>(cb: (tx: PgliteTransaction) => Promise<T>): Promise<T | undefined> {
      return inner(async (tx) => {
        if (currentStoreLane() === "ingest") {
          const setting = STORE_FLUSH in cb ? "on" : INGEST_SYNCHRONOUS_COMMIT;
          await tx.exec(`set local synchronous_commit = ${setting}`);
          if (setting === INGEST_SYNCHRONOUS_COMMIT) noteRelaxed();
        }
        return cb(tx);
      });
    },
  });
  return client;
}

/** What {@link createLogFlush} installed, and on which client. */
interface LogFlush {
  client: StoreClient;
  noteRelaxed(): void;
  stop(): void;
}

/**
 * THE TIMED FLUSH. The first relaxed commit after a flush arms ONE deadline `everyMs` out, never
 * re-armed by later commits; at it, one row is written durably in the ingest's lane, whose commit
 * flushes every record before it. Nothing relaxed, nothing armed: an idle store writes nothing.
 * The timer is armed outside every lane, so it can never inherit an admission it fires inside.
 */
function createLogFlush(
  client: StoreClient, everyMs: number, log: Diagnostic | undefined, stillOpen: () => boolean,
): LogFlush {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let owed = false;
  let stopped = false;
  const arm = (): void => {
    if (stopped || timer !== null) return;
    timer = outsideStoreLanes(() => setTimeout(fire, everyMs));
    timer.unref?.();
  };
  const write = (): Promise<unknown> => inStoreLane("ingest", () => client.transaction(flushTransaction));
  const fire = (): void => {
    timer = null;
    if (stopped) return;
    owed = false;
    void write().catch((err: unknown) => {
      // Not tried again on a database that ended: it was said once, and nothing more is written.
      if (!stillOpen() || isStoreAbort(err)) return;
      owed = true;
      log?.("local_db_flush_failed", {
        err,
        reason: "the store's timed log flush failed; it is tried again at the next deadline",
      });
    }).finally(() => { if (owed) arm(); });
  };
  return {
    client,
    noteRelaxed: () => { owed = true; arm(); },
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * How long a close waits for the calls it admitted, under the shell's five-second grace
 * (`apps/desktop/src-tauri/src/engine.rs`'s `STOP_GRACE`) with room for the mirror's last page.
 */
export const STORE_CLOSE_WAIT_MS = 3_000;

/** A call that reached the store after its close began. Never run, so it never reached Postgres. */
export class StoreClosingError extends Error {
  constructor(readonly method: string) {
    super(`the local store is closing: a new ${method} was refused rather than run under the shutdown`);
    this.name = "StoreClosingError";
  }
}

/** The calls a close admitted were still running at {@link STORE_CLOSE_WAIT_MS}. Nothing was shut down. */
export class StoreCloseTimeoutError extends Error {
  constructor(readonly pending: number, readonly waitedMs: number) {
    super(`the local store was left open: ${pending} admitted call(s) still ran after ${waitedMs} ms, `
      + "and shutting Postgres down under them hangs the process; the next launch recovers what was "
      + "written to the log");
    this.name = "StoreCloseTimeoutError";
  }
}

/**
 * A FAILED START'S CLOSE: the store is closed on the way out, and the error the start reports stays
 * the start's own. A close that timed out has already logged itself (`local_db_close_failed`), so it
 * stands beside that error in the log rather than replacing it; any other close failure is thrown.
 */
export async function closeAfterFailedStart(opened: { close(): Promise<void> }): Promise<void> {
  await opened.close().catch((err: unknown) => {
    if (!(err instanceof StoreCloseTimeoutError)) throw err;
  });
}

/** What {@link installCloseDoor} put in front of the client. */
interface CloseDoor {
  client: StoreClient;
  /** From now on every new call is refused with {@link StoreClosingError}. */
  shut(): void;
  /** Calls admitted and not yet settled. */
  pending(): number;
  /** Resolves `true` once nothing admitted is running, `false` at `ms`. */
  quiet(ms: number): Promise<boolean>;
}

/**
 * THE ONE CLOSE DOOR. PGlite 0.2's `close()` takes neither of its own locks, and a statement inside
 * a transaction skips its ready check, so a close issued under a running call sent Terminate and
 * the call's next statement ran against a shut-down backend, which loops in WASM for ever. In front
 * of the scheduler, so a call still queued for its lane counts as admitted and completes; a call
 * that arrives after `shut()` never reaches the connection, and the first one is logged by name.
 */
function installCloseDoor(client: StoreClient, log: Diagnostic | undefined): CloseDoor {
  let shut = false;
  let refusedLogged = false;
  let running = 0;
  const idle = new Set<() => void>();
  for (const name of SCHEDULED_STORE_METHODS) {
    const original = (client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!;
    Object.defineProperty(client, name, {
      configurable: true,
      writable: true,
      value: function door(this: StoreClient, ...args: unknown[]): Promise<unknown> {
        if (shut) {
          if (!refusedLogged) {
            refusedLogged = true;
            log?.("local_db_refused_closing", {
              method: name,
              reason: "a call reached the local store after its close began; it and every later one "
                + "is refused unrun, and this is said once",
            });
          }
          return Promise.reject(new StoreClosingError(name));
        }
        running++;
        const settle = (): void => {
          running--;
          if (running === 0) for (const w of [...idle]) w();
        };
        let out: Promise<unknown>;
        try {
          out = Promise.resolve(original.apply(this, args));
        } catch (err) {
          settle();
          return Promise.reject(err);
        }
        return out.finally(settle);
      },
    });
  }
  return {
    client,
    shut: () => { shut = true; },
    pending: () => running,
    quiet: (ms) => new Promise<boolean>((resolve) => {
      const deadline = setTimeout(() => { idle.delete(check); resolve(false); }, Math.max(0, ms));
      deadline.unref?.();
      const check = (): void => {
        if (running !== 0) return;
        idle.delete(check);
        clearTimeout(deadline);
        resolve(true);
      };
      idle.add(check);
      check();
    }),
  };
}

/** A transaction handle's statement methods: the ingest write runs on these, not on `client`. */
const MARKED_TX_STATEMENTS = new Set<PropertyKey>(["query", "exec", "sql"]);

/** Every statement after the store's database ended. `first` is the throw that ended it. */
export class StoreAbortedError extends Error {
  constructor(readonly first: unknown) {
    super("the local store stopped: its database ended after a failed write, so nothing more is "
      + "read or written until the engine starts it again and recovers what was committed");
    this.name = "StoreAbortedError";
  }
}

/**
 * Did this throw end the store's database? A WASM trap anywhere in its cause chain — Postgres
 * PANICs on a failed fsync and PGlite's instance aborts — or the refusal that follows one.
 */
export function isStoreAbort(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur = err;
  for (let depth = 0; depth < 6 && cur !== null && cur !== undefined && !seen.has(cur); depth++) {
    seen.add(cur);
    if (cur instanceof StoreAbortedError || cur instanceof WebAssembly.RuntimeError) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/** The store's one latch, read at both its doors: {@link marked}, and {@link guardStoreModule} beneath. */
export interface StoreLatch {
  refusal(): StoreAbortedError | null;
  saw(err: unknown): void;
}

/** Shuts on the first {@link isStoreAbort} it sees, and tells `onAbort` once, synchronously, right there. */
export function storeLatch(onAbort?: (fatal: StoreAbortedError) => void): StoreLatch {
  let aborted: StoreAbortedError | null = null;
  return {
    refusal: () => aborted,
    saw: (err) => {
      if (aborted !== null || !isStoreAbort(err)) return;
      aborted = new StoreAbortedError(err);
      try { onAbort?.(aborted); } catch { /* a caller's handler never replaces the statement's error */ }
    },
  };
}

/** PGlite's entries into Postgres, which `execProtocolRaw` reads off its module at every statement. */
const STORE_MODULE_ENTRIES = ["_interactive_write", "_interactive_one", "_interactive_read"] as const;

/** Thrown at the open when a statement could reach Postgres without passing the store's latch. */
export class StoreModuleUnguardedError extends Error {
  constructor(readonly entry: string) {
    super(`PGlite's module has no ${entry} to put behind the store's latch: a statement queued behind `
      + "a failed write would run on a dead database, and could answer an empty success");
    this.name = "StoreModuleUnguardedError";
  }
}

/**
 * THE INNERMOST DOOR, where every statement enters Postgres after PGlite's own queue. A failed sync
 * PANICs Postgres and the WASM traps inside `_interactive_one`, synchronously: the latch shuts there,
 * before a statement queued behind it can run (an engine that exits in `onAbort` leaves none to run),
 * and every later entry is refused unrun. An accessor, not an assignment: Emscripten binds an export
 * lazily by assigning over it, and what it assigns lands behind the guard instead of replacing it.
 */
export function guardStoreModule(pg: Pick<PGlite, "Module">, latch: StoreLatch): void {
  const mod = pg.Module as unknown as Record<string, unknown>;
  for (const name of STORE_MODULE_ENTRIES) {
    let entry = mod[name];
    if (typeof entry !== "function") throw new StoreModuleUnguardedError(name);
    const guard = (...args: unknown[]): unknown => {
      const refused = latch.refusal();
      if (refused !== null) throw refused;
      try {
        return (entry as (...a: unknown[]) => unknown)(...args);
      } catch (err) {
        latch.saw(err);
        throw err;
      }
    };
    Object.defineProperty(mod, name, {
      configurable: true,
      enumerable: true,
      get: () => guard,
      set: (next: unknown) => { if (typeof next === "function") entry = next; },
    });
  }
}

/** Run one statement call, marking whatever it throws or rejects with as the store's. */
function marked(op: string, call: () => unknown, latch: StoreLatch): Promise<unknown> {
  const refused = latch.refusal();
  if (refused !== null) return Promise.reject(markStoreStatement(op, refused));
  let out: unknown;
  try {
    out = call();
  } catch (err) {
    latch.saw(err);
    return Promise.reject(markStoreStatement(op, err));
  }
  return Promise.resolve(out).catch((err: unknown) => { latch.saw(err); throw markStoreStatement(op, err); });
}

/**
 * THE STORE'S STATEMENT DOOR, MARKED, outermost and in place. `query`/`exec` on the client, and in EVERY
 * transaction (no lane condition) the handle's `query`/`exec`/`sql` and the driver's own begin and
 * commit: a rejection out of `transaction` that the body did not throw is the driver's. What the BODY
 * throws passes through unmarked — the pipeline's own errors stay its own, read by a sentinel, not by
 * class. See `StoreStatementFaultError`. AND IT READS THE STORE'S LATCH ({@link storeLatch}): once shut
 * (at the trap, by {@link guardStoreModule}) every statement is refused with {@link StoreAbortedError}
 * before it is admitted, and a rejection carrying a trap shuts it too.
 */
export function markStoreStatements(
  client: StoreClient, latch: StoreLatch = storeLatch(),
): { client: StoreClient; storeWrites: () => number } {
  const writes = storeWriteGauge();
  for (const name of SCHEDULED_STORE_METHODS) {
    const original = (client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!;
    Object.defineProperty(client, name, {
      configurable: true,
      writable: true,
      value: function markedCall(this: StoreClient, ...args: unknown[]): Promise<unknown> {
        if (name !== "transaction" || typeof args[0] !== "function") {
          const text = typeof args[0] === "string" ? args[0] : "";
          return marked(`store.${name}`, () => original.apply(this, args), latch)
            .then((v) => { if (name === "exec" ? anyWrite(text) : statementKind(text) === "write") writes.committed(true); return v; });
        }
        const refused = latch.refusal();
        if (refused !== null) return Promise.reject(markStoreStatement("store.transaction", refused));
        const body = args[0] as (tx: object) => Promise<unknown>;
        let wrote = false;
        let bodyThrew = false;
        let bodyErr: unknown;
        const markedBody = Object.assign(async (tx: object): Promise<unknown> => {
          try {
            return await body(new Proxy(tx, {
              get(target, prop, receiver) {
                const value = Reflect.get(target, prop, receiver) as unknown;
                if (!MARKED_TX_STATEMENTS.has(prop) || typeof value !== "function") return value;
                return (...a: unknown[]) => marked(`store.tx.${String(prop)}`,
                  () => (value as (...b: unknown[]) => unknown).apply(target, a), latch)
                  .then((v) => {
                    const text = typeof a[0] === "string" ? a[0] : "";
                    if (prop === "exec" ? anyWrite(text) : statementKind(text) === "write") wrote = true;
                    return v;
                  });
              },
            }));
          } catch (err) {
            bodyThrew = true;
            bodyErr = err;
            throw err;
          }
        }, body);   // keeps `STORE_FLUSH` and any other mark the layers below read off the callback
        let out: Promise<unknown>;
        try {
          out = Promise.resolve(original.call(this, markedBody, ...args.slice(1)));
        } catch (err) {
          latch.saw(err);
          return Promise.reject(markStoreStatement("store.transaction", err));
        }
        return out.then((v) => { writes.committed(wrote); return v; }, (err: unknown) => {
          latch.saw(err);
          throw bodyThrew && err === bodyErr ? err : markStoreStatement("store.transaction", err);
        });
      },
    });
  }
  return { client, storeWrites: writes.count };
}

/** Raised when the relaxed commits, the scheduler and the log flush were put on different clients. */
export class StoreClientSplitError extends Error {
  constructor(readonly installers: readonly string[]) {
    super(`the local store's ${installers.join(" and ")} ${installers.length === 1 ? "was" : "were"} `
      + "installed on a different client from the one it opened: a relaxed commit there has no "
      + "flush behind it and no scheduler in front of it");
    this.name = "StoreClientSplitError";
  }
}

/** THE ONE CLIENT, BY IDENTITY: each installer returns what it patched, and all must be `client`. */
export function assertOneStoreClient(client: object, installed: Readonly<Record<string, object>>): void {
  const other = Object.entries(installed).filter(([, o]) => o !== client).map(([name]) => name);
  if (other.length > 0) throw new StoreClientSplitError(other);
}

/** Raised for a store interval that is not a positive number of milliseconds, naming the option. */
export class StoreIntervalError extends Error {
  constructor(readonly option: string, readonly value: unknown) {
    super(`${option} must be a positive number of milliseconds, not ${String(value)}: `
      + "0 or less would run the store's own upkeep in a tight loop");
    this.name = "StoreIntervalError";
  }
}

function positiveInterval(option: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new StoreIntervalError(option, value);
  }
  return value;
}

/**
 * What opening the mirror cost, in wall-clock milliseconds, split by phase. Returned rather than
 * logged, because {@link openLocalDb} has no logger and giving it one would put a second diagnostic
 * seam in a function whose whole job is a database handle — the two constructors that call it own the
 * line (`engine.ts`, `cloud-engine.ts`'s `boot_phases`). `Date.now()`, not `performance.now()`,
 * matching the drain timing and the mailbox-attach phases: these are multi-second quantities read by
 * a human, and one clock across the codebase is worth more than sub-millisecond resolution. The
 * three sum to slightly less than the whole call (mkdir, the lock and the `drizzle()` wrapper sit
 * between them), which is why the constructors report their own total.
 */
export interface OpenTimings {
  /**
   * `new PGlite(dir)` to the moment it can answer a statement.
   *
   * On a large on-disk mirror this is where a cold launch spends its time: the WASM module is
   * instantiated, the data directory is mounted into the emulated filesystem, and Postgres runs
   * its own startup (including WAL replay if the previous exit was not clean).
   */
  pgliteOpenMs: number;
  /** {@link adoptBaseline} — a metadata read on an established mirror, a no-op on a fresh one. */
  adoptBaselineMs: number;
  /** The migrator. Zero new migrations still costs a read of the journal and of the ledger table. */
  migrateMs: number;
  /**
   * {@link syncStoreTree} — the one sync of a store this start made, every file and directory.
   * 0 on every start that did not make the store; not part of `migrateMs`.
   */
  treeSyncMs: number;
  /** {@link reclaimBodyBloat} — one catalog read on a healthy store, minutes ONCE on a bloated one. */
  compactMs: number;
  /** {@link setUpLocalSearch} — the extensions plus any trigram index not built yet; once per index. */
  searchSetupMs: number;
}

export interface OpenLocalDb {
  db: LocalDb;
  /** This open took the data directory lock and holds it until close. */
  readonly holdsDataDirLock?: true;
  /** The ohmail directory the caller named. */
  dataDir: string;
  /** The PGDATA inside it — `<dataDir>/pgdata`. See {@link PGDATA_SUBDIR}. */
  pgDataDir: string;
  /** What this open cost, by phase. See {@link OpenTimings}. */
  timings: OpenTimings;
  /**
   * What the schema upgrade was — how many ran, and which one paid. See {@link MigrationCensus}.
   *
   * `null` — and REQUIRED rather than optional, exactly as {@link laneCensus} is — for a store
   * this build does not migrate (the phone's, whose SQLite schema is the platform's). "Nothing was
   * pending" and "no migrator ran here" are different facts, and a boot line reading `0` for the
   * second would be a measurement nobody took.
   */
  migrations: MigrationCensus | null;
  /**
   * Take a write-ahead-log checkpoint now, returning how many segments it reclaimed. Runs on its own
   * interval while the database is open; exposed because a periodic side effect nothing can call is
   * a periodic side effect nothing can check. See {@link checkpointWal}.
   */
  checkpoint(onWait?: () => void): Promise<number>;
  /**
   * Take one only once the log has GROWN past {@link INGEST_FOLD_WAL_BYTES} since the last fold —
   * the gate the drain's per-cycle call goes through. See {@link walGrownSince} for the pointer it
   * reads and why it is the insert one.
   */
  foldIfLogGrew(onWait?: () => void): Promise<StoreFold>;
  /**
   * How many writes this store has committed (`store-writes.ts`): what lowers the store's sentence.
   * Absent on a store that cannot say, which leaves the sentence to a stored message alone.
   */
  storeWrites?(): number;
  /**
   * WHICH RUN OF THIS STORE THE ROWS BEHIND IT BELONG TO — see {@link readStoreGeneration}.
   *
   * Handed to the doors so every `/sync` cursor carries it and every read checks it. `null` for a
   * store that cannot lose a committed row (the phone's, the hosted Postgres): absent means "no
   * generation to state", which is a different answer from a generation that happens to be its
   * first, and only the second admits a cursor that names none.
   */
  storeGeneration: number | null;
  /**
   * The store's own memory in bytes — the WASM heap Postgres runs inside, which `heapUsed` cannot
   * see and `external` can only lump together with everything else off the JavaScript heap.
   *
   * A FLOOR, not a per-message cost: measured at a constant 202 MB from an empty store to a
   * large mirror, which is also the two private anonymous mappings (150 MB + 64 MB) a running
   * build shows in `/proc`. So a reading that GROWS with the mailbox is the finding.
   * `0` when the runtime exposes no heap; see {@link storeHeapBytes}.
   */
  storeBytes(): number;
  /**
   * The store's fsyncs since its open and their time (`pglite-transport.ts`), cumulative: a reader
   * subtracts two readings. `null` for a store whose syncs are not this process's (the phone's).
   */
  storeSyncs(): StoreSyncCount | null;
  /**
   * How the one connection was shared between the mail coming in and everything else asking for
   * it — see `store-lanes.ts`. Cumulative since the open, so a caller reads it twice and
   * subtracts. Exposed because a scheduler nothing can read is a scheduler nothing can check.
   *
   * `null` — and REQUIRED rather than optional — for a store this build does not schedule (the
   * phone's, whose SQLite goes through the platform and has its own transaction gate). Absent and
   * "not scheduled" would be the same answer to a reader; this way every store has to say which.
   */
  laneCensus(): StoreLaneCensus | null;
  /**
   * Refresh the search's planner statistics, per table the arms read, when missing or stale — see
   * {@link analyzeSearchIfStale}. `true` when an ANALYZE ran. The phone's store answers `false`.
   */
  analyzeSearchIfStale(): Promise<boolean>;
  /**
   * The known-set read's planner statistics, taken once when missing ({@link analyzeNeverAnalyzed}):
   * without them every page of that read sorts the rest of the mailbox. `pending` (the table still
   * empty, the step refused, the store closed) asks to be called again; never throws. The phone's
   * store answers `already`.
   */
  analyzeKnownSetIfNever(): Promise<KnownSetStatistics>;
  /**
   * THE DRAIN'S OWN HANDLE, where a store commits a cycle's mail as one page (the phone's). Its
   * transactions are savepoints of a page that {@link endIngestPage} commits; any statement on
   * {@link db} commits the page first, so nothing another caller reads or writes waits on it or
   * joins it. Absent: the drain uses {@link db} and every transaction commits on its own.
   */
  ingestDb?: LocalDb;
  /** The app's door to the same store, where a drain page is open: never served an uncommitted row. */
  routeDb?: LocalDb;
  /** Commit the open page, if any. Called at every cycle edge and before the drain's tail. */
  endIngestPage?(): Promise<void>;
  /** Settles when the drain's first page is committed — what the phone's Connect waits for. */
  firstIngestPage?: Promise<void>;
  /**
   * A MAILBOX HAD A CYCLE SERVED. Once every mailbox this store holds a login for has had one in
   * this run, the copy kept from before the store's update is marked as done with, and the next
   * open removes it (`store-copies.ts`). Nothing to do where no such copy stands; never rejects.
   * Absent on a store that keeps no copy beside it (the phone's).
   */
  copySettled?(mailboxId: string): Promise<void>;
  /**
   * Flush and release. Idempotent — shutdown paths call it from more than one place, and they share
   * one close. On the desktop store it refuses new calls, waits for the admitted ones, and rejects
   * with {@link StoreCloseTimeoutError} rather than shut down under one still running.
   */
  close(): Promise<void>;
  /** The quit's form: its own bound on the admitted calls, and what the close spent (desktop store). */
  close(opts: StoreCloseOptions): Promise<StoreCloseReport | void>;
}

/** A close's own bound on the admitted calls; absent is {@link STORE_CLOSE_WAIT_MS}. */
export interface StoreCloseOptions { waitMs?: number }

/** What a completed close spent: waiting for the admitted calls, then shutting Postgres down. */
export interface StoreCloseReport { waitedMs: number; terminateMs: number }

/**
 * PGlite's WASM heap, read from the runtime rather than inferred from `process.memoryUsage()`.
 *
 * Never throws and never guesses: `Module` is undefined until the WASM is instantiated and a
 * future PGlite may not expose `HEAPU8` at all, and both answer `0` — which reads as "not
 * available" on a log line, where a fabricated number would read as a measurement.
 */
function storeHeapBytes(client: PGlite): number {
  const heap = (client as unknown as { Module?: { HEAPU8?: { byteLength?: number } } }).Module?.HEAPU8;
  return typeof heap?.byteLength === "number" ? heap.byteLength : 0;
}

/**
 * What the open is about to spend its time on, named before the work starts. `boot_phases` (the
 * timings above) answers "where did the seconds GO" after the fact for a log; this answers "what is
 * happening NOW" for a person watching the window. `creating_store` — no database yet (a first
 * launch: initdb then the full schema); `replaying_wal` — a write-ahead log big enough that
 * Postgres' recovery replay is the wait (a previous run ended without a checkpoint), bounded by the
 * log's size not the mailbox's; `opening_store` — the ordinary launch; `migrating` — the schema
 * ledger being brought up to date, sub-second except on the first launch after an upgrade.
 */
export type LocalDbOpenPhase =
  | "creating_store" | "replaying_wal" | "opening_store" | "migrating"
  /**
   * `compacting_store` — {@link reclaimBodyBloat} decided the body table's dead space is worth a
   * rewrite and is running one. Minutes on the store that needs it, ONCE; never announced on a
   * healthy launch, whose bloat check is a millisecond of `ANALYZE` arithmetic.
   */
  | "compacting_store"
  /**
   * `copying_store` — a store 1.0 made is being copied whole before 2.0 moves it. Nothing of the
   * store has changed while this is said, so a quit here is safe: the next start copies again.
   * `opening_store` follows it, when the store is started again beside its copy.
   */
  | "copying_store"
  /**
   * `updating_store` — the move to 2.0 itself: one transaction over the whole store, which commits
   * whole or leaves the store as it was. Said once the copy stands; `migrating` follows it.
   */
  | "updating_store";

/**
 * A write-ahead log at least this large announces itself as `replaying_wal` rather than
 * `opening_store`.
 *
 * Recovery replay measured at roughly 200–300 MB/s on an ordinary disk, so this is about a second
 * of extra wait — below it the distinction is not worth a different sentence, above it the honest
 * word for what the launch is doing is "replaying". Well above the resting pool a healthy close
 * leaves behind (~64 MB), so an ordinary launch can never trip it.
 */
export const REPLAY_PHASE_BYTES = 256 * 1024 * 1024;

/**
 * How far the `migrating` phase has got — the second argument of {@link OpenLocalDbOptions.onPhase},
 * and the only phase that carries one.
 *
 * A SECOND ARGUMENT rather than a phase object, because the phase is a wire token with a
 * hand-written map at the far end (`BootStatus.tsx`) and four callers pass the narration
 * straight through: a function that ignores the extra value still satisfies the type, so the
 * shells that do not want it did not have to change.
 */
export interface MigrationProgress {
  /** Migrations finished. `0` before the first one, `pending` after the last. */
  applied: number;
  /** How many this open has to apply. Fixed before the first one runs, so it is a real total. */
  pending: number;
}

/** What the migrator did, for the boot line. See {@link SLOW_MIGRATION_MS}. */
export interface MigrationCensus {
  /** How many the journal owed this store when it opened. `0` on an ordinary launch. */
  pending: number;
  /** How many ran. Equal to `pending` unless the open threw. */
  applied: number;
  /** The one that cost the most, named — `null` when none ran. */
  slowest: { migration: string; ms: number } | null;
}

/**
 * A migration at least this slow earns a line of its own (`migration_applied`, naming its journal
 * tag and what it cost).
 *
 * An ordinary upgrade's whole pass is 25–43 ms, so the floor keeps the log at zero lines there and
 * only speaks where a person waited — a 1.2 GB store spent 3 min 58 s in one pass and the log
 * could name the pass, not the migration inside it.
 */
export const SLOW_MIGRATION_MS = 1_000;

/** Everything optional about opening the local database. */
export interface OpenLocalDbOptions {
  /** The desktop engine runs Postgres and its filesystem on a dedicated thread. */
  workerThread?: boolean;
  log?: Diagnostic;
  /** How often to checkpoint while open. Production takes {@link CHECKPOINT_INTERVAL_MS}; 0 is refused. */
  checkpointIntervalMs?: number;
  /** The log flush's deadline. Production takes {@link INGEST_LOG_FLUSH_MS}; 0 is refused. */
  logFlushIntervalMs?: number;
  /** The {@link CHECKPOINT_SLOW_MS} floor, injectable so a test can drive both sides of it. */
  slowCheckpointFloorMs?: number;
  /** The window's {@link WINDOW_QUIET_MS} and {@link UPKEEP_DEFER_MAX_MS}, injectable for a test. */
  upkeepGate?: { quietMs: number; deferMaxMs: number };
  /** The close's {@link STORE_CLOSE_WAIT_MS} bound. Production takes the default; 0 is refused. */
  closeWaitMs?: number;
  /**
   * The {@link INGEST_FOLD_WAL_BYTES} window, injectable so a test can cross it in seconds rather
   * than by writing sixty-four megabytes of log.
   */
  ingestFoldWalBytes?: number;
  /**
   * Told which {@link LocalDbOpenPhase} the open is entering, just before it does. Best-effort
   * narration for a window that is waiting; never awaited and never load-bearing. `migrating`
   * arrives once per migration with its {@link MigrationProgress}, which is what lets the window
   * count instead of spin; every other phase arrives once with none.
   */
  onPhase?: (phase: LocalDbOpenPhase, progress?: MigrationProgress) => void;
  /** The {@link SLOW_MIGRATION_MS} floor, injectable so a test can drive both sides of it. */
  slowMigrationFloorMs?: number;
  /**
   * For the one open that finds a store in 1.0.11's shape and moves it to 2.0 (see
   * {@link applyMigrations}). `openSealed` is the install's key provider: every value the store
   * sealed is opened under it before the move commits, and without one a store that holds a sealed
   * value is not moved. `before` runs once, after the store was found at the old head and a whole
   * copy of it stands, and before anything of it changes: a throw refuses the open.
   */
  transition?: {
    openSealed?: Decrypts;
    before?: () => Promise<void>;
    /**
     * HOW A STORE 1.0 MADE CROSSES TO 2.0, named by the caller or not at all. `copy`: a whole copy
     * of it is taken first, with the store closed, and the move runs only beside that copy. A
     * caller that names no way is refused before anything changes: nothing converts a store in
     * place on a caller's silence. `set-aside`: the store is a mirror of an account on a server, so
     * it is not moved at all: it is set aside whole with its place in the feed
     * ({@link REFILL_SET_ASIDE_PREFIX}), and a new store is made and filled from the server.
     */
    way?: "copy" | "set-aside";
  };
  /**
   * Run once the data directory's lock is held and before anything in it is read — the one place a
   * caller may remove files beside the database (the cloud door's owner check discards a foreign
   * mirror and its seal). Run before the lock, a second launch deleted a RUNNING engine's files and
   * was refused only afterwards. A throw releases the lock and fails the open.
   */
  underLock?: () => void;
  /**
   * TEST SEAM: open WITHOUT the search extensions — the store that refused them, which searches
   * through the ILIKE degrade. Only for a data directory that never had them.
   */
  withoutSearchExtensions?: true;
  /**
   * Told once when the store's database ends under it (a failed fsync PANICs Postgres), synchronously
   * at the trap, before any statement queued behind the failing one runs. Every later statement is
   * refused; the engine ends its process right there, and the next start recovers from the log.
   */
  onFatal?: (fatal: StoreAbortedError) => void;
}

/**
 * PGlite gets a SUBDIRECTORY, not the directory the caller named.
 *
 * `initdb` refuses a data directory that already contains anything at all — a single sibling file
 * makes it `exit(1)` with no JavaScript error to catch, only a WASM abort. So the lock file (and
 * anything else that later needs to sit beside the database) lives in `<dataDir>/`, and PGlite owns
 * `<dataDir>/pgdata` exclusively.
 */
export const PGDATA_SUBDIR = "pgdata";

/** Raised when another process already holds this data directory. */
export class DataDirLockedError extends Error {
  /**
   * `remedy` REPLACES the default way out, and one refusal needs its own: a lock file that is
   * empty because another launch is a syscall away from writing its record clears by itself,
   * so telling that person to delete a file would be telling them to delete a live lock.
   * NOT a `readonly` field — `log.test.ts` holds this class to the two enumerable own
   * properties the redaction was written against.
   */
  constructor(readonly dataDir: string, readonly holder: string, remedy?: string) {
    super(
      `the ohmail local database at ${dataDir} is already open by ${holder}. PGlite has no ` +
        "cross-process locking of its own, so two engines on one directory corrupt it. " +
        (remedy ?? "Close the other instance, or delete the .lock file if that process is "
          + "definitely gone."),
    );
    this.name = "DataDirLockedError";
  }
}

export const LOCK_FILE = "sidecar.lock";

/**
 * The lock the OS holds on macOS and Windows: an empty file beside {@link LOCK_FILE}, opened
 * exclusively for the engine's whole life and never deleted. The kernel lets go when the process
 * ends, however it ends, so no pid or start time has to be trusted. Linux keeps the identity rule.
 */
export const HOLD_FILE = "sidecar.hold";

/**
 * The store on this computer could not be opened. The one class the window reads as "this copy
 * is the problem", where setting it aside and reading the mailbox again is the way out. Keeps the
 * cause's `code` (42P01 and the like) so the start's log line still names it.
 */
export class LocalStoreOpenError extends Error {
  readonly code: string | undefined;
  constructor(cause: unknown) {
    super(`the local mail store could not be opened: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "LocalStoreOpenError";
    const code = (cause as { code?: unknown } | null)?.code;
    this.code = typeof code === "string" ? code : undefined;
  }
}

/** Why a store's update to 2.0 did not happen. */
export type StoreUpdateRefusal = "store_copy_no_room" | "store_copy_failed" | "transition_refused" | "transition_failed";

/**
 * THE STORE WAS NOT UPDATED TO 2.0, AND IT IS WHAT IT WAS. Its copy could not be taken (no room, or
 * the copy failed), or the move itself was refused or rolled back whole. Never a
 * {@link LocalStoreOpenError}: that class means "this copy is the problem" and is answered by
 * setting the store aside, and here the store is the person's mail and the one thing to keep.
 * The store is closed before this is thrown. No path in the message.
 */
export class StoreUpdateRefusedError extends Error {
  /** `store_copy_no_room`: what the copy and the move need on this disk, in bytes. */
  readonly neededBytes: number | undefined;
  /** `store_copy_no_room`: what the disk has free, in bytes. */
  readonly freeBytes: number | undefined;
  constructor(
    readonly code: StoreUpdateRefusal, message: string,
    detail: { cause?: unknown; neededBytes?: number; freeBytes?: number } = {},
  ) {
    super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = "StoreUpdateRefusedError";
    this.neededBytes = detail.neededBytes;
    this.freeBytes = detail.freeBytes;
  }
}

/**
 * HOW MUCH ROOM A STORE'S UPDATE ASKS FOR, as a multiple of the store's own size: the store again
 * for its copy, the same again for the log of the move (it rewrites every row of six tables), and
 * a tenth for growth. Read before anything is written.
 */
export const STORE_COPY_ROOM_FACTOR = 2.2;

/**
 * WHICH RUN OF THIS STORE A CLIENT'S CURSOR BELONGS TO — `<dataDir>/store-generation.json`.
 *
 * A file and not a row, because it has to be readable BEFORE the database is and has to survive
 * the very transactions it is about. See {@link readStoreGeneration} for the whole argument.
 */
export const STORE_GENERATION_FILE = "store-generation.json";

/**
 * A STORE STILL BEING MADE — `<dataDir>/store-unfinished`, written before a new store's `initdb`
 * and removed once its first migration pass commits. PGlite reads a directory as made from
 * `PG_VERSION`, which `initdb` writes first, so a kill inside it left a catalog every later start
 * resumed and failed on (42P01, or a WASM abort), for good. Present while unfinished rather than
 * written when done, so a store made before it existed reads as made; {@link storeHoldsNothing}
 * judges those.
 */
export const STORE_UNFINISHED_FILE = "store-unfinished";

/** Where a store is moved rather than deleted: `<dataDir>/set-aside-<UTC stamp>/pgdata`. */
export const SET_ASIDE_PREFIX = "set-aside-";
/* The same name `store-copies.ts` removes such a folder by: a compile error if the two ever part. */
const ONE_SET_ASIDE_NAME: typeof COPIES_SET_ASIDE_PREFIX = SET_ASIDE_PREFIX;
void ONE_SET_ASIDE_NAME;

/**
 * HOW OLD AN EMPTY LOCK FILE HAS TO BE before it is read as a crash rather than as a launch.
 *
 * A build that created the lock and wrote its record a statement later could be killed between
 * the two, and the empty file it left refuses every launch after it for ever. That window is two
 * adjacent syscalls; a minute is six orders of magnitude past it, so an empty lock this old is
 * not a launch in progress. It is also the wait the refusal below asks a person for, which is why
 * the number is the same one in both places.
 */
export const EMPTY_LOCK_STALE_AFTER_MS = 60_000;

/**
 * HOW OFTEN TO CHECKPOINT WHILE THE APP IS OPEN. See {@link checkpointWal} for why anything has to.
 *
 * Five minutes is Postgres's own `checkpoint_timeout` default — this is standing in for the process
 * that would have honoured it, so it keeps its number rather than inventing one.
 */
export const CHECKPOINT_INTERVAL_MS = 5 * 60_000;


/** What {@link OpenLocalDb.foldIfLogGrew} did, so a caller can count folds rather than calls. */
export interface StoreFold {
  /** Whether this call took a checkpoint. */
  folded: boolean;
  /** The log's growth since the last fold, or `null` when the pointer could not be read. */
  grewBytes: number | null;
  /** Segments reclaimed — {@link checkpointWal}'s answer, `0` when nothing folded. */
  dropped: number;
}

/**
 * The bloat gate: `message_bodies` is rewritten when its on-disk size exceeds this many times the
 * estimated live bytes AND the absolute floor below. Four is far above anything ordinary churn
 * produces and far below the measured pathology (see {@link reclaimBodyBloat}), so the check
 * cannot flap on estimation noise.
 */
export const BLOAT_COMPACT_RATIO = 4;
/**
 * …and never for less than a gigabyte of table. Below this the rewrite saves seconds of I/O per
 * year and costs a boot-time pause; above it the dead space is the reason the app feels slow.
 */
export const BLOAT_COMPACT_MIN_BYTES = 1024 * 1024 * 1024;

/**
 * How many rows the FALLBACK live-size read may touch when the page sample hits nothing.
 *
 * Sixty-four, and the number is a bound on a read rather than a statistical choice: each row
 * pulls its whole body out of TOAST, so this is the difference between "a few megabytes" and
 * "read the table". A page sample misses on exactly the shape where rows are few and large, so a
 * handful of them already describes the average well; where rows are many the 1 % sample lands
 * and this never runs.
 */
export const BLOAT_SAMPLE_ROWS = 64;

/**
 * THE SERVER'S SEARCH SETUP, RUN OVER THIS STORE after the migrator: the extensions, then every
 * trigram index `ensureSearchExtensions` names. A present index costs a catalog read; a missing
 * one is built once, here, before anything reads the handle. A store that refuses keeps serving:
 * search reads through the ILIKE degrade (slower, never narrower) and the refusal is logged.
 */
export async function setUpLocalSearch(db: LocalDb, log?: Diagnostic): Promise<void> {
  try {
    // Plain builds: nothing else holds this store while it opens, so a concurrent build buys nothing.
    await ensureSearchExtensions(db, { concurrently: false });
  } catch (err) {
    log?.("search_setup_failed", {
      err,
      reason: "the search extensions or their indexes could not be set up on this store; search "
        + "reads through the unindexed arms, and the next launch tries again",
    });
  }
}

/** The tables the search arms read, whose planner statistics the store keeps. */
export const SEARCH_STATISTICS_TABLES = ["messages", "message_search", "message_bodies", "folder_state"] as const;

/**
 * THE SEARCH'S PLANNER STATISTICS — what autovacuum keeps on the server and PGlite never does.
 * Per table the arms read, stale when it holds rows and has no column statistics (an index build
 * sets the row count and nothing else), or by the server's threshold read from a count, as PGlite
 * does not flush its pgstat counters: 50 + 10 % of its rows different since. Measured on a large
 * store, the page read up to a second with `messages` never analyzed. `true` when an ANALYZE ran.
 */
export async function analyzeSearchIfStale(client: StoreClient): Promise<boolean> {
  try {
    /* ONE TABLE PER STATEMENT, with a turn of the loop between: PGlite answers in-process, so one
       statement over four tables held the engine for its whole length (17.5 s on one launch). */
    const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    const rows: Array<{ t: string; n: number; rt: number; read: boolean }> = [];
    for (const t of SEARCH_STATISTICS_TABLES) {
      const r = await client.query<{ t: string; n: number; rt: number; read: boolean }>(
        `SELECT '${t}' AS t, (SELECT count(*) FROM public.${t})::int AS n,
         COALESCE((SELECT c.reltuples FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
                    WHERE ns.nspname = 'public' AND c.relname = '${t}'), -1)::float8 AS rt,
         EXISTS (SELECT 1 FROM pg_stats s WHERE s.schemaname = 'public' AND s.tablename = '${t}') AS read`,
      );
      rows.push(...r.rows);
      await turn();
    }
    const stale = rows.filter(({ n, rt, read }) =>
      n > 0 && (!read || rt < 0 || Math.abs(n - rt) > 50 + 0.1 * Math.max(rt, 0)));
    for (const { t } of stale) {
      await client.exec(`ANALYZE public.${t}`);
      await turn();
    }
    return stale.length > 0;
  } catch {
    return false;
  }
}

/** The small tables the Screener's reads plan around, analyzed once when they never were. */
export const PLANNER_STATISTICS_TABLES = ["mailboxes"] as const;

/**
 * THE MAILBOX TABLE'S PLANNER STATISTICS, which no store ever had: PGlite has no autovacuum and the
 * search look above names four other tables. Unanalyzed, the Ohbox offer's `organizer` mailbox test
 * read at its default selectivity, so the planner took a whole 74k mailbox for a thousand rows and
 * sorted all of it for every page of the walk (about 130 ms a page; 8 ms analyzed). A table holding
 * rows with no column statistics is analyzed (a rewrite such as mail 0131's sets `reltuples` and
 * leaves none); one already analyzed costs a catalog read.
 * Returns the tables analyzed; a refusal leaves the planner's defaults and answers nothing.
 */
export async function analyzeNeverAnalyzed(
  client: StoreClient, tables: readonly string[] = PLANNER_STATISTICS_TABLES,
): Promise<string[]> {
  const done: string[] = [];
  try {
    for (const t of tables) if ((await analyzeTableIfNever(client, t)) === "analyzed") done.push(t);
  } catch {
    // Maintenance: the reads still answer, on the planner's defaults.
  }
  return done;
}

/** The known-set statistics step's answer: only `pending` is worth asking again. */
export type KnownSetStatistics = "analyzed" | "already" | "pending";

/** One table of {@link analyzeNeverAnalyzed}; `empty` is no answer yet. Throws what the store throws. */
async function analyzeTableIfNever(client: StoreClient, t: string): Promise<"analyzed" | "already" | "empty"> {
  const r = await client.query<{ read: boolean; held: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_stats s WHERE s.schemaname = 'public' AND s.tablename = '${t}') AS read,
     EXISTS (SELECT 1 FROM public.${t}) AS held`,
  );
  const row = r.rows[0];
  if (row?.read === true) return "already";
  if (row?.held !== true) return "empty";
  await client.exec(`ANALYZE public.${t}`);
  return "analyzed";
}

/** The known-set read's statistics: `pending` while `message_instances` is empty or the step failed. */
export async function analyzeKnownSetIfNever(client: StoreClient): Promise<KnownSetStatistics> {
  try {
    const s = await analyzeTableIfNever(client, "message_instances");
    return s === "empty" ? "pending" : s;
  } catch {
    return "pending";
  }
}

/**
 * Reclaim the body table's dead space, when — and only when — it dominates the table. On a real
 * install (2026-08-21) `message_bodies` held ~1.6 GB of content in 21 GB on disk: dead tuples from a
 * since-fixed defect (the body walk re-upserted every body per poll), and PGlite runs single-user
 * with no autovacuum, so the space was never reclaimed — one launch spent 80.8 s inside `new
 * PGlite()` alone. Plain `VACUUM` cannot return the space, so the repair is `VACUUM FULL`: a rewrite,
 * exclusive-locked, minutes for gigabytes, run at BOOT behind its own phase and only when the gate
 * says the table is mostly dead. Live bytes are an UPPER-bound estimate, the gate a 4× ratio with a
 * 1 GB floor, and it refuses to run on a statistic it lacks — a wrong "yes" is minutes of lock.
 */
export async function reclaimBodyBloat(
  client: StoreClient,
  log?: Diagnostic,
  onPhase?: (phase: LocalDbOpenPhase) => void,
  /** Test seam. The shipped paths never pass it, so the two constants are what every install runs. */
  gate: { minBytes?: number; ratio?: number } = {},
): Promise<{ ran: boolean; beforeBytes: number; afterBytes: number }> {
  const minBytes = gate.minBytes ?? BLOAT_COMPACT_MIN_BYTES;
  const ratio = gate.ratio ?? BLOAT_COMPACT_RATIO;
  const none = { ran: false, beforeBytes: 0, afterBytes: 0 };
  try {
    const measure = async (): Promise<{ bytes: number; rows: number }> => {
      const r = await client.query<{ bytes: string; rows: string }>(
        `SELECT pg_total_relation_size(c.oid)::text AS bytes, greatest(c.reltuples, 0)::bigint::text AS rows
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         WHERE c.relname = 'message_bodies'`,
      );
      const row = r.rows[0];
      return row ? { bytes: Number(row.bytes), rows: Number(row.rows) } : { bytes: 0, rows: 0 };
    };
    /* THE SIZE BEFORE THE ANALYZE: `pg_total_relation_size` needs no statistics, and below the
       floor nothing reads the row count the ANALYZE would refresh. A healthy launch is one catalog
       read; the ANALYZE cost 1.6 to 22 s per launch on a 290 MB store and its answer was unused. */
    const sized = await measure();
    if (sized.bytes < minBytes) return { ...none, beforeBytes: sized.bytes, afterBytes: sized.bytes };
    await client.exec(`ANALYZE message_bodies`);
    const before = await measure();
    if (before.bytes < minBytes) return { ...none, beforeBytes: before.bytes, afterBytes: before.bytes };
    /* The live estimate is a sampled `octet_length`, not `pg_stats.avg_width`. `avg_width` was first
     * and RE-FIRED: on the measured store it answered 72.9 MB for 1.6 GB of TOASTed content (the
     * statistic reflects the datum header, not the out-of-line bytes), so a freshly compacted ~1.0
     * GiB table read as 14× bloated and the rewrite would run every launch — a one-time repair turned
     * into a sixty-second boot tax. A 1% page sample of the actual `octet_length` is the uncompressed
     * content per row, so `reltuples × avg` is an upper bound of the live bytes and the ratio cannot
     * undercount. Verified: 21.0 GiB fires (> 4 × ~1.7 GiB); its 0.96 GiB rewrite never fires again. */
    const sampled = await client.query<{ avg: string | null }>(
      `SELECT avg(octet_length(text) + coalesce(octet_length(html), 0))::bigint::text AS avg
       FROM message_bodies TABLESAMPLE SYSTEM (1)`,
    );
    /* A sample that hit no rows is not a measurement of zero, and the difference is a rewrite. `avg`
     * is NULL when the 1% page sample landed on no live tuple, and reading that as 0 makes the
     * estimate `128 × reltuples` — small enough that any table past the floor looks mostly dead. It
     * is not exotic, it is the HEALTHY shape of this table: TOASTed bodies put hundreds of megabytes
     * behind a handful of heap pages, which a 1% sample routinely misses. `reltuples <= 0` is the
     * same failure from the other side (an ANALYZE that did not land leaves -1). Both DECLINE, the
     * only safe direction — a wrong "yes" is a minutes-long exclusive rewrite of the only copy,
     * repeated every launch. The next boot samples again. */
    let avgRaw = sampled.rows[0]?.avg;
    if (avgRaw == null) {
      /* THE BOUNDED EXACT READ, for the table shape a page sample cannot see. Capped at
         {@link BLOAT_SAMPLE_ROWS} rows so the read is bounded even when every body is megabytes,
         and biased toward the first pages — which is fine for an ESTIMATE feeding a 4× gate, and
         is the only alternative to either declining for ever or trusting a zero. */
      const exact = await client.query<{ avg: string | null }>(
        `SELECT avg(octet_length(text) + coalesce(octet_length(html), 0))::bigint::text AS avg
         FROM (SELECT text, html FROM message_bodies LIMIT ${BLOAT_SAMPLE_ROWS}) t`,
      );
      avgRaw = exact.rows[0]?.avg ?? null;
    }
    if (avgRaw == null || before.rows <= 0) {
      log?.("store_compact_unmeasurable", {
        beforeBytes: before.bytes,
        reason: "how much of this table is live could not be measured, so it is left alone and the " +
          "next launch measures again",
      });
      return { ...none, beforeBytes: before.bytes, afterBytes: before.bytes };
    }
    const avgRowBytes = Number(avgRaw);
    const liveEstimate = before.rows * (avgRowBytes + 128);
    if (before.bytes <= ratio * Math.max(liveEstimate, 1)) {
      return { ...none, beforeBytes: before.bytes, afterBytes: before.bytes };
    }
    onPhase?.("compacting_store");
    // WHICH table is in the reason sentence, fixed — the census keeps free identifiers off lines.
    log?.("store_compacting", {
      beforeBytes: before.bytes, liveEstimateBytes: liveEstimate,
      reason: "message_bodies is mostly dead space; rewriting it once so every later read stops paying for it",
    });
    const t = Date.now();
    await client.exec(`VACUUM FULL message_bodies`);
    const after = await measure();
    log?.("store_compacted", {
      beforeBytes: before.bytes, afterBytes: after.bytes, totalMs: Date.now() - t,
    });
    return { ran: true, beforeBytes: before.bytes, afterBytes: after.bytes };
  } catch (err) {
    log?.("store_compact_failed", {
      err,
      reason: "the bloat check or rewrite failed; the mirror keeps serving and the next launch retries",
    });
    return none;
  }
}

/** Below this the owed Sent copies' table is left alone at open: an empty one is a few pages. */
export const OWED_COPY_RECLAIM_FLOOR_BYTES = 1024 * 1024;

/**
 * Hand back the space of owed Sent copies deleted without a VACUUM behind them (a mailbox removal,
 * an account erasure, a quit between the delete and its VACUUM): PGlite has no autovacuum, and the
 * table holds whole messages, attachments included. One size read on a healthy store; silent, and
 * the next open tries again. True when it ran.
 */
export async function reclaimOwedCopySpace(client: StoreClient): Promise<boolean> {
  try {
    const r = await client.query<{ bytes: string }>(
      `SELECT pg_total_relation_size(c.oid)::text AS bytes
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       WHERE c.relname = 'outbound_sent_copies'`,
    );
    if (Number(r.rows[0]?.bytes ?? 0) < OWED_COPY_RECLAIM_FLOOR_BYTES) return false;
    await client.exec(`VACUUM outbound_sent_copies`);
    return true;
  } catch {
    return false;
  }
}

/**
 * A scheduled letter's files whose appointment ended without the pass seeing it (a stand-down
 * close, a quit between an ending and its sweep): removed at open, and their space handed back.
 * One DELETE on a store with none; silent, and the next open tries again. Answers the rows removed.
 */
export async function sweepScheduledFilesAtOpen(client: StoreClient): Promise<number> {
  try {
    const r = await client.query(
      `DELETE FROM scheduled_send_files f
       WHERE NOT EXISTS (SELECT 1 FROM drafts d
         WHERE d.id = f.draft_id AND d.account_id = f.account_id AND d.send_key = f.send_key)
       RETURNING 1`,
    );
    if (r.rows.length > 0) await client.exec(`VACUUM scheduled_send_files`);
    return r.rows.length;
  } catch {
    return 0;
  }
}

/** WAL segment files in a data directory. `pg_wal` also holds `archive_status/`, which is not one. */
async function walSegments(pgDataDir: string): Promise<number> {
  try {
    return (await readdir(join(pgDataDir, "pg_wal"))).filter((f) => /^[0-9A-F]{24}$/.test(f)).length;
  } catch {
    return 0;
  }
}

/** The write-ahead log's size in bytes — the bound on what a recovery replay costs. */
function walBytes(pgDataDir: string): number {
  try {
    const dir = join(pgDataDir, "pg_wal");
    let total = 0;
    for (const f of readdirSync(dir)) {
      if (/^[0-9A-F]{24}$/.test(f)) total += statSync(join(dir, f)).size;
    }
    return total;
  } catch {
    return 0;
  }
}

/**
 * Which {@link LocalDbOpenPhase} the coming open is, read from the directory before PGlite touches
 * it. A pure look at the filesystem: it starts nothing and holds nothing, so a caller that only
 * wants the answer (a test, a diagnostic) can ask without paying for an open.
 */
export function openPhaseFor(dataDir: string): Exclude<LocalDbOpenPhase, "migrating"> {
  const pgDataDir = join(dataDir, PGDATA_SUBDIR);
  if (!existsSync(join(pgDataDir, "PG_VERSION"))) return "creating_store";
  if (walBytes(pgDataDir) >= REPLAY_PHASE_BYTES) return "replaying_wal";
  return "opening_store";
}

/** The migrator config both paths below take — the mail journal's folder and its pinned table. */
const MAIL_MIGRATION_CONFIG = {
  migrationsFolder: MAIL_JOURNAL.dir,
  migrationsSchema: MAIL_JOURNAL.migrationsSchema,
};

/** First launch only. Run Drizzle beside Postgres so the full journal crosses no thread boundary. */
export function migrateFreshStore(pg: PGlite): Promise<void> {
  return migrate(drizzle(pg), MAIL_MIGRATION_CONFIG);
}

/**
 * The migrator, reachable ONE MIGRATION AT A TIME — `drizzle-orm/pglite/migrator`'s own `migrate`
 * is `dialect.migrate(readMigrationFiles(config), session, config)`, and the pair it reads off the
 * database object is marked `@internal` in the published types rather than absent. Named here, and
 * ABSENCE IS A SUPPORTED STATE: a drizzle upgrade that moves it takes the narration away
 * ({@link applyMigrations} falls back to the whole-pass call), never the boot.
 */
interface StepwiseMigrator {
  dialect?: {
    migrate?: (
      migrations: MigrationMeta[],
      session: unknown,
      config: MigrationConfig,
    ) => Promise<void>;
  };
  session?: unknown;
}

/**
 * The watermark drizzle itself migrates against: the highest `created_at` in the journal's own
 * ledger, or `null` when the table does not exist yet (a first launch). Read with PGlite directly
 * — the same route {@link reclaimBodyBloat} takes — because this runs before anything has the
 * handle and a `select` is not worth a schema import.
 */
async function migratedThrough(client: StoreClient, migrationsSchema: string): Promise<number | null> {
  const present = await client.query<{ present: boolean }>(
    `SELECT to_regclass($1) IS NOT NULL AS present`,
    [`${migrationsSchema}.__drizzle_migrations`],
  );
  if (present.rows[0]?.present !== true) return null;
  // The identifier is this module's own pinned constant (`journal-specs.ts`), never user input.
  const last = await client.query<{ last: string | null }>(
    `SELECT max(created_at)::text AS last FROM "${migrationsSchema}"."__drizzle_migrations"`,
  );
  const raw = last.rows[0]?.last;
  return raw == null ? null : Number(raw);
}

/**
 * Bring the schema up to date, ONE MIGRATION PER TRANSACTION, saying so as it goes.
 *
 * `PgDialect.migrate` wraps the whole pending set in one transaction, so nothing outside it can be
 * told which migration is running or what it cost — and the store behind this spent 3 min 58 s in
 * there behind a motionless sentence. The pending set, the statements and the ledger row stay
 * drizzle's; only the commit boundary moves, so a killed upgrade resumes at the next migration.
 * NOT on a first launch: with nothing in the ledger every migration runs against an empty store
 * and the flushes are pure cost (329 ms whole-pass against 1 465 ms stepwise, measured).
 */
async function applyMigrations(
  db: LocalDb,
  client: StoreClient,
  opts: Pick<OpenLocalDbOptions, "log" | "onPhase" | "slowMigrationFloorMs" | "transition">,
  migrateFresh?: StoreBackend["migrateFresh"],
): Promise<MigrationCensus> {
  const entries = readJournalOf(MAIL_JOURNAL);
  const first = await migratedThrough(client, MAIL_JOURNAL.migrationsSchema);
  const stepwise = db as unknown as StepwiseMigrator;
  const step = stepwise.dialect?.migrate;
  // A STORE THAT 1.0 MADE takes the 2.0 window as one transaction, never entry by entry: its six
  // entries take columns a 1.0 engine reads, and a store stopped between two of them opens on
  // neither release. A store below 1.0.11's head first steps there as it always stepped; at that
  // head `runTransition` applies the window with its record, its refusal and its checks, or
  // changes nothing, and a kill rolls back, so the next open begins it again. A store that never
  // held anything (`first === null`) never comes here: it walks the whole road in the one pass below.
  const crossed = first === null ? null : await throughTheWindow(db, client, entries, first, step, stepwise, opts);
  const through = crossed === null ? null : crossed.through;
  const pending = entries.filter((e) => through === null || e.when > through);
  // What the window took is part of what this open applied: counted with the rest, and its
  // slowest entry may be the open's slowest.
  const before = crossed ?? { through: 0, applied: 0, slowest: null };

  // The ordinary launch (nothing pending), the FIRST launch (nothing recorded — see above) and
  // the launch a drizzle upgrade left us unable to narrate take the SAME call this file always
  // made, including the schema and ledger table an empty pass still creates.
  if (through === null || pending.length === 0 || typeof step !== "function") {
    if (before.applied === 0) opts.onPhase?.("migrating");
    else opts.onPhase?.("migrating", { applied: before.applied, pending: before.applied + pending.length });
    if (through === null && migrateFresh) await migrateFresh();
    else await migrate(db, MAIL_MIGRATION_CONFIG);
    return { pending: before.applied + pending.length, applied: before.applied + pending.length, slowest: before.slowest };
  }

  const metas = new Map(readMigrationFiles(MAIL_MIGRATION_CONFIG).map((m) => [m.folderMillis, m]));
  const floorMs = opts.slowMigrationFloorMs ?? SLOW_MIGRATION_MS;
  let slowest: MigrationCensus["slowest"] = before.slowest;
  let applied = before.applied;
  const owed = before.applied + pending.length;
  for (const entry of pending) {
    const meta = metas.get(entry.when);
    // A journal entry whose file the migrator did not read is not a case to route around: hand
    // the whole pass back to drizzle, which throws the message that names the missing file.
    if (!meta) {
      opts.onPhase?.("migrating");
      await migrate(db, MAIL_MIGRATION_CONFIG);
      return { pending: owed, applied: owed, slowest };
    }
    opts.onPhase?.("migrating", { applied, pending: owed });
    const began = Date.now();
    await step.call(stepwise.dialect, [meta], stepwise.session, MAIL_MIGRATION_CONFIG);
    const ms = Date.now() - began;
    applied += 1;
    if (slowest === null || ms > slowest.ms) slowest = { migration: entry.tag, ms };
    if (ms >= floorMs) {
      opts.log?.("migration_applied", {
        migration: entry.tag,
        totalMs: ms,
        reason: "a schema upgrade a person waited for, named so the next slow launch can be read",
      });
    }
  }
  opts.onPhase?.("migrating", { applied, pending: owed });
  return { pending: owed, applied, slowest };
}

/**
 * Bring a store 1.0 made to the far side of the 2.0 window, and answer the head it then stands at
 * with what that took: how many entries, and the slowest. A store already past the window is
 * answered at once. The count a window shows runs over everything this open owes: each 1.0 entry is
 * one step, the window's six land together, and each entry after the window is a step of the pass
 * that follows.
 */
async function throughTheWindow(
  db: LocalDb,
  client: StoreClient,
  entries: readonly { tag: string; when: number }[],
  through: number,
  step: NonNullable<StepwiseMigrator["dialect"]>["migrate"],
  stepwise: StepwiseMigrator,
  opts: Pick<OpenLocalDbOptions, "log" | "onPhase" | "slowMigrationFloorMs" | "transition">,
): Promise<{ through: number; applied: number; slowest: MigrationCensus["slowest"] }> {
  let state = await transitionState(db, { cloud: false });
  if (state === "moved" || state === "fresh") return { through, applied: 0, slowest: null };
  const floorMs = opts.slowMigrationFloorMs ?? SLOW_MIGRATION_MS;
  const old = entries.filter((e) => e.when > through && e.when <= OLD_HEADS.mail.when);
  // Every entry above the store's head: the road, the window's six, and each entry after the window.
  const owed = entries.filter((e) => e.when > through).length;
  let slowest: MigrationCensus["slowest"] = null;
  let applied = 0;
  const took = (migration: string, ms: number): void => {
    if (slowest === null || ms > slowest.ms) slowest = { migration, ms };
    if (ms >= floorMs) {
      opts.log?.("migration_applied", {
        migration, totalMs: ms,
        reason: "a schema upgrade a person waited for, named so the next slow launch can be read",
      });
    }
  };
  if (state === "below-old-head") {
    // The 1.0 road, one entry per transaction as before. Without the stepwise pair the only other
    // call is the whole pass, which would run the window too: refused, never fallen back to.
    if (typeof step !== "function") {
      throw new TransitionRefused([{ what: "this store is below 1.0.11's head and the engine cannot step it there one entry at a time", n: 1 }]);
    }
    const metas = new Map(readMigrationFiles(MAIL_MIGRATION_CONFIG).map((m) => [m.folderMillis, m]));
    for (const entry of old) {
      const meta = metas.get(entry.when);
      if (!meta) throw new TransitionRefused([{ what: `the journal lists ${entry.tag} and holds no such file`, n: 1 }]);
      opts.onPhase?.("migrating", { applied, pending: owed });
      const began = Date.now();
      try {
        await step.call(stepwise.dialect, [meta], stepwise.session, MAIL_MIGRATION_CONFIG);
      } catch (err) {
        /* A step of the road that fails is an update that did not happen, like the move's own
           failure: never the class a window answers by setting the store aside. The database's
           error is not handed on. */
        if (err instanceof TransitionRefused || err instanceof TransitionFailed) throw err;
        throw new StoreUpdateRefusedError("transition_failed",
          "the mail store was not updated: a step of the earlier version's own update did not complete; the copy taken before it stands");
      }
      applied += 1;
      took(entry.tag, Date.now() - began);
    }
    state = await transitionState(db, { cloud: false });
  }
  if (state !== "at-old-head") {
    throw new TransitionRefused([{ what: typeof state === "object" ? state.refused : `the store is ${state} after walking the 1.0 road`, n: 1 }]);
  }
  await opts.transition?.before?.();
  // The move's own word, in place of the count: one transaction, so there is nothing to count until it commits.
  opts.onPhase?.("updating_store");
  const report = await runTransition({
    kind: "desktop", db,
    openSealed: opts.transition?.openSealed
      ? sealedOpener(opts.transition.openSealed, mailboxCredentialSiteAssociatedData)
      : NOTHING_OPENS,
    log: (e) => { if (e.type === "entry") took(e.name, e.ms); },
  });
  return {
    through: (await migratedThrough(client, MAIL_JOURNAL.migrationsSchema)) ?? report.heads.mail!,
    applied: applied + report.entries.length,
    slowest,
  };
}

/**
 * Checkpoint, because nothing else will while the app is running. PGlite runs Postgres SINGLE-USER
 * standalone — no postmaster, so no checkpointer, bgwriter or autovacuum — and both settings that
 * bound `pg_wal` are instructions TO THE CHECKPOINTER, so with nobody to receive them NO checkpoint
 * is taken for the life of the process and every segment stays (measured: 200 MB of churn left
 * `pg_control_checkpoint()` still naming initdb's redo segment). The boundaries are covered —
 * `close()` runs the shutdown checkpoint, a crash-start the end-of-recovery one — so what remains is
 * the MIDDLE of a run, and a mail app is open for days (an install up for hours held tens of GB of
 * `pg_wal`). So only the interval is added; an explicit `CHECKPOINT` (77 ms/131 MB) never throws.
 */
/**
 * WHICH RUN OF THIS STORE A CLIENT'S CURSOR BELONGS TO — minted at an open that could have lost
 * rows, unchanged across one that could not.
 *
 * The ingest does not wait for the flush, so a kill costs the store its last commits; those rows
 * come back from the mailbox AT THE SAME change-log seqs, and a client parked above that point
 * would never be served them (`sync-cursor-store-generation.test.ts`). A record still `open` is a
 * run that never closed. A FILE, because it is read before the database is; and an unparseable one
 * takes `Date.now()` rather than a count that could re-issue a generation.
 */
function readStoreGeneration(dataDir: string): number {
  const path = join(dataDir, STORE_GENERATION_FILE);
  if (!existsSync(path)) return 1;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    const rec = raw as { generation?: unknown; open?: unknown };
    const gen = typeof rec.generation === "number" && Number.isSafeInteger(rec.generation) && rec.generation >= 1
      ? rec.generation
      : null;
    if (gen === null || typeof rec.open !== "boolean") return Date.now();
    return rec.open ? gen + 1 : gen;
  } catch {
    return Date.now();
  }
}

/** Write the record and make it durable, because it is the only witness of its own run. */
function writeStoreGeneration(dataDir: string, generation: number, open: boolean): void {
  const fd = openSync(join(dataDir, STORE_GENERATION_FILE), "w");
  try {
    writeSync(fd, JSON.stringify({ generation, open }));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Make a directory's entries durable. Windows cannot open a directory for this; it is skipped there.
 * Called on the module's default import, as `store-copies.ts` flushes its folders: a test can then
 * see that a folder was flushed, which no power-cut emulation shows.
 */
function fsyncDir(dir: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, "r");
    fs.fsyncSync(fd);
  } catch {
    /* EISDIR/EPERM on Windows: its rename is durable without it. */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * A NEW STORE'S CLUSTER, made in memory and written out once (`fresh-store.ts`), or by `initdb` on
 * the disk as before when that fails: what the worker wrote is removed first, because `initdb`
 * refuses a directory holding anything. Only an absent or empty `pgdata` is filled here, so the
 * removal can only take files this call wrote.
 */
async function makeFreshStore(pgDataDir: string, log?: Diagnostic): Promise<WebAssembly.Module | undefined> {
  if (existsSync(pgDataDir) && readdirSync(pgDataDir).length > 0) return;
  try {
    return await makeStoreInMemory(pgDataDir);
  } catch (err) {
    rmSync(pgDataDir, { recursive: true, force: true });
    log?.("fresh_store_copy_failed", {
      err,
      reason: "the new local store could not be made in memory, so it is made on this computer's "
        + "disk as before; this first start takes a few seconds longer",
    });
  }
}

function markStoreUnfinished(dataDir: string): void {
  const fd = openSync(join(dataDir, STORE_UNFINISHED_FILE), "w");
  try {
    writeSync(fd, `${new Date().toISOString()}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fsyncDir(dataDir);
}

function markStoreFinished(dataDir: string): void {
  rmSync(join(dataDir, STORE_UNFINISHED_FILE), { force: true });
  fsyncDir(dataDir);
}

/**
 * THE COMPLETION CHECK: did the last start that made this store stop before finishing it? The
 * marker says so, and so does a `pgdata` holding files but no `PG_VERSION` — `initdb` refuses a
 * directory holding anything, and a kill before it wrote the version left one.
 */
export function storeUnfinished(dataDir: string): boolean {
  if (existsSync(join(dataDir, STORE_UNFINISHED_FILE))) return true;
  const pgDataDir = join(dataDir, PGDATA_SUBDIR);
  return existsSync(pgDataDir) && !existsSync(join(pgDataDir, "PG_VERSION"))
    && readdirSync(pgDataDir).length > 0;
}

/**
 * Does a store without the marker hold anything of the person's? Every table and every ledger
 * row commit in the first migration pass, so a store with neither never finished its first start
 * and setting it aside loses nothing. `false` whenever the catalog cannot answer: a store that
 * might hold mail is never moved without the person asking.
 */
async function storeHoldsNothing(client: StoreClient): Promise<boolean> {
  const ledger = `${MAIL_JOURNAL.migrationsSchema}.__drizzle_migrations`;
  try {
    const r = await client.query<{ tables: number; ledger: boolean }>(
      `SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p'))::int AS tables,
              to_regclass($1) IS NOT NULL AS ledger`,
      [ledger],
    );
    const row = r.rows[0];
    if (row === undefined || row.tables > 0) return false;
    if (!row.ledger) return true;
    const n = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${ledger}`);
    return n.rows[0]?.n === 0;
  } catch {
    return false;
  }
}

/** A UTC stamp a file name can carry on every platform: `20260926T101323Z`. */
function setAsideStamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/**
 * Move `pgdata` into `<dataDir>/set-aside-<stamp>/`, kept and never read again by this build. A
 * missing `pgdata` is nothing to move. Throws when the move fails, so the start fails by name
 * rather than building a second store over the first.
 */
function setStoreAside(dataDir: string, kind: "unfinished" | "holds-nothing", log?: Diagnostic): void {
  const pgDataDir = join(dataDir, PGDATA_SUBDIR);
  if (!existsSync(pgDataDir)) return;
  const stamp = setAsideStamp();
  let target = join(dataDir, `${SET_ASIDE_PREFIX}${stamp}`);
  for (let n = 2; existsSync(target); n += 1) target = join(dataDir, `${SET_ASIDE_PREFIX}${stamp}-${n}`);
  mkdirSync(target);
  renameSync(pgDataDir, join(target, PGDATA_SUBDIR));
  fsyncDir(dataDir);
  log?.("store_set_aside", {
    kind,
    reason: "a local store a start never finished making was set aside (kept, not deleted) and "
      + "a new one is made; it held nothing, so the mailbox fills it again",
  });
}

/**
 * WHAT A PAIRED DESKTOP'S MIRROR IS, BESIDE ITS STORE: where it stands in its account's feed, and
 * the marks of a first fill under way. They name points in the store they stand beside, so they
 * are set aside with it, and before it.
 */
const MIRROR_FILES_SET_ASIDE = ["cloud-cursor.json", "cloud-bootstrap-gen.marks"] as const;

/**
 * SET A PAIRED DESKTOP'S 1.0 MIRROR ASIDE WHOLE: `<dataDir>/set-aside-refill-<stamp>/`, private,
 * holding the mirror's place in the feed, its marks and its store, moved in that order. The store
 * goes last, so a kill at any point leaves no new store beside an old place in the feed: the next
 * start finds the store still on the old line and sets aside what is left. The first two moves are
 * flushed before the store's, so a power cut on a disk that keeps no order between renames cannot
 * keep the last and lose them. Kept, never read again, and removed by `store-copies.ts`'s rules.
 * A move that fails puts back what it moved and throws, so the start fails by name rather than
 * filling a second store over the first.
 */
function setMirrorAside(dataDir: string, log?: Diagnostic): void {
  const stamp = setAsideStamp();
  let target = join(dataDir, `${REFILL_SET_ASIDE_PREFIX}${stamp}`);
  for (let n = 2; existsSync(target); n += 1) target = join(dataDir, `${REFILL_SET_ASIDE_PREFIX}${stamp}-${n}`);
  fs.mkdirSync(target, { mode: 0o700 });
  fs.chmodSync(target, 0o700);
  const moved: string[] = [];
  const moveIn = (name: string): void => {
    if (!existsSync(join(dataDir, name))) return;
    fs.renameSync(join(dataDir, name), join(target, name));
    moved.push(name);
  };
  try {
    for (const name of MIRROR_FILES_SET_ASIDE) moveIn(name);
    fsyncDir(target);
    fsyncDir(dataDir);
    moveIn(PGDATA_SUBDIR);
  } catch (err) {
    for (const name of moved.reverse()) {
      try { fs.renameSync(join(target, name), join(dataDir, name)); } catch { /* it stays set aside: no new store is made beside it */ }
    }
    try { fs.rmdirSync(target); } catch { /* it holds what could not be put back */ }
    throw err;
  }
  fsyncDir(target);
  fsyncDir(dataDir);
  log?.("store_set_aside", {
    kind: "old-line",
    reason: "the copy of the account's mail this computer held under the earlier version was set "
      + "aside whole (kept, not deleted) and a new one is filled from its server",
  });
}

/** What the open said when a caller named no way for a store 1.0 made. */
const NO_WAY_NAMED = "a store 1.0 made was opened by a caller that names no way for it to cross to 2.0";

/** A store's files and bytes, read by `lstat`: it holds files and folders, and anything else refuses. */
function measureStore(root: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  const walk = (at: string): void => {
    for (const name of fs.readdirSync(at)) {
      const path = join(at, name);
      const st = fs.lstatSync(path);
      if (st.isDirectory()) walk(path);
      else if (st.isFile()) { bytes += st.size; files += 1; }
      else throw new Error("the store holds an entry that is neither a file nor a folder");
    }
  };
  walk(root);
  return { bytes, files };
}

/** The bytes under a folder, or 0 when it cannot be read: only ever added to the room a removal gives back. */
function bytesUnder(root: string): number {
  try {
    return fs.lstatSync(root).isDirectory() ? measureStore(root).bytes : 0;
  } catch {
    return 0;
  }
}

/** What the disk under `dir` has free, in bytes; `null` when it cannot say. */
function freeBytesAt(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir);
    const free = Number(st.bavail) * Number(st.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
}

/**
 * Copy a store's tree by content: every folder made private, every file copied whole and made
 * private, nothing linked. Hands the loop a turn now and then, so a large store's copy does not
 * hold it for its whole length.
 */
async function copyStoreTree(from: string, to: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const walk = async (src: string, dst: string): Promise<void> => {
    fs.mkdirSync(dst, { mode: 0o700 });
    fs.chmodSync(dst, 0o700);
    for (const name of fs.readdirSync(src)) {
      const a = join(src, name);
      const b = join(dst, name);
      const st = fs.lstatSync(a);
      if (st.isDirectory()) { await walk(a, b); continue; }
      if (!st.isFile()) throw new Error("the store holds an entry that is neither a file nor a folder");
      fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(b, 0o600);
      bytes += fs.lstatSync(b).size;
      files += 1;
      if (files % 64 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  await walk(from, to);
  return { bytes, files };
}

/** One small file of a copy's own, private and on the disk before the name that commits the copy. */
function writeCopyFile(path: string, text: string): void {
  const fd = fs.openSync(path, "w", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** A megabyte count a sentence can carry, rounded up. */
const megabytes = (bytes: number): number => Math.ceil(bytes / (1024 * 1024));

/**
 * THE COPY A DESKTOP TAKES BEFORE ITS STORE IS MOVED TO 2.0: `<dataDir>/store-before-2.0/`, the
 * whole of `pgdata` and nothing beside it. Taken with the store closed, under the data folder's
 * lock. The room is read before anything is written; an older copy, whole or half, is of an
 * earlier attempt and is removed, never reused (nothing on the disk tells a kill from a 1.0
 * session in between). The copy is made under a name that is never a copy, checked against the
 * store by files and bytes, put on the disk, and only then renamed into place: the rename is the
 * commit. `head` is the ledger's head the store stood at, for the copy's own record.
 *
 * Throws {@link StoreUpdateRefusedError}: `store_copy_no_room` with nothing changed, or
 * `store_copy_failed` with the half copy removed.
 */
async function takeStoreCopy(dataDir: string, head: number | null, log?: Diagnostic): Promise<void> {
  const began = Date.now();
  const source = join(dataDir, PGDATA_SUBDIR);
  const partial = join(dataDir, `${STORE_COPY_DIR}${PARTIAL_SUFFIX}`);
  let held: { bytes: number; files: number };
  try {
    held = measureStore(source);
  } catch (err) {
    log?.("store_copy_failed", {
      err, kind: "copy",
      reason: "the mail store could not be read to copy it, so it was not updated; nothing was changed",
    });
    throw new StoreUpdateRefusedError("store_copy_failed",
      "the mail store was not updated: a copy of it could not be made first, and nothing was changed", { cause: err });
  }
  /* An older copy gives its room back before the new one is written, so it counts as room. An
     unreadable figure refuses nothing: a write that runs out below does. */
  const needed = Math.ceil(held.bytes * STORE_COPY_ROOM_FACTOR);
  const free = freeBytesAt(dataDir);
  if (free !== null && free + bytesUnder(join(dataDir, STORE_COPY_DIR)) < needed) {
    log?.("store_copy_failed", {
      kind: "no_room", bytes: needed, remaining: free,
      reason: "this disk has too little room to copy the mail store before updating it, so it was "
        + "not updated; nothing was changed",
    });
    throw new StoreUpdateRefusedError("store_copy_no_room",
      `the mail store was not updated: its update needs ${megabytes(needed)} MB of free space on this disk and `
        + `${megabytes(free)} MB are free; nothing was changed`,
      { neededBytes: needed, freeBytes: free });
  }
  try {
    removeStoreCopy(dataDir);
    fs.mkdirSync(partial, { mode: 0o700 });
    fs.chmodSync(partial, 0o700);
    const copied = await copyStoreTree(source, join(partial, PGDATA_SUBDIR));
    if (copied.files !== held.files || copied.bytes !== held.bytes) {
      throw new Error("the copy does not hold what the store holds");
    }
    await syncStoreTree(join(partial, PGDATA_SUBDIR));
    writeCopyFile(join(partial, "copy.json"), JSON.stringify({
      v: 1, at: new Date().toISOString(), head, bytes: held.bytes, files: held.files,
    }));
    /* A generation of its own, so a copy put back by hand is a run no cursor was ever issued for. */
    writeCopyFile(join(partial, STORE_GENERATION_FILE), JSON.stringify({ generation: Date.now(), open: false }));
    fsyncDir(partial);
    fs.renameSync(partial, join(dataDir, STORE_COPY_DIR));
    fsyncDir(dataDir);
  } catch (err) {
    removeCopyLeftovers(dataDir, log);
    log?.("store_copy_failed", {
      err, kind: "copy",
      reason: "a copy of the mail store could not be made before updating it, so it was not "
        + "updated; what was written of the copy was removed and the store is as it was",
    });
    throw new StoreUpdateRefusedError("store_copy_failed",
      "the mail store was not updated: a copy of it could not be made first, and nothing was changed", { cause: err });
  }
  log?.("store_copied", {
    bytes: held.bytes, count: held.files, totalMs: Date.now() - began,
    reason: "a copy of the mail store as it stood was taken before its update; it is removed once "
      + "the updated store has served every mailbox",
  });
}

/** A refused update as the open throws it: the copy's own refusal, or the move's, under one class. */
function updateRefusal(err: unknown): StoreUpdateRefusedError | null {
  if (err instanceof StoreUpdateRefusedError) return err;
  if (err instanceof TransitionRefused || err instanceof TransitionFailed) {
    return new StoreUpdateRefusedError(err.code, `the mail store was not updated: ${err.message}`, { cause: err });
  }
  return null;
}

/** The generation record's bytes, or `null` when there is none: what a refused update puts back. */
function readGenerationBytes(dataDir: string): Buffer | null {
  try {
    return readFileSync(join(dataDir, STORE_GENERATION_FILE));
  } catch {
    return null;
  }
}

/** Put the generation record back as it read before this open: a refused update changed nothing. */
function restoreGeneration(dataDir: string, before: Buffer | null): void {
  const path = join(dataDir, STORE_GENERATION_FILE);
  try {
    if (before === null) {
      rmSync(path, { force: true });
      return;
    }
    const fd = openSync(path, "w");
    try {
      writeSync(fd, before);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch { /* left saying the run is open: the next start mints a new generation, the safe side */ }
}

/**
 * The log this store has GENERATED since `since`, in bytes, and where that pointer now stands.
 *
 * `pg_current_wal_insert_lsn()` and never `pg_current_wal_lsn()`. The ingest's commits do not wait
 * for the flush ({@link INGEST_SYNCHRONOUS_COMMIT}), so the WRITE pointer sits still inside
 * `wal_buffers` while commit after commit piles up behind it — a gate reading it would see a log
 * that never grows and would never fold, which is the same bug as having no gate. The insert
 * pointer is every record the store has generated, which is what a kill takes. Both values come
 * out of ONE statement so they cannot be read either side of a fold.
 */
async function walGrownSince(client: StoreClient, since: string): Promise<{ grew: number; at: string }> {
  const { rows } = await client.query<{ grew: string; at: string }>(
    "SELECT (pg_current_wal_insert_lsn() - $1::pg_lsn)::bigint::text AS grew, "
    + "pg_current_wal_insert_lsn()::text AS at",
    [since],
  );
  return { grew: Number(rows[0]!.grew), at: rows[0]!.at };
}

/**
 * The checkpoint's line: written when it reclaimed a segment, and whenever it took
 * {@link CHECKPOINT_SLOW_MS} or more whatever it reclaimed — a checkpoint holds the one connection,
 * so one that runs for seconds while somebody reads their mail is a pause.
 */
function noteCheckpoint(
  log: Diagnostic | undefined, kind: "periodic" | "asked" | "fold", dropped: number, totalMs: number,
  slowMs: number, fsyncs: number,
): void {
  if (dropped <= 0 && totalMs < slowMs) return;
  log?.("local_db_checkpointed", {
    kind, dropped, totalMs, fsyncs,
    reason: "a checkpoint that reclaimed log or held the store past the floor; nothing else takes "
      + "one while this process is running",
  });
}

async function checkpointWal(
  client: StoreClient,
  pgDataDir: string,
  log: Diagnostic | undefined,
  stillOpen: () => boolean,
  kind: "periodic" | "asked",
  slowMs: number,
  syncs: () => number,
): Promise<number> {
  const began = Date.now();
  const before = await walSegments(pgDataDir);
  const syncedBefore = syncs();
  try {
    await client.exec("CHECKPOINT;");
  } catch (err) {
    // A tick that fired just before the close is the ordinary way this throws, and a quit is not a
    // failure. `stillOpen` is read AFTER the await, which is the only moment that can tell the two
    // apart — checking before it would report the race as an error on every clean shutdown.
    if (!stillOpen()) return 0;
    // A database that ended said so once (`local_db_fatal`): it is not open and serving.
    if (isStoreAbort(err)) return 0;
    log?.("local_db_checkpoint_failed", {
      err,
      reason: "the write-ahead log could not be checkpointed; the database is open and serving, " +
        "and the next attempt is one interval away",
    });
    return 0;
  }
  const dropped = before - await walSegments(pgDataDir);
  // Not every one: a settled install checkpoints an almost empty log every few minutes, and a line
  // saying so each time is noise around the occasions it is not. See {@link noteCheckpoint}.
  noteCheckpoint(log, kind, dropped, Date.now() - began, slowMs, syncs() - syncedBefore);
  return dropped;
}

/** Is `pid` a live process this user can see? `kill(pid, 0)` is the portable probe. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists and belongs to somebody else — still alive.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Which process, not merely which number — the identity written into the lock file. A pid on its own
 * is not an identity: pids are recycled (the counter wraps, a machine that lost power hands the same
 * numbers out again), so a lock left by a crash names a number some UNRELATED process now uses,
 * `kill(pid, 0)` says "alive", and the engine refuses to open a mailbox it alone owns — permanently,
 * until somebody deletes a file. Every field is OPTIONAL because the platforms disagree: `startTicks`
 * and `bootId` come from `/proc` (Linux-only), and the rule is written so ABSENCE never decides
 * anything — a missing field falls back to the old behaviour and only a POSITIVE mismatch takes a
 * lock away. Getting that backwards opens a second engine on a live PGlite directory, which corrupts it.
 */
interface LockRecord {
  pid: number;
  /**
   * The process's start time in clock ticks since boot, from `/proc/<pid>/stat` field 22.
   *
   * BOOT-RELATIVE and therefore exact: unlike a wall-clock start instant it involves no arithmetic
   * over `os.uptime()`, so two reads of the same live process always agree to the tick. That is
   * what makes it usable as an identity rather than as an estimate.
   */
  startTicks?: number;
  /** `/proc/sys/kernel/random/boot_id` — a fresh UUID for every boot of this machine. */
  bootId?: string;
  /**
   * When this machine booted, in ms since the epoch, derived from `os.uptime()`.
   *
   * The PORTABLE half, and deliberately fuzzy: it drifts by however much the clock is adjusted, so
   * it is compared with a wide tolerance and only ever used to answer "has this machine rebooted
   * since the lock was written", which is the common way a pid gets recycled.
   */
  bootAtMs?: number;
  /**
   * The writer's executable image, normalized by {@link normalizedImage}. An exe cannot change
   * under a live pid, so a LIVE process whose image differs from this is a different process —
   * the one positive identity every platform can answer, where `startTicks` is `/proc`-only.
   */
  exe?: string;
  /**
   * The {@link HOLD_FILE} the writer held while this record stood (macOS and Windows), by device and
   * inode as decimal strings. Written only when the hold proved itself exclusive.
   */
  hold?: HoldId;
  /**
   * Minted per record, so two records that agree on every identity field still differ in BYTES —
   * {@link removeIfUnchanged} compares bytes, and this keeps "same bytes" meaning "same claim".
   */
  nonce?: string;
}

/**
 * One bounded, silent read of a platform tool's answer. `null` is "could not read" and never an
 * error: everything built on it treats absence as I-cannot-tell, which refuses rather than acts.
 */
function probe(cmd: string, args: readonly string[]): string | null {
  try {
    const out = execFileSync(cmd, [...args], {
      encoding: "utf8", timeout: 5_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

/** `reg query`'s answer for Windows' per-boot prefetcher counter → a stable token, or null. */
export function bootIdFromRegQuery(text: string | null): string | null {
  const m = text?.match(/\bBootId\b\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/);
  return m ? `winboot-${Number(m[1])}` : null;
}

/**
 * The OS's per-boot identity, where one exists. Linux mints a kernel UUID, macOS
 * `kern.bootsessionuuid`, and Windows increments a per-boot counter under the prefetcher's
 * registry key. All three are values a clock adjustment cannot move — the property that lets a
 * MISMATCH take a lock away, and exactly what the wall-clock `bootAtMs` lacks. The spawned reads
 * are cached (a boot id cannot change under a live process); Linux's stays a plain file read.
 */
let spawnedBootId: string | null | undefined;
function osBootId(): string | undefined {
  if (process.platform === "linux") {
    try {
      const raw = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return raw === "" ? undefined : raw;
    } catch {
      return undefined;
    }
  }
  if (spawnedBootId === undefined) {
    if (process.platform === "darwin") {
      spawnedBootId = probe("sysctl", ["-n", "kern.bootsessionuuid"]);
    } else if (process.platform === "win32") {
      spawnedBootId = bootIdFromRegQuery(probe("reg", [
        "query",
        "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters",
        "/v", "BootId",
      ]));
    } else {
      spawnedBootId = null;
    }
  }
  return spawnedBootId ?? undefined;
}

/** This machine's boot, as the two mechanisms see it. `bootAtMs` is read fresh, never cached. */
function bootIdentity(): { bootId?: string; bootAtMs: number } {
  const bootId = osBootId();
  return { ...(bootId === undefined ? {} : { bootId }), bootAtMs: Date.now() - osUptime() * 1000 };
}

/**
 * A live process's start time in clock ticks since boot, or null where it cannot be read.
 *
 * The field is the 22nd of `/proc/<pid>/stat`, and the parse starts AFTER the last `)` rather
 * than splitting the whole line: field 2 is the executable name in parentheses and may itself
 * contain spaces and parentheses, so a naive split puts every later field in the wrong place.
 */
function processStartTicks(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const afterName = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
    // `afterName[0]` is field 3 (state), so field 22 is index 19.
    const ticks = Number.parseInt(afterName[19] ?? "", 10);
    return Number.isInteger(ticks) && ticks >= 0 ? ticks : null;
  } catch {
    return null;
  }
}

/**
 * An executable path reduced to the name two different readers agree on: lower-cased basename,
 * Windows' `.exe` stripped, and the ` (deleted)` marker `/proc/<pid>/exe` grows when the binary
 * is replaced on disk under a live process — without that strip, upgrading Node while an engine
 * runs would read as "a different process" and take a live lock away.
 */
export function normalizedImage(name: string): string {
  const leaf = name.replace(/ \(deleted\)$/, "").split(/[\\/]/).pop() ?? "";
  return leaf.toLowerCase().replace(/\.exe$/, "");
}

/** One `tasklist /FO CSV /NH` row → the image of exactly `pid`, or null on anything else. */
export function imageFromTasklistCsv(text: string | null, pid: number): string | null {
  const m = text?.match(/^"([^"]+)","(\d+)"/m);
  return m && Number(m[2]) === pid ? normalizedImage(m[1]!) : null;
}

/** How much of an executable's name macOS keeps as the process's name (`MAXCOMLEN`). */
const DARWIN_COMM_MAX = 16;

/**
 * WHAT is running as `pid`, not merely whether something is — the live half of {@link LockRecord.exe}.
 * Linux answers from `/proc` (the exe link, then argv[0] where the link is another user's);
 * Windows and macOS ask their own process tools, only ever on the contested path. `null` is
 * "cannot read", which decides nothing.
 */
export function processImageOf(pid: number): string | null {
  if (process.platform === "linux") {
    try {
      return normalizedImage(readlinkSync(`/proc/${pid}/exe`));
    } catch {
      /* another user's process hides its exe link; argv[0] below is world-readable */
    }
    try {
      const argv0 = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0] ?? "";
      return argv0 === "" ? null : normalizedImage(argv0);
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    /* `ucomm`: the name the kernel set at exec. `comm` is argv[0], which a process rewrites with
       its title (vitest's workers do), and a reading the holder can rewrite is never evidence
       that takes a lock. */
    const name = probe("ps", ["-p", String(pid), "-o", "ucomm="]);
    return name === null ? null : normalizedImage(name);
  }
  if (process.platform === "win32") {
    return imageFromTasklistCsv(probe("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]), pid);
  }
  return null;
}

/**
 * Could this image be a mail engine at all? The engine is always the vendored Node runtime — the
 * desktop shell's rule is "the program is the runtime and the engine is its argument", on every
 * platform — so an image naming neither node nor ohmail is positively not one. Deliberately a
 * CLASS test and not an equality: it must stay true for every spelling the runtime ships under.
 */
function couldBeAnEngine(image: string): boolean {
  return image.includes("node") || image.includes("ohmail");
}

/**
 * Does `rec` describe THE PROCESS that is currently running as `rec.pid`?
 *
 * Answers `true` whenever it cannot tell, which is the whole design: `false` takes a lock away
 * from a running engine, so it is returned only on evidence.
 */
function lockStillOurs(rec: LockRecord, nowBoot: { bootId?: string; bootAtMs: number }): boolean {
  /* A different boot id is evidence. A different wall clock is not. `bootId` is a fresh UUID per
   * boot from the kernel: if it differs the machine rebooted and whatever holds this pid is not the
   * writer — safe to act on. `bootAtMs` is `Date.now() - os.uptime()`, and releasing the lock when it
   * moved by ten minutes was WRONG in the one direction that corrupts: the value moves with every
   * clock adjustment (NTP step, dead RTC, a resuming VM, a user correcting the date), and on a host
   * with no `/proc` it was the ONLY test — so a clock correction let the next launch unlink a live
   * lock and open a second PGlite on the directory. With only `bootAtMs`, the answer is I CANNOT TELL
   * and the launcher refuses; it is kept in the record as a diagnostic, not evidence to act on. */
  if (rec.bootId !== undefined && nowBoot.bootId !== undefined && rec.bootId !== nowBoot.bootId) {
    return false;
  }
  // SAME BOOT (or we could not tell): the pid can still have been recycled within it.
  if (rec.startTicks !== undefined) {
    const live = processStartTicks(rec.pid);
    if (live !== null && live !== rec.startTicks) return false;
  }
  /* WHAT holds the number, not merely that something does. Two positive arms: a live image that
   * differs from the recorded one is a different process (an exe cannot change under a pid), and
   * a live image that could not be an engine at all frees even a LEGACY record, which carries no
   * identity fields — after a power loss the crashed engine's number usually lands on some system
   * process, and "cannot tell" there refused every later launch of the only app that can fix it.
   * Both arms act only on a POSITIVE reading; an unreadable image decides nothing. */
  const image = processImageOf(rec.pid);
  if (image !== null) {
    if (rec.exe !== undefined && image !== recordedImage(rec.exe)) return false;
    if (!couldBeAnEngine(image)) return false;
  }
  return true;
}

/** A recorded image as this platform's reader can spell it: macOS keeps its first 16 characters. */
function recordedImage(exe: string): string {
  return process.platform === "darwin" ? exe.slice(0, DARWIN_COMM_MAX) : exe;
}

/** The identity of THIS process, as it goes into the file, with the hold it has where it has one. */
function selfLockRecord(hold: Hold | null): LockRecord {
  const boot = bootIdentity();
  const ticks = processStartTicks(process.pid);
  return {
    pid: process.pid,
    ...(ticks === null ? {} : { startTicks: ticks }),
    ...boot,
    exe: normalizedImage(process.execPath),
    ...(hold === null ? {} : { hold: hold.id }),
    nonce: randomUUID(),
  };
}

/** A hold's identity as a record spells it: two decimal strings, or nothing. */
function isHoldId(v: unknown): v is HoldId {
  const h = v as Partial<Record<keyof HoldId, unknown>> | null;
  return typeof h === "object" && h !== null
    && typeof h.dev === "string" && /^\d{1,40}$/.test(h.dev)
    && typeof h.ino === "string" && /^\d{1,40}$/.test(h.ino);
}

/**
 * Parse a lock file's contents. Understands the JSON record and the BARE PID this file used to
 * write, because an install updating in place finds the old spelling and a lock that failed to
 * parse would be treated as stale — which is the one direction that must never happen by
 * accident.
 */
function parseLockRecord(raw: string): LockRecord | null {
  const text = raw.trim();
  if (text === "") return null;
  if (text.startsWith("{")) {
    try {
      const o = JSON.parse(text) as Partial<LockRecord>;
      if (!Number.isInteger(o.pid) || (o.pid as number) <= 0) return null;
      return {
        pid: o.pid as number,
        ...(Number.isInteger(o.startTicks) ? { startTicks: o.startTicks as number } : {}),
        ...(typeof o.bootId === "string" && o.bootId ? { bootId: o.bootId } : {}),
        ...(Number.isFinite(o.bootAtMs) ? { bootAtMs: o.bootAtMs as number } : {}),
        ...(typeof o.exe === "string" && o.exe ? { exe: o.exe } : {}),
        ...(isHoldId(o.hold) ? { hold: { dev: o.hold.dev, ino: o.hold.ino } } : {}),
        ...(typeof o.nonce === "string" && o.nonce ? { nonce: o.nonce } : {}),
      };
    } catch {
      return null;
    }
  }
  const pid = Number.parseInt(text, 10);
  // THE LEGACY SPELLING — a bare pid and nothing else. It carries no identity, so `lockStillOurs`
  // will answer "cannot tell" for it and the behaviour is exactly what it was before this record
  // existed. A lock written by an older build is not a lock this build may steal on a guess.
  return Number.isInteger(pid) && pid > 0 ? { pid } : null;
}

/** A lock file's bytes together with the inode they came from — see {@link removeIfUnchanged}. */
interface HeldLock {
  raw: string;
  dev: bigint;
  ino: bigint;
  /**
   * When these bytes were last written, read through the SAME descriptor they came from — so the
   * age and the content describe one file. Only {@link EMPTY_LOCK_STALE_AFTER_MS} reads it, by the
   * age's SIZE: a file dated a window or more ahead predates a clock stepped back, and is residue.
   */
  mtimeMs: number;
}

/**
 * Read the lock file THROUGH ONE DESCRIPTOR, so the bytes and the inode describe the same file.
 * `null` when there is nothing there to read.
 *
 * Reading the path and then stat-ing the path is two resolutions of one name, which is the defect
 * this exists to avoid: between them the name can come to mean a different file entirely.
 */
function readLockFile(path: string): HeldLock | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const st = fstatSync(fd, { bigint: true });
    return {
      raw: readFileSync(fd, "utf8").trim(), dev: st.dev, ino: st.ino, mtimeMs: Number(st.mtimeMs),
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * ── COMPARE AND DELETE, NEVER DELETE ─────────────────────────────────────────────────────────
 *
 * Remove the lock only while the path still names the FILE THAT WAS JUDGED, and say whether it
 * did. Judging a lock stale takes a signal, a `/proc` read and a boot-id read, and the unlink used
 * to name the path rather than that file: a launcher that judged in that window went on to delete
 * the lock a second launcher had already replaced it with, after which both held the directory.
 *
 * Identity is the inode AND the bytes: the inode alone would admit a record rewritten in place,
 * and the bytes alone would admit a new file that happens to say the same thing. The residual
 * window is the two adjacent syscalls below, which is as narrow as this gets without `unlinkat`.
 */
function removeIfUnchanged(path: string, judged: HeldLock): boolean {
  const now = readLockFile(path);
  // Already gone — somebody else cleared the same stale lock. Nothing of theirs is at risk.
  if (now === null) return true;
  if (now.dev !== judged.dev || now.ino !== judged.ino || now.raw !== judged.raw) return false;
  rmSync(path, { force: true });
  return true;
}

/**
 * ── THE FILE AND ITS RECORD ARE ONE ACT ──────────────────────────────────────────────────────
 *
 * Create the lock file WITH ITS OWNER ALREADY IN IT, or throw `EEXIST` because somebody holds it.
 * `openSync(path, "wx")` then a write is two steps where the file system offers one: killed
 * between them, a build left an EMPTY lock naming nobody, and the rule below — no record is not
 * evidence a process is gone — refused every later launch. So the record goes to a temp file in
 * the same directory and is `link`ed into place: `link` fails `EEXIST` when the name is taken,
 * and the name appears only once the bytes are behind it.
 */
function claimLockFile(path: string, hold: Hold | null): void {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    const fd = openSync(tmp, "wx");
    try {
      // A TRAILING NEWLINE, as before: `cat`ing this file in a terminal is how somebody debugs it.
      writeSync(fd, `${JSON.stringify(selfLockRecord(hold))}\n`);
      /* ON THE DISK BEFORE THE NAME IS: unsynced, a power cut on ext4 kept the link and lost the
         bytes, and the empty lock refused the next start for a minute. */
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(tmp, path);
  } finally {
    /* The link made the inode reachable under `path`; this only drops the second name. On the
       refused path it drops the only one, so nothing of this attempt survives. */
    rmSync(tmp, { force: true });
  }
}

/** A {@link HOLD_FILE}'s identity: its device and inode, as decimal strings. */
interface HoldId {
  dev: string;
  ino: string;
}

/** The hold this process has: its descriptor, and the file's identity, which goes into the record. */
interface Hold {
  fd: number;
  id: HoldId;
}

/** Windows asks again this often, this far apart, past a handle an indexer or antivirus has open. */
const HOLD_RETRIES = 5;
const HOLD_RETRY_MS = 50;

/**
 * libuv's `UV_FS_O_EXLOCK`, which Node hands to the OS and does not export: `O_EXLOCK` (an flock
 * taken by the open itself) on macOS, sharing mode 0 on Windows. Nothing on Linux.
 */
function exclusiveOpenFlag(): number | null {
  if (process.platform === "darwin") return 0x20;
  if (process.platform === "win32") return 0x10000000;
  return null;
}

/** The answer an exclusive open gets while another descriptor holds the file. */
function holdIsBusy(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return process.platform === "win32" ? code === "EBUSY" : code === "EAGAIN" || code === "EWOULDBLOCK";
}

/**
 * Take {@link HOLD_FILE}, or say it is taken. `"busy"`: another descriptor holds it, so another
 * engine runs on this directory. `null`: no hold here (Linux, or a filesystem or runtime without the
 * lock), and the identity rule decides alone. Every take proves itself: a second exclusive open must
 * be refused, or a flag ignored somewhere would read as "free" for ever.
 */
function takeHold(dataDir: string, log?: Diagnostic): Hold | "busy" | null {
  const exclusive = exclusiveOpenFlag();
  if (exclusive === null) return null;
  const path = join(dataDir, HOLD_FILE);
  // O_NONBLOCK on macOS, or a second engine waits in a synchronous open while the first one runs.
  const flags = fsConstants.O_RDWR | fsConstants.O_CREAT | exclusive
    | (process.platform === "darwin" ? fsConstants.O_NONBLOCK : 0);
  let fd: number | undefined;
  try {
    for (let attempt = 0; fd === undefined; attempt++) {
      try {
        fd = openSync(path, flags, 0o600);
      } catch (err) {
        if (!holdIsBusy(err)) throw err;
        if (process.platform !== "win32" || attempt >= HOLD_RETRIES) return "busy";
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HOLD_RETRY_MS);
      }
    }
    let second: number | undefined;
    try {
      second = openSync(path, flags, 0o600);
    } catch (err) {
      if (!holdIsBusy(err)) throw err;
    }
    if (second !== undefined) {
      closeSync(second);
      throw Object.assign(new Error("a second exclusive open was not refused"), { code: "not-exclusive" });
    }
    const st = fstatSync(fd, { bigint: true });
    return { fd, id: { dev: String(st.dev), ino: String(st.ino) } };
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    log?.("data_dir_hold_skipped", {
      kind: (err as NodeJS.ErrnoException | null)?.code ?? "unknown",
      reason: "the operating-system lock on the data directory could not be taken here, so a lock "
        + "left in it is judged by its writer's identity alone, as before",
    });
    return null;
  }
}

/** The refusal while another engine holds {@link HOLD_FILE}: named from its record, if it has one. */
function heldElsewhere(dataDir: string, path: string): DataDirLockedError {
  const held = readLockFile(path);
  const rec = held === null ? null : parseLockRecord(held.raw);
  return new DataDirLockedError(
    dataDir, rec === null ? "another ohmail engine" : `pid ${rec.pid}`,
    "Quit the other copy of ohmail, or wait for it to finish closing, and open ohmail again.",
  );
}

/**
 * Take an exclusive lock on the data directory, or refuse. {@link claimLockFile} is atomic, and
 * the winner's file names it from the instant it exists. A lock left by a crash names a pid, and
 * a pid that is gone releases it — the alternative means a laptop that lost power cannot open its
 * mail. A pid that is BACK releases it too, the half that was missing: after a reboot the counter
 * starts again and some unrelated process is issued the dead engine's number, so `kill(pid, 0)`
 * answers "alive" for a process that never heard of this mailbox. {@link LockRecord} records
 * WHICH process, and a live pid whose identity does not match the record is taken over.
 *
 * On macOS and Windows the OS decides first ({@link takeHold}): while another engine holds the
 * hold nothing is judged, and a record naming the very hold this process now has was written by
 * an engine the kernel has let go of, whatever its pid names today.
 */
export function lockDataDir(dataDir: string, log?: Diagnostic): () => void {
  const path = join(dataDir, LOCK_FILE);
  const hold = takeHold(dataDir, log);
  if (hold === "busy") throw heldElsewhere(dataDir, path);
  try {
    return claimDataDir(dataDir, path, hold, log);
  } catch (err) {
    if (hold !== null) closeSync(hold.fd);
    throw err;
  }
}

function claimDataDir(dataDir: string, path: string, hold: Hold | null, log?: Diagnostic): () => void {
  /* Three passes, not two: a pass that finds the lock REPLACED underneath it removes nothing and
     spends its turn judging the replacement instead, and the O_EXCL retry after a real removal
     still needs one of its own. */
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      claimLockFile(path, hold);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        /* THE RECORD FIRST: let go of the hold before it, and the next engine could claim in
           between and lose its new record to this removal. The hold file itself stays. */
        try {
          rmSync(path, { force: true });
        } finally {
          if (hold !== null) closeSync(hold.fd);
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const held = readLockFile(path);
      // Gone between the refused create and the read: nothing to judge, race for it again.
      if (held === null) continue;
      const rec = parseLockRecord(held.raw);
      /* ── NO RECORD IS NOT EVIDENCE THAT A PROCESS IS GONE ──────────────────────────────────
       *
       * An EMPTY lock file is the ordinary state of one another launcher is HALFWAY THROUGH
       * TAKING — created `O_EXCL`, record written a statement later — so reading empty as stale
       * deleted a live lock and put two PGlite instances on one directory. Truncated bytes take
       * the same answer, and their refusal names the way out: delete the file if that process is
       * definitely gone. EXCEPT BY AGE: {@link claimLockFile} cannot produce an empty lock, so an
       * EMPTY file older than {@link EMPTY_LOCK_STALE_AFTER_MS} is a pre-fix crash residue, not a
       * launch in progress — replaced once, then raced for. Unreadable BYTES are not this shape.
       */
      if (rec === null) {
        /* A residue dated a window or more AHEAD was written before the clock stepped back; a
           launch mid-creation is dated now. Read as old, or the refusal lasts as long as the step. */
        const emptyAgeMs = Date.now() - held.mtimeMs;
        if (held.raw === "" && Math.abs(emptyAgeMs) >= EMPTY_LOCK_STALE_AFTER_MS) {
          // Removed only while the path still names THE FILE THAT WAS JUDGED, on the stale
          // record's rule below; either way the next pass judges whatever it then finds.
          removeIfUnchanged(path, held);
          continue;
        }
        if (held.raw === "") {
          throw new DataDirLockedError(
            dataDir, "a launch that is still taking it",
            `The lock is ${path}. Wait a minute and open ohmail again.`,
          );
        }
        throw new DataDirLockedError(dataDir, "a lock file this build cannot read");
      }
      /* THE HOLD DECIDES FIRST: its writer held this very file while the record stood, and this
         process could take it, so that engine has ended. A record with no hold, or another file's
         (the hold replaced under a writer that may still run), takes the identity rule. */
      const holdReleased = hold !== null && rec.hold !== undefined
        && rec.hold.dev === hold.id.dev && rec.hold.ino === hold.id.ino;
      const holderAlive = !holdReleased && alive(rec.pid);
      if (holderAlive && lockStillOurs(rec, bootIdentity())) {
        throw new DataDirLockedError(dataDir, `pid ${rec.pid}`);
      }
      // Stale (or a recycled pid): clear THE FILE THAT WAS JUDGED and try again, so two processes
      // both finding it stale still resolve to one winner via the O_EXCL race above. One sentence
      // in the log and none for the person — recovering from a crash is the ordinary path.
      if (!removeIfUnchanged(path, held)) continue;
      log?.("data_dir_lock_reclaimed", {
        kind: holdReleased ? "hold-released" : holderAlive ? "owner-replaced" : "owner-gone",
        reason: "a leftover data-directory lock from a crash or power loss belonged to an engine that " +
          "has provably ended; reclaimed, and the start continues",
      });
    }
  }
  throw new DataDirLockedError(dataDir, "another process that keeps re-taking the lock");
}

/** Open the same guarded NodeFS backend in either execution context. */
export async function startLocalStoreBackend(
  pgDataDir: string, wasmModule: WebAssembly.Module | undefined, withoutExtensions: boolean, latch: StoreLatch,
): Promise<StoreBackend & { pg: PGlite }> {
  const storeFs = new LocalStoreFs(pgDataDir);
  const pg = new PGlite({
    dataDir: pgDataDir,
    fs: storeFs,
    wasmModule,
    ...(withoutExtensions ? {} : { extensions: LOCAL_STORE_EXTENSIONS }),
  });
  await pg.waitReady;
  try {
    storeFs.assertSynced();
    guardStoreModule(pg, latch);
  } catch (err) {
    await pg.close().catch(() => undefined);
    throw err;
  }
  let release: (() => void) | undefined;
  return {
    pg,
    synced: storeFs.synced,
    heapBytes: () => storeHeapBytes(pg),
    holdSyncs: async (held) => {
      if (held) release ??= storeFs.holdSyncs();
      else { release?.(); release = undefined; }
    },
  };
}

export function openDesktopLocalDb(dataDir: string, opts: OpenLocalDbOptions = {}): Promise<OpenLocalDb> {
  return openLocalDb(dataDir, { ...opts, workerThread: true });
}

/**
 * Open (creating if needed) the local database at `dataDir` and bring its schema up to date.
 *
 * The returned handle is the PROCESS SINGLETON: the API deps and the sync loop share it. Two
 * PGlite instances on one directory corrupt it even inside one process, and two on one directory
 * across processes is what {@link lockDataDir} refuses.
 */
export async function openLocalDb(dataDir: string, opts: OpenLocalDbOptions = {}): Promise<OpenLocalDb> {
  const log = opts.log;
  /* Refused before the lock is taken: a 0 here was a tight loop, not a setting. */
  const every = positiveInterval("checkpointIntervalMs", opts.checkpointIntervalMs, CHECKPOINT_INTERVAL_MS);
  const flushEvery = positiveInterval("logFlushIntervalMs", opts.logFlushIntervalMs, INGEST_LOG_FLUSH_MS);
  const slowCheckpointMs = opts.slowCheckpointFloorMs ?? CHECKPOINT_SLOW_MS;
  const closeWaitMs = positiveInterval("closeWaitMs", opts.closeWaitMs, STORE_CLOSE_WAIT_MS);
  /* ONE LATCH FOR BOTH DOORS, made before the first start: the end is said once and told to
     `onFatal` at the trap itself. See {@link guardStoreModule}. */
  const latch = storeLatch((fatal) => {
    log?.("local_db_fatal", {
      err: fatal.first,
      reason: "the store's database ended after a failed write: every later statement is refused, "
        + "nothing more is written, and the next start recovers what was committed",
    });
    opts.onFatal?.(fatal);
  });
  mkdirSync(dataDir, { recursive: true });
  const unlock = lockDataDir(dataDir, log);
  try {
    /* THE COPIES BESIDE THE STORE, before anything opens it (`store-copies.ts`): what a kill left
       of one being made or removed, then a removal an earlier run owed; the caller's own step;
       then the copies that have done what they were kept for. */
    removeCopyLeftovers(dataDir, log);
    finishOwedRemoval(dataDir, log);
    opts.underLock?.();
    removeProvenCopies(dataDir, log);
  } catch (err) {
    unlock();
    throw err;
  }
  /* BEFORE `new PGlite`, because the record has to be read before recovery can hide what it is
     about — a store that replays a crash's log looks exactly like one that closed cleanly once
     it is up. Written back `open: true` immediately, so a kill from here on is seen as one. */
  const generationBefore = readGenerationBytes(dataDir);
  let storeGeneration = readStoreGeneration(dataDir);
  writeStoreGeneration(dataDir, storeGeneration, true);
  const pgDataDir = join(dataDir, PGDATA_SUBDIR);
  const way = opts.transition?.way;
  let client: StoreClient;
  /* The instance on the directory right now, so a refused update closes it before it is thrown. */
  let running: StoreClient | null = null;
  /* Whether this open took a copy of the store, and the head the store stood at when it did. */
  let copied = false;
  let copiedThrough: number | null = null;
  let releaseSyncs: (() => Promise<void>) | null = null;
  let stopStoreThread: (() => Promise<void>) | undefined;
  try {
    /* A store the last start never finished is set aside BEFORE anything opens it: PGlite would
       resume its half catalog. See {@link STORE_UNFINISHED_FILE}. */
    if (storeUnfinished(dataDir)) setStoreAside(dataDir, "unfinished", log);
    let fresh = !existsSync(join(pgDataDir, "PG_VERSION"));
    if (fresh) markStoreUnfinished(dataDir);
    // BEFORE `new PGlite`, because the whole point is to name the wait while it is happening —
    // and read from the directory rather than from PGlite, which says nothing until it is done.
    opts.onPhase?.(openPhaseFor(dataDir));
    const tOpen = Date.now();
    /* PGlite's NodeFS with the protocol transport kept in memory and an fsync of its own
       (`pglite-transport.ts`); the log, the relations and the control file are the disk.
       AWAITED HERE ON PURPOSE: `new PGlite()` returns before the WASM, the mount and Postgres'
       startup are done, and without the wait all of it would be attributed to `adoptBaseline`. */
    const startPglite = async (): Promise<StoreBackend> => {
      const wasmModule = fresh ? await makeFreshStore(pgDataDir, log) : undefined;
      /* A cluster on the disk takes the log's method before Postgres reads its settings. */
      if (existsSync(join(pgDataDir, "PG_VERSION"))) await configureStoreLog(pgDataDir);
      const withoutExtensions = opts.withoutSearchExtensions === true;
      const started: StoreBackend = opts.workerThread
        ? await startStoreThread(pgDataDir, wasmModule, withoutExtensions, latch)
        : await startLocalStoreBackend(pgDataDir, wasmModule, withoutExtensions, latch);
      stopStoreThread = started.stop;
      /* A cluster `initdb` made on this very start read none of ours: set it, and start once more. */
      if (await walSyncMethodOf(started.pg) !== WAL_SYNC_METHOD && await configureStoreLog(pgDataDir)) {
        await started.pg.close();
        return startPglite();
      }
      return started;
    };
    let started = await startPglite();
    client = started.pg;
    running = client;
    /* A STORE MADE BEFORE THE MARKER, which a kill inside `initdb` could leave half made with no
       marker to say so. One holding nothing is made again; one holding anything is left alone. */
    if (!fresh && await storeHoldsNothing(client)) {
      await client.close();
      running = null;
      setStoreAside(dataDir, "holds-nothing", log);
      markStoreUnfinished(dataDir);
      fresh = true;
      opts.onPhase?.("creating_store");
      started = await startPglite();
      client = started.pg;
      running = client;
    }
    /* A STORE 1.0 MADE CROSSES TO 2.0 ONLY THE WAY ITS CALLER NAMES. It is on the old line when its
       ledger does not prove a head above 1.0.11's; no ledger over tables counts as the old line,
       the safe side. Named `copy`: the store is closed, a whole copy of it is taken, and it is
       started again, the same close and start the holds-nothing branch makes. No way named: the
       open refuses here, with the store closed and nothing changed. */
    if (!fresh) {
      const through = await migratedThrough(client, MAIL_JOURNAL.migrationsSchema);
      if (through === null || through <= OLD_HEADS.mail.when) {
        // Said before the store is closed: from here until the store is started again, a quit loses nothing.
        if (way === "copy") opts.onPhase?.("copying_store");
        await client.close();
        running = null;
        if (way === undefined) throw new TransitionRefused([{ what: NO_WAY_NAMED, n: 1 }]);
        if (way === "set-aside") {
          /* A NEW STORE IS A NEW RUN, said durably before the old one moves: no cursor a client
             holds for the mirror being set aside is ever admitted by the store filled after it. */
          storeGeneration += 1;
          writeStoreGeneration(dataDir, storeGeneration, true);
          fsyncDir(dataDir);
          setMirrorAside(dataDir, log);
          markStoreUnfinished(dataDir);
          fresh = true;
          opts.onPhase?.("creating_store");
        } else {
          await takeStoreCopy(dataDir, through, log);
          copied = true;
          copiedThrough = through;
          opts.onPhase?.("opening_store");
        }
        started = await startPglite();
        client = started.pg;
        running = client;
      }
    }
    /* THE GATE. Whatever was decided above, the first statement of the move to 2.0 runs only
       beside a whole copy this open took; then the caller's own question is asked. */
    const besideACopy = async (): Promise<void> => {
      if (way === undefined) throw new TransitionRefused([{ what: NO_WAY_NAMED, n: 1 }]);
      if (way === "set-aside") throw new TransitionRefused([{ what: "a store that is set aside, never moved, reached the move to 2.0", n: 1 }]);
      if (!copied || !storeCopyStands(dataDir)) {
        throw new TransitionRefused([{ what: "no whole copy of the store stands beside it", n: 1 }]);
      }
      await opts.transition?.before?.();
    };
    /* BEFORE ANY OTHER WRITE: what every durability claim in this file rests on, the method read
       back and then one commit's record seen reaching the disk. See {@link WAL_SYNC_METHOD}. */
    await assertWalSyncMethod(client);
    await noteLogSettings(client, log);
    await assertCommitSynced(client, started.synced);
    const synced = started.synced;
    const syncs = (): number => synced.files + synced.directories;
    /* A STORE THIS START IS MAKING SYNCS ONCE, in `syncStoreTree` below: its marker stands until
       then, so a cut before it sets the store aside, and the schema pass's own syncs (241, one
       device flush each) bought nothing. After the commit proof, which a hold would refuse;
       released before the tree sync, never later. */
    if (fresh) {
      await started.holdSyncs(true);
      releaseSyncs = () => started.holdSyncs(false);
    }
    /**
     * THE FAIR SHARE, IN FRONT OF THE HANDLE AND BEFORE ANYTHING ELSE HOLDS IT.
     *
     * Here and not at each caller: drizzle, the compaction pass and the checkpointer are all handed
     * this same object, so a wrapper any of them could be given instead would leave that one
     * outside the scheduler with nothing to say so. See `store-lanes.ts` for what it schedules and
     * why FIFO is the defect.
     */
    const lanes = createStoreScheduler();
    /* FIRST, beneath the relaxed commits and the scheduler, so both still wrap the whole statement
       and every transaction's `query` is the planned one. See `pglite-plans.ts`. */
    keepIngestPlans(client);
    /* BEFORE the scheduler, so an admission still wraps a whole transaction rather than sitting
       inside one. See {@link relaxIngestCommits}: the migrator below runs outside every lane and
       therefore keeps the default, which is what a schema change and its journal row need. */
    let closed = false;
    const flush = createLogFlush(client, flushEvery, log, () => !closed);
    const relaxed = relaxIngestCommits(client, flush.noteRelaxed);
    const scheduled = scheduleStoreLanes(client, lanes);
    /* OUTERMOST, so a call waiting for its lane is already admitted. See {@link installCloseDoor}. */
    const door = installCloseDoor(client, log);
    assertOneStoreClient(client, {
      "relaxed commits": relaxed, scheduler: scheduled, "log flush": flush.client, "close door": door.client,
    });
    const pgliteOpenMs = Date.now() - tOpen;
    // Drizzle's driver uses query and transaction, both supplied by the PGlite protocol client.
    const db = brandDialect(drizzle(client as PGlite, { schema: mailSchema }), "pg");
    // ONE JOURNAL, and the loop is gone with the second one: a `for` over a one-element list is
    // an invitation to put the other element back. `adoptBaseline` still runs — it is a no-op on
    // a brand-new local database (the `fresh` cell of its truth table), and a code path only
    // production takes is a code path nothing checks.
    const tAdopt = Date.now();
    await adoptBaseline(db, MAIL_JOURNAL);
    const adoptBaselineMs = Date.now() - tAdopt;
    const tMigrate = Date.now();
    // The phase — and, per migration, how far it has got — is announced from inside, because only
    // there is the pending set known. See {@link applyMigrations}.
    const migrations = await applyMigrations(db, client, {
      ...opts, transition: { ...opts.transition, before: besideACopy },
    }, fresh ? started.migrateFresh : undefined);
    await validateCalendarSessionScope(db);
    // AFTER the pass, exactly as the server runner orders it: a journal entry that exists
    // twice (an original plus its reissue) owes the original's bookkeeping row wherever only
    // the reissue could run — a local mirror that migrated in the skip window is that
    // population too, and the journal README names the local engine as a first-class consumer.
    // A no-op everywhere else (`REISSUED_ORIGINALS`, packages/db/src/baseline.ts).
    await adoptReissuedOriginals(db, MAIL_JOURNAL);
    const migrateMs = Date.now() - tMigrate;
    await releaseSyncs?.();
    releaseSyncs = null;
    /* LAST OF WHAT A FIRST START MAKES: the schema has committed, and everything after this is
       redone by every open. Nothing of the person's is in the store before this line, and the
       catalog is synced first, so a cleared marker never stands over files still in the cache. */
    const tTreeSync = Date.now();
    if (fresh) { await syncStoreTree(pgDataDir); markStoreFinished(dataDir); }
    // At least 1 on the start that made the store, so the boot line tells it from a reopen.
    const treeSyncMs = fresh ? Math.max(1, Date.now() - tTreeSync) : 0;
    /* THE STORE'S MARK, OUTERMOST — above the close door, so a call it refuses is the store's — and
       after the migrator, whose refusal names its own statement. See {@link markStoreStatements}. */
    const statementMark = markStoreStatements(client, latch);
    assertOneStoreClient(client, { "statement mark": statementMark.client });
    // AFTER the migrator (the table must exist on a first launch) and BEFORE serving: a rewrite
    // holds an exclusive lock, and the one place that lock collides with nothing is here, where
    // no reader has the handle yet. See {@link reclaimBodyBloat} for the measured pathology and
    // the gate that keeps a healthy launch's cost at one catalog read.
    const tCompact = Date.now();
    await reclaimBodyBloat(client, log, opts.onPhase);
    await reclaimOwedCopySpace(client);
    await sweepScheduledFilesAtOpen(client);
    const compactMs = Date.now() - tCompact;
    // AFTER the migrator (the indexed tables must exist) and BEFORE serving, like the compaction.
    const tSearch = Date.now();
    if (!opts.withoutSearchExtensions) await setUpLocalSearch(db, log);
    const searchSetupMs = Date.now() - tSearch;
    await client.exec(`SET gin_pending_list_limit = ${GIN_PENDING_LIST_KB}`);
    /* The flush's one row, beside the journal rather than in it (see {@link LOG_FLUSH_TABLE}). */
    await client.exec(`CREATE TABLE IF NOT EXISTS ${LOG_FLUSH_TABLE} `
      + "(id smallint PRIMARY KEY CHECK (id = 1), flushed_at timestamptz NOT NULL)");
    /**
     * The insert pointer as the last fold left it, or `null` for "unknown" — which is what an
     * unreadable pointer leaves behind, and {@link foldIfLogGrew} FOLDS on it rather than skipping.
     * Every checkpoint this handle takes resets it, the periodic one included, so the window is
     * measured from the last fold of any kind and not from the last gated one.
     */
    let logMark: LogMark = { folded: null };
    /* ONE CHECKPOINT AT A TIME: the periodic tick, the drain's and the fold's queue on one chain,
       so none lands inside another and each fold's gate reads the mark the one before it left. */
    let checkpointing: Promise<unknown> = Promise.resolve();
    /* A checkpoint holds the store connection, so give foreground statements a chance to run
       first. Commits are on disk through the log already; a later checkpoint leaves more to replay. */
    const gate = opts.upkeepGate ?? { quietMs: WINDOW_QUIET_MS, deferMaxMs: UPKEEP_DEFER_MAX_MS };
    /* `onWait` is told, here in the chain, when the entry cannot start at once: behind another, or at
       its gate with the window busy. The drain is released on it and the work stays queued. */
    let queued = 0;
    const oneAtATime = <T>(fn: () => Promise<T>, onWait?: () => void): Promise<T> => {
      const due = performance.now() + gate.deferMaxMs;
      if (queued > 0) onWait?.();
      queued++;
      const run = checkpointing.then(() => {
        if (!windowIsQuiet(gate.quietMs)) onWait?.();
        return untilWindowQuiet(gate.quietMs, Math.max(0, due - performance.now()));
      }).then(fn).finally(() => { queued--; });
      checkpointing = run.catch(() => undefined);
      return run;
    };
    const takeCheckpoint = async (kind: "periodic" | "asked"): Promise<number> => {
      if (closed) return 0;
      const dropped = await checkpointWal(client, pgDataDir, log, () => !closed, kind, slowCheckpointMs, syncs);
      // Every checkpoint resets the window, the periodic one included, so the next gate measures
      // from the last fold of ANY kind rather than from the last gated one.
      const at = closed ? null : await walGrownSince(client, "0/0").then((r) => r.at).catch(() => null);
      logMark = { folded: at };
      return dropped;
    };
    /* One that has not started takes every later ask: their writes are behind it when it starts. */
    let waiting: Promise<number> | null = null;
    const gatedCheckpoint = (kind: "periodic" | "asked", onWait?: () => void): Promise<number> => {
      if (waiting !== null) {
        onWait?.();
        return waiting;
      }
      const behind = queued > 0 || !windowIsQuiet(gate.quietMs);
      const run = oneAtATime(() => { waiting = null; return takeCheckpoint(kind); }, onWait);
      if (behind) waiting = run;
      return run;
    };
    const checkpoint = (onWait?: () => void): Promise<number> => gatedCheckpoint("asked", onWait);
    const bounds: LogBounds = {
      foldBytes: opts.ingestFoldWalBytes ?? INGEST_FOLD_WAL_BYTES,
    };
    /**
     * THE GATE IS THE DIALECT'S, THE SEGMENT CENSUS IS THIS MODULE'S. `foldLog` decides whether
     * the log has earned a fold and issues it in the store's own spelling — so the phone's SQLite
     * is bounded by the same number of bytes rather than by nothing — and the reclaimed-segment
     * count stays here, where the data directory is. An unreadable mark folds rather than
     * skipping, which is the safe side of a question about what a crash would replay.
     */
    const foldIfLogGrew = (onWait?: () => void): Promise<StoreFold> => oneAtATime(async (): Promise<StoreFold> => {
      if (closed) return { folded: false, grewBytes: 0, dropped: 0 };
      const before = await walSegments(pgDataDir);
      const syncedBefore = syncs();
      const began = Date.now();
      const out = await dialect(db).foldLog(db, bounds, logMark)
        .catch(() => ({ folded: false as const, grewBytes: null, mark: { folded: null } }));
      logMark = out.mark;
      if (!out.folded) return { folded: false, grewBytes: out.grewBytes, dropped: 0 };
      const dropped = before - await walSegments(pgDataDir);
      noteCheckpoint(log, "fold", dropped, Date.now() - began, slowCheckpointMs, syncs() - syncedBefore);
      return { folded: true, grewBytes: out.grewBytes, dropped };
    }, onWait);
    /* WHERE THE WINDOW STARTS — the pointer as the open leaves it, so the first drain's gate
       measures the mail that drain took and not the migrator and compaction behind it. */
    const opened = await walGrownSince(client, "0/0").then((r) => r.at).catch(() => null);
    logMark = { folded: opened };

    /* The checkpointer this database does not otherwise have. `unref` so it can never be the reason
       a process stays alive, and a fresh timer per tick rather than `setInterval` so a slow
       checkpoint cannot have a second one queued behind it. */
    let tick: ReturnType<typeof setTimeout> | null = null;
    let closing: Promise<StoreCloseReport> | null = null;
    const schedule = (): void => {
      if (closed) return;
      tick = setTimeout(() => {
        void gatedCheckpoint("periodic").finally(schedule);
      }, every);
      tick.unref?.();
    };
    schedule();
    /* THE STATISTICS LOOK IS MAINTENANCE, so it waits for the reader's first page: it counts every
       row of four tables (17.5 s on one measured launch) and nothing before that page needs it. */
    const cancelStatistics = afterFirstPage(() => {
      if (!closed) void analyzeNeverAnalyzed(client).then(() => (closed ? false : analyzeSearchIfStale(client)));
    });
    /* THE COPY BESIDE THIS STORE, UNTIL IT IS DONE WITH. One still standing after the open's own
       removals is kept until every mailbox this store holds a login for has had a cycle served in
       this run: the store is asked, so a mailbox that has not attached yet still counts. */
    let copyKept = storeCopyStands(dataDir);
    const servedThisRun = new Set<string>();
    const copySettled = async (mailboxId: string): Promise<void> => {
      if (!copyKept || closed || servedThisRun.has(mailboxId)) return;
      servedThisRun.add(mailboxId);
      try {
        const held = await client.query<{ id: string }>("SELECT DISTINCT mailbox_id::text AS id FROM mailbox_credentials");
        if (!copyKept || !held.rows.every((row) => servedThisRun.has(row.id))) return;
        copyKept = false;
        markProven(dataDir, "copy");
      } catch { /* the store is closing: the copy keeps its place, and the next run asks again */ }
    };

    const terminate = async (): Promise<void> => {
      try {
        /* A store whose database ended has nothing to shut down, and is never recorded as closed:
           the next launch mints a new generation and replays the log. */
        if (latch.refusal() !== null) return;
        // Postgres takes its own shutdown checkpoint here, which is why there is not one of ours.
        await client.close();
        /* AND ONLY THEN is the run recorded as closed — after the shutdown checkpoint, so the
           record cannot say "nothing was lost" about a store that was still flushing. A throw
           above leaves it `open: true` and the next launch mints a new generation, which is the
           safe side of a question about somebody's mail. */
        writeStoreGeneration(dataDir, storeGeneration, false);
      } finally {
        await stopStoreThread?.();
        unlock();
      }
    };

    return {
      db,
      holdsDataDirLock: true,
      dataDir,
      pgDataDir,
      timings: { pgliteOpenMs, adoptBaselineMs, migrateMs, treeSyncMs, compactMs, searchSetupMs },
      migrations,
      checkpoint,
      foldIfLogGrew,
      storeWrites: statementMark.storeWrites,
      storeGeneration,
      storeBytes: started.heapBytes,
      storeSyncs: () => ({ ...synced }),
      laneCensus: () => lanes.census(),
      analyzeSearchIfStale: () => (closed ? Promise.resolve(false) : analyzeSearchIfStale(client)),
      analyzeKnownSetIfNever: () => (closed ? Promise.resolve("pending" as const) : analyzeKnownSetIfNever(client)),
      copySettled,
      /* ONE CLOSE, SHARED BY EVERY CALLER: refuse new calls, wait for the admitted ones, and only then
         Terminate. The checkpoint chain needs no wait of its own: every statement a checkpoint or fold
         sends is admitted by the door, and one sent after the shut is refused unrun. At the bound it
         throws and terminates nothing (the store stays recorded open, so the next launch replays its
         log); a later call waits again. */
      close: ((closeOpts?: StoreCloseOptions): Promise<StoreCloseReport> => {
        closing ??= (async (): Promise<StoreCloseReport> => {
          closed = true;
          cancelStatistics();
          if (tick) clearTimeout(tick);
          tick = null;
          flush.stop();
          door.shut();
          const began = Date.now();
          if (!(await door.quiet(closeOpts?.waitMs ?? closeWaitMs))) {
            const err = new StoreCloseTimeoutError(door.pending(), Date.now() - began);
            log?.("local_db_close_failed", { err, reason: err.message });
            throw err;
          }
          const waitedMs = Date.now() - began;
          await terminate();
          return { waitedMs, terminateMs: Date.now() - began - waitedMs };
        })().catch((err: unknown) => {
          if (err instanceof StoreCloseTimeoutError) closing = null;
          throw err;
        });
        return closing;
      }) as OpenLocalDb["close"],
    };
  } catch (err) {
    await releaseSyncs?.().catch(() => undefined);
    /* A REFUSED UPDATE LEAVES A CLOSED STORE THAT IS WHAT IT WAS, its generation record included,
       so the release that made it opens it again. Any other failure is the store's own. */
    const refused = updateRefusal(err);
    if (refused !== null) {
      const stillOpen: StoreClient | null = running;
      /* THE COPY THIS OPEN TOOK GOES AGAIN WHEN NOTHING OF THE UPDATE WAS APPLIED. A person whose
         update is refused can only go back to the release that made the store, and that release
         never names the copy: its sign-out and its removal of a mailbox would leave every letter
         and the sealed passwords behind. So it goes, but only a copy that holds nothing the store
         does not: taken at 1.0.11's head, the move refused or rolled back, and the store, asked
         once more before it is closed, still at that head. A road that stopped part-way, a head
         that reads otherwise or cannot be read: the copy may be the only good store, and it stays. */
      const untouched = copied && copiedThrough === OLD_HEADS.mail.when
        && (refused.code === "transition_refused" || refused.code === "transition_failed")
        && stillOpen !== null
        && await migratedThrough(stillOpen, MAIL_JOURNAL.migrationsSchema).then((head) => head === OLD_HEADS.mail.when, () => false);
      const closedCleanly = stillOpen === null ? true : await stillOpen.close().then(() => true, () => false);
      if (closedCleanly) {
        restoreGeneration(dataDir, generationBefore);
        // Renamed out of its name, the data folder flushed, deleted, flushed again (`store-copies.ts`).
        if (untouched) {
          try {
            removeStoreCopy(dataDir);
          } catch (err) {
            // Never in silence: the copy stays beside a store the release that made it opens again.
            log?.("store_copy_failed", {
              err, kind: "removal",
              reason: "the copy of the mail store taken before this refused update could not be removed; "
                + "the next start of this version removes it before it takes its own",
            });
          }
        }
      }
      unlock();
      throw refused;
    }
    await stopStoreThread?.();
    unlock();
    throw new LocalStoreOpenError(err);
  }
}
