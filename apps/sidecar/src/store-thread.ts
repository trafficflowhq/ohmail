import { parentPort, Worker, workerData } from "node:worker_threads";
import { Mutex, PGlite, protocol, type ExecProtocolOptions, type ExecProtocolResult } from "@electric-sql/pglite";
import type { StoreSyncCount } from "./pglite-transport.js";
import type { StoreLatch } from "./store-backend.js";

export type StoreClient = Pick<
  PGlite,
  "query" | "exec" | "transaction" | "close" | "runExclusive" | "execProtocol" |
  "parsers" | "serializers" | "isInTransaction" | "syncToFs" | "_checkReady" | "_runExclusiveTransaction"
>;

/** The mail journal a first launch replays, named by the main thread so the worker loads no schema. */
export interface FreshMigrationJournal { migrationsFolder: string; migrationsSchema: string }

export interface StoreBackend {
  pg: StoreClient;
  synced: StoreSyncCount;
  heapBytes(): number;
  stop?(): Promise<void>;
  migrateFresh?(journal: FreshMigrationJournal): Promise<void>;
  holdSyncs(held: boolean): Promise<void>;
}

type Start = {
  localStoreThread: true;
  pgDataDir: string;
  wasmModule: WebAssembly.Module | undefined;
  withoutSearchExtensions: boolean;
};

type Calls = {
  ready: () => void;
  migrateFresh: (journal: FreshMigrationJournal) => void;
  raw: (message: Uint8Array, syncToFs: boolean) => Uint8Array;
  sync: () => void;
  blob: (blob: Blob | undefined) => void;
  clearBlob: () => void;
  readBlob: () => Blob | undefined;
  hold: (held: boolean) => void;
  close: () => void;
};

type Request = {
  [K in keyof Calls]: { id: number; method: K; args: Parameters<Calls[K]> }
}[keyof Calls];

interface Failure {
  message: string;
  name: string;
  code?: string;
  fatal: boolean;
}

type Reply = {
  id: number;
  synced?: StoreSyncCount;
  heapBytes?: number;
} & ({ value: unknown } | { failure: Failure });

/**
 * PGlite's base class owns parameter codecs, query sequencing and transaction callbacks. The pinned
 * driver exposes it through its class hierarchy. After the first replay only wire messages reach the worker, so
 * Drizzle's parsers and the existing ingest plan cache, lanes and transaction callbacks stay local.
 */
const ProtocolClient = Object.getPrototypeOf(PGlite) as new () => Pick<
  PGlite, "query" | "exec" | "transaction" | "runExclusive" | "parsers" | "serializers" | "_initArrayTypes"
>;

class ThreadedClient extends ProtocolClient implements StoreClient {
  readonly debug = 0;
  readonly synced: StoreSyncCount = { files: 0, directories: 0, ms: 0, maxMs: 0 };
  heapBytes = 0;
  readonly #worker: Worker;
  readonly #latch: StoreLatch;
  readonly #query = new Mutex();
  readonly #transaction = new Mutex();
  readonly #waiting = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>();
  #parser = new protocol.Parser();
  #id = 0;
  #inTransaction = false;
  #closing = false;
  #ready = false;
  #failed: Error | undefined;
  #stop: Promise<number> | undefined;

  constructor(start: Start, latch: StoreLatch) {
    super();
    this.#latch = latch;
    const moduleUrl = new URL(import.meta.url);
    const entry = moduleUrl.pathname.endsWith(".mjs")
      ? moduleUrl
      : new URL(moduleUrl.pathname.endsWith(".ts") ? "./main.ts" : "./main.js", moduleUrl);
    this.#worker = new Worker(entry, { workerData: start, env: {} });
    this.#worker.on("message", (reply: Reply) => this.#receive(reply));
    this.#worker.once("error", (err) => this.#lost(err));
    this.#worker.once("messageerror", (err) => this.#lost(err));
    this.#worker.once("exit", (code) => this.#lost(new Error(`the local store thread exited (${code})`)));
  }

  async start(): Promise<void> {
    await this.#call("ready");
    await this._initArrayTypes();
    this.#ready = true;
  }

  #lost(err: Error): void {
    this.#failed ??= err;
    for (const pending of this.#waiting.values()) pending.reject(err);
    this.#waiting.clear();
    if (this.#ready && !this.#closing) this.#latch.saw(new WebAssembly.RuntimeError(err.message));
  }

  #receive(reply: Reply): void {
    const pending = this.#waiting.get(reply.id);
    if (!pending) return;
    this.#waiting.delete(reply.id);
    if (reply.synced) Object.assign(this.synced, reply.synced);
    if (reply.heapBytes !== undefined) this.heapBytes = reply.heapBytes;
    if ("failure" in reply) {
      const { fatal, name, message, code } = reply.failure;
      const err = fatal
        ? new WebAssembly.RuntimeError(message)
        : Object.assign(new Error(message), { name, ...(code ? { code } : {}) });
      if (fatal) this.#latch.saw(err);
      pending.reject(err);
    } else {
      pending.resolve(reply.value);
    }
  }

