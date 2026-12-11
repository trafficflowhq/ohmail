import fs, { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isMainThread, workerData } from "node:worker_threads";
import { PGlite } from "@electric-sql/pglite";

/**
 * A DISK THAT REFUSES THE STORE'S SYNCS, INSIDE A REAL ENGINE: `--import`ed by
 * `store-fatal-ends-the-engine.test.ts` into `src/main.ts` as the shell spawns it. Once the test's
 * trigger file exists it drives the engine's own store: one row acknowledged, then the shape, a
 * commit whose sync fails with an insert queued behind it, or a CHECKPOINT whose first sync fails
 * with an insert and an update admitted inside it. Every answer is appended synchronously, so an
 * engine that ends on the spot loses none of them.
 */

const SHAPE = process.env.STORE_FAULT_SHAPE;
const TRIGGER = process.env.STORE_FAULT_TRIGGER;
const OUT = process.env.STORE_FAULT_OUT;
const DATA_DIR = isMainThread ? process.env.OHMAIL_DATA_DIR
  : workerData?.localStoreThread === true ? dirname(workerData.pgDataDir) : undefined;
const diskMarker = (stage: string): string => join(DATA_DIR!, "fault-sync-" + stage);

interface Store {
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  readonly closed: boolean;
}

const say = (line: string): void => { appendFileSync(OUT!, `${line}\n`); };
const eio = (): Error => Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO", errno: -5, syscall: "fsync" });
const answer = (label: string, pending: Promise<unknown>): void => {
  pending.then(() => say(`ANSWERED ${label}`), (err: unknown) => say(`REFUSED ${label} ${(err as Error)?.name ?? "?"}`));
};

async function drive(store: Store): Promise<void> {
  const acct = String((await store.query("INSERT INTO accounts (name) VALUES ('fault') RETURNING id::text AS id")).rows[0]!.id);
  const rule = (match: string): Promise<unknown> => store.query(
    "INSERT INTO rules (account_id, kind, match, destination) VALUES ($1::uuid, 'sender', $2, 'Archive') RETURNING id",
    [acct, match],
  );
  await rule("kept@rig.invalid");
  say("ANSWERED kept");
  writeFileSync(diskMarker("armed"), "");
  if (SHAPE === "commit") {
    answer("failing commit", rule("failing@rig.invalid"));
    answer("queued insert", rule("queued@rig.invalid"));
    say("ISSUED");
  } else {
    answer("failing checkpoint", store.query("CHECKPOINT"));
    say("ISSUED");
    // Admit these while the checkpoint is waiting in fsync on the store thread.
    while (!existsSync(diskMarker("entered"))) await sleep(10);
    answer("queued insert", rule("queued@rig.invalid"));
    answer("queued update", store.query(
      "UPDATE rules SET destination = 'Moved' WHERE match = $1",
      ["kept@rig.invalid"],
    ));
    say("QUEUED");
  }
  writeFileSync(diskMarker("release"), "");
}

if (!isMainThread && DATA_DIR) {
  const sync = fs.fsyncSync;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  fs.fsyncSync = (fd) => {
    if (!existsSync(diskMarker("armed"))) return sync(fd);
    writeFileSync(diskMarker("entered"), "");
    for (let i = 0; i < 500 && !existsSync(diskMarker("release")); i++) Atomics.wait(wait, 0, 0, 20);
    throw eio();
  };
}

if (isMainThread && SHAPE && TRIGGER && OUT && DATA_DIR) {
  // Observe the engine-side client through the query method it inherits from PGlite's base.
  const seen = new Set<Store>();
  const proto = Object.getPrototypeOf(PGlite).prototype as { query: Store["query"] };
  const query = proto.query;
  proto.query = function (this: Store, ...args: Parameters<Store["query"]>) {
    seen.add(this);
    return query.apply(this, args);
  };
  const poll = setInterval(() => {
    if (!existsSync(TRIGGER)) return;
    clearInterval(poll);
    const store = [...seen].filter((pg) => !pg.closed).at(-1);
    if (store === undefined) { say("NO STORE"); return; }
    drive(store).catch((err: unknown) => say(`SETUP FAILED ${String((err as Error)?.stack ?? err)}`));
  }, 25);
  poll.unref();
}
