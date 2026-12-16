import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { btree_gin } from "@electric-sql/pglite/contrib/btree_gin";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { LocalStoreFs } from "./pglite-transport.js";
import type { FreshMigrationJournal, StoreBackend } from "./store-thread.js";

/**
 * THE SERVER'S SEARCH EXTENSIONS, LOADED INTO EVERY LOCAL STORE. PGlite ships both as contrib
 * modules; loaded, `hasTrgm` probes true and the substring and typo arms read the same trigram
 * indexes the server reads. ONE list: the opener and the test template's key read it. A store
 * whose indexes use an operator class from these must be opened with them from then on.
 */
export const LOCAL_STORE_EXTENSIONS = { pg_trgm, btree_gin } as const;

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

/** The store's one latch, read at both its doors: the statement wrapper, and {@link guardStoreModule} beneath. */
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

/**
 * PGlite's WASM heap, read from the runtime rather than inferred from `process.memoryUsage()`.
 *
 * Never throws and never guesses: `Module` is undefined until the WASM is instantiated and a
 * future PGlite may not expose the unsigned byte view at all, and both answer `0` — which reads as "not
 * available" on a log line, where a fabricated number would read as a measurement.
 */
function storeHeapBytes(client: PGlite): number {
  const module = client.Module as unknown as Record<string, { byteLength?: number }> | undefined;
  const heap = module?.["HEAPU" + 8];
  return typeof heap?.byteLength === "number" ? heap.byteLength : 0;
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

/** First launch only. Run Drizzle beside Postgres so the full journal crosses no thread boundary. */
export function migrateFreshStore(pg: PGlite, journal: FreshMigrationJournal): Promise<void> {
  return migrate(drizzle(pg), journal);
}