  #call<K extends keyof Calls>(method: K, ...args: Parameters<Calls[K]>): Promise<ReturnType<Calls[K]>> {
    const failed = this.#latch.refusal() ?? this.#failed;
    if (failed) return Promise.reject(failed);
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve: (value) => resolve(value as ReturnType<Calls[K]>), reject });
      try {
        this.#worker.postMessage({ id, method, args });
      } catch (err) {
        this.#waiting.delete(id);
        reject(err);
      }
    });
  }

  async _checkReady(): Promise<void> {
    if (this.#closing) throw new Error("the local store thread is closing");
    if (this.#failed) throw this.#failed;
  }

  _runExclusiveQuery<T>(fn: () => Promise<T>): Promise<T> {
    return this.#query.runExclusive(fn);
  }

  _runExclusiveTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.#transaction.runExclusive(fn);
  }

  execProtocolRaw(message: Uint8Array, { syncToFs = true }: ExecProtocolOptions = {}): Promise<Uint8Array> {
    return this.#call("raw", message, syncToFs);
  }

  async execProtocol(message: Uint8Array, options: ExecProtocolOptions = {}): Promise<ExecProtocolResult> {
    const data = await this.execProtocolRaw(message, options);
    const messages: ExecProtocolResult["messages"] = [];
    this.#parser.parse(data, (msg) => {
      if (msg instanceof protocol.messages.DatabaseError) {
        this.#parser = new protocol.Parser();
        if (options.throwOnError !== false) throw msg;
      } else if (msg instanceof protocol.messages.NoticeMessage) {
        options.onNotice?.(msg);
      } else if (msg instanceof protocol.messages.CommandCompleteMessage) {
        if (msg.text === "BEGIN") this.#inTransaction = true;
        if (msg.text === "COMMIT" || msg.text === "ROLLBACK") this.#inTransaction = false;
      }
      messages.push(msg);
    });
    return { data, messages };
  }

  isInTransaction(): boolean {
    return this.#inTransaction;
  }

  syncToFs(): Promise<void> {
    return this.#call("sync");
  }

  _handleBlob(blob?: Blob): Promise<void> {
    return this.#call("blob", blob);
  }

  async _cleanupBlob(): Promise<void> {
    // PGlite's simple query does not await this hook. The next request is ordered behind it.
    await this.#call("clearBlob").catch(() => undefined);
  }

  _getWrittenBlob(): Promise<Blob | undefined> {
    return this.#call("readBlob");
  }

  holdSyncs(held: boolean): Promise<void> {
    return this.#call("hold", held);
  }

  migrateFresh(journal: FreshMigrationJournal): Promise<void> {
    return this.#call("migrateFresh", journal);
  }

  async stop(): Promise<void> {
    this.#closing = true;
    this.#stop ??= this.#worker.terminate();
    await this.#stop;
  }

  async close(): Promise<void> {
    this.#closing = true;
    try {
      await this.#call("close");
    } finally {
      await this.stop();
    }
  }
}

export async function startStoreThread(
  pgDataDir: string, wasmModule: WebAssembly.Module | undefined, withoutSearchExtensions: boolean, latch: StoreLatch,
): Promise<StoreBackend & { stop(): Promise<void> }> {
  const pg = new ThreadedClient({ localStoreThread: true, pgDataDir, wasmModule, withoutSearchExtensions }, latch);
  try {
    await pg.start();
    return {
      pg, synced: pg.synced, heapBytes: () => pg.heapBytes, holdSyncs: (held) => pg.holdSyncs(held),
      migrateFresh: (journal) => pg.migrateFresh(journal), stop: () => pg.stop(),
    };
  } catch (err) {
    await pg.stop();
    throw err;
  }
}

export async function serveStoreThread(): Promise<void> {
  const start = workerData as Start;
  const port = parentPort!;
  const { migrateFreshStore, startLocalStoreBackend, storeLatch } = await import("./store-backend.js");
  const latch = storeLatch();
  let backend: Awaited<ReturnType<typeof startLocalStoreBackend>> | undefined;
  const opening = startLocalStoreBackend(start.pgDataDir, start.wasmModule, start.withoutSearchExtensions, latch)
    .then((opened) => { backend = opened; });
  // The first request reads the open result even if it failed before the request arrived.
  void opening.catch(() => undefined);
  port.on("message", async (request: Request) => {
    const { id, method, args } = request;
    try {
      await opening;
      const { pg, synced, heapBytes, holdSyncs } = backend!;
      let value: unknown;
      let transfer: ArrayBuffer[] = [];
      switch (method) {
        case "ready": break;
        case "migrateFresh": await migrateFreshStore(pg, ...args); break;
        case "raw": {
          const [message, syncToFs] = args;
          // The original view borrows the WASM heap. Transfer a copy of just the reply bytes.
          const data = await pg.execProtocolRaw(message, { syncToFs });
          const bytes = new Uint8Array(data.length);
          bytes.set(data);
          transfer = [bytes.buffer];
          value = bytes;
          break;
        }
        case "sync": await pg.syncToFs(); break;
        case "blob": await pg._handleBlob(...args); break;
        case "clearBlob": await pg._cleanupBlob(); break;
        case "readBlob": value = await pg._getWrittenBlob(); break;
        case "hold": await holdSyncs(...args); break;
        case "close": await pg.close(); break;
      }
      port.postMessage({ id, value, synced, heapBytes: heapBytes() } satisfies Reply, transfer);
    } catch (err) {
      // The waiting caller receives the failure on the same port. Throwing here would
      // strand its request and take down the worker even for recoverable errors.
      const code = (err as NodeJS.ErrnoException | null)?.code;
      const failure: Failure = {
        message: err instanceof Error ? err.message : String(err),
        name: err instanceof Error ? err.name : "Error",
        ...(code ? { code } : {}),
        fatal: latch.refusal() !== null || err instanceof WebAssembly.RuntimeError,
      };
      port.postMessage({ id, failure } satisfies Reply);
    }
  });
}
