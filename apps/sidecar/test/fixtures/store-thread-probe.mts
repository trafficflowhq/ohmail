import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isMainThread, Worker, workerData } from "node:worker_threads";
import { sql } from "drizzle-orm";

const directory = isMainThread ? process.argv[2] : workerData?.pgDataDir && dirname(workerData.pgDataDir);
if (directory) {
  const marker = join(directory, "slow-sync");
  const imageMarker = join(directory, "capture-disk");
  const { Disk } = await import("../_cut-disk.js");
  const disk = new Disk(join(directory, "pgdata"));
  disk.install();
  const original = fs.fsyncSync;
  fs.fsyncSync = (fd) => {
    try {
      fs.unlinkSync(marker);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    original(fd);
    if (fs.existsSync(imageMarker)) {
      fs.unlinkSync(imageMarker);
      fs.writeFileSync(join(directory, "disk-image"), disk.image(directory));
    }
  };
  syncBuiltinESMExports();
}

if (isMainThread && process.argv[1]?.endsWith("store-thread-probe.mts")) {
  const { openLocalDb } = await import("../../src/db.js");
  const { nodeLoopDelay } = await import("../../src/loop-delay.js");
  const { inStoreLane } = await import("../../src/store-lanes.js");
  const { readMigrationFiles } = await import("drizzle-orm/migrator");
  const { MAIL_JOURNAL } = await import("@trafficflow/db/journal");
  const dir = directory!;
  const options = { workerThread: true, logFlushIntervalMs: 450 };
  // Count crossings, independent of the speed of the disk and the thread scheduler.
  let migrating = false;
  let crossings = 0;
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, transfer) {
    if (message?.method === "hold" && !message.args[0]) migrating = false;
    if (migrating) crossings++;
    return post.call(this, message, transfer);
  };
  const store = await openLocalDb(dir, {
    ...options,
    onPhase: (phase) => { migrating = phase === "migrating"; },
  }).finally(() => { Worker.prototype.postMessage = post; });
  try {
    const journal = readMigrationFiles({ migrationsFolder: MAIL_JOURNAL.dir });
    const ledger = await store.db.execute(
      "select hash, created_at::text from drizzle_mail.__drizzle_migrations order by id",
    );
    const complete = ledger.rows.length === journal.length && journal.every((entry, i) =>
      entry.hash === ledger.rows[i]?.hash && String(entry.folderMillis) === ledger.rows[i]?.created_at);
    const replay = { crossings, entries: journal.length, complete };
    await store.db.execute("create table thread_probe (n integer)");
    await inStoreLane("ingest", () =>
      store.db.transaction(async (tx) => {
        await tx.execute(sql`insert into thread_probe values (${11})`);
      }),
    );

    const measure = async (run: () => Promise<void>) => {
      const turns = nodeLoopDelay();
      try {
        await wait(30);
        const before = store.storeSyncs()!.ms;
        fs.writeFileSync(join(dir, "slow-sync"), "");
        await run();
        await wait(30);
        return { ...turns.read(), fsyncMs: Math.round(store.storeSyncs()!.ms - before) };
      } finally {
        turns.stop();
      }
    };
    const flush = await measure(async () => {
      for (let i = 0; i < 300 && fs.existsSync(join(dir, "slow-sync")); i++) await wait(10);
      // The marker is consumed when fsync starts. A query beside it waits for the durable flush.
      await store.db.execute("select n from thread_probe");
    });
    const checkpoint = await measure(async () => {
      await store.checkpoint();
    });
    // Make a durable commit after the checkpoint. Reopen only the bytes fsynced by the worker.
    fs.writeFileSync(join(dir, "capture-disk"), "");
    await store.db.execute("insert into thread_probe values (22)");
    const image = fs.readFileSync(join(dir, "disk-image"), "utf8");
    let recovered;
    try {
      const cut = await openLocalDb(image, options);
      try {
        const result = await cut.db.execute("select n from thread_probe order by n");
        recovered = result.rows.map((row) => row.n);
      } finally {
        await cut.close();
      }
    } finally {
      fs.rmSync(image, { recursive: true, force: true });
    }
    process.stdout.write(JSON.stringify({ flush, checkpoint, recovered, replay }));
  } finally {
    await store.close();
  }
}
