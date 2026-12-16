import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import postgres from "postgres";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { accounts, mailboxes, mailboxCredentials, messageBodies, messages, messageStates } from "@trafficflow/db";
import { makeDb } from "@trafficflow/db/cloud";
import { createLogger, StaticKeyProvider } from "@trafficflow/core";
import { loadEnabledMailboxes, accountInShard } from "../src/mailboxes.js";
import { acquireLeaderLock, LEADER_LOCK_KEY, leaderLockKeyFor } from "../src/leader-lock.js";
import { startWorker } from "../src/index.js";
import { runWorkerSupervised } from "../src/supervisor.js";
import { runBubbleUpCron } from "../src/bubble-up-cron.js";
import { runReconcileCron } from "../src/reconcile-cron.js";
import type { WorkerConfig } from "../src/config.js";
import { workerDatabase } from "./_worker-db.js";
import { fakePlane } from "./_account-fixture.js";
import { prepareIsolatedDb, truncateAll, ISOLATED_DB_RESET_BUDGET_MS } from "./_isolateddb.js";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";

type Db = ReturnType<typeof makeDb>;

const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 7));
let DB = "";

async function hashOf(accountId: string): Promise<number> {
  const sql = postgres(DB, { max: 1 });
  try {
    const rows = await sql<{ h: number }[]>`SELECT hashtext(${accountId}::text) AS h`;
    return Number(rows[0]!.h);
  } finally { await sql.end({ timeout: 5 }); }
}

/** An account id whose `hashtext` has a chosen sign AND parity — the exact shape that bites. */
async function accountWithHash(want: (h: number) => boolean): Promise<string> {
  for (let i = 0; i < 400; i++) {
    const id = randomUUID();
    if (want(await hashOf(id))) return id;
  }
  throw new Error("could not find an account id with the required hashtext shape");
}

async function seedMailbox(db: Db, accountId: string): Promise<string> {
  const [row] = await db.insert(mailboxes)
    .values({ accountId, provider: "imap", address: `${randomUUID()}@trafficflow.test` }).returning();
  const enc = await KP.encrypt("pw");
  await db.insert(mailboxCredentials).values({
    mailboxId: row!.id, accountId: row!.accountId, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
    meta: { host: "fake.invalid", port: 1143, secure: false, user: "u" },
  });
  return row!.id;
}

/** A message with a DUE `bubbled_up` state — the row a bubble-up pass flips. */
async function seedDueBubbleUp(db: Db, accountId: string, mailboxId: string): Promise<string> {
  const dedup = `mid:${randomUUID()}`;
  const [m] = await db.insert(messages).values({
    accountId, mailboxId, messageIdHeader: dedup, bodyHash: randomUUID(), dedupKey: dedup,
    subject: "later", fromAddress: "a@ex.example", nativeLocator: { folder: "INBOX", ref: "1:1" },
  }).returning();
  const [st] = await db.insert(messageStates).values({
    accountId, messageId: m!.id, state: "bubbled_up", bubbleUpAt: new Date("2020-01-01T00:00:00Z"),
  }).returning();
  return st!.id;
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms: number, label: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`timed out after ${ms}ms waiting for ${label}`);
}

function cfgFor(fleet: FakeAdapterFleet, extra: Partial<WorkerConfig>): WorkerConfig {
  return {
    databaseUrl: DB, keyProvider: KP, pollIntervalMs: 250, sentDomain: "trafficflow.test",
    rosterIntervalMs: 400, lockHeartbeatMs: 60_000, mailboxRetryMs: 500,
    healthPort: 0, standbyRetryMs: 400, adapterFactory: fleet.factory,
    ...extra,
  };
}

describe("shard seam", () => {
  const managed = workerDatabase("worker_shard");
  beforeAll(async () => { DB = await prepareIsolatedDb("trafficflow_worker_shard"); }, 60000);
  beforeEach(async () => { await truncateAll(DB); }, ISOLATED_DB_RESET_BUDGET_MS);

  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) { try { await c(); } catch { /* ignore */ } }
  }, ISOLATED_DB_RESET_BUDGET_MS);

  it("records the width of an already-running two-shard installation", async () => {
    const db = makeDb(DB);
    const one = await seedMailbox(db, await accountWithHash((h) => h % 2 === 0));
    const two = await seedMailbox(db, await accountWithHash((h) => h % 2 !== 0));
    const shardZero = postgres(DB, { max: 1 });
    const shardOne = postgres(DB, { max: 1 });
    const migration = readFileSync(new URL(
      "../../../packages/db/drizzle-cloud/0108_worker_topology.sql", import.meta.url,
    ), "utf8");
    try {
      await shardZero`select pg_advisory_lock(${leaderLockKeyFor(0)})`;
      await shardZero`insert into worker_heartbeats (shard_index, instance_id, shards)
        values (0, 'fixture-zero', 2)`;
      await shardZero`delete from worker_topology`;
      await expect(shardZero.unsafe(migration)).rejects.toThrow(/Cannot verify worker topology/);
      expect(await shardZero`select shards from worker_topology`).toHaveLength(0);

      await shardOne`select pg_advisory_lock(${leaderLockKeyFor(1)})`;
      await shardOne`insert into worker_heartbeats (shard_index, instance_id, shards)
        values (1, 'fixture-one', 2)`;
      expect((await shardZero`select initialize_worker_topology(1) as width`)[0]?.width).toBeNull();
      await shardZero.unsafe(migration);
      expect((await shardZero`select shards from worker_topology`)[0]?.shards).toBe(2);
      expect((await shardZero`select initialize_worker_topology(2) as width`)[0]?.width).toBe(2);
    } finally {
      await shardZero.end({ timeout: 5 });
      await shardOne.end({ timeout: 5 });
    }
    const fleets = [new FakeAdapterFleet(), new FakeAdapterFleet()];
    for (const [shardIndex, fleet] of fleets.entries()) {
      const worker = await startWorker(cfgFor(fleet, { shards: 2, shardIndex, pollIntervalMs: 60_000 }));
      closers.push(() => worker.stop());
    }
    expect(fleets.map((fleet) => [fleet.openFor(one), fleet.openFor(two)])).toEqual([[1, 0], [0, 1]]);
  });

  it("preserves a stopped legacy roster's width with or without an explicit width", async () => {
    const db = makeDb(DB);
    await seedMailbox(db, randomUUID());
    await db.execute(sql`insert into worker_heartbeats (shard_index, instance_id, shards, leader)
      values (0, 'fixture-zero', 2, false), (1, 'fixture-one', 2, false)`);
    await db.execute(sql`delete from worker_topology`);
    expect((await db.execute<{ width: number }>(sql`select initialize_worker_topology(1) as width`))[0]?.width).toBeNull();
    expect((await db.execute<{ width: number }>(sql`select initialize_worker_topology(2) as width`))[0]?.width).toBe(2);
    await db.execute(sql`delete from worker_topology`);
    expect((await db.execute<{ width: number }>(sql`select initialize_worker_topology() as width`))[0]?.width).toBe(2);
  });

  it("refuses a database topology change while there is a mailbox to serve", async () => {
    const db = makeDb(DB);
    await seedMailbox(db, randomUUID());
    const [change] = await db.execute<{ changed: boolean }>(sql`select change_worker_topology(1, 2) as changed`);
    expect(change?.changed).toBe(false);
    expect((await db.execute<{ shards: number }>(sql`select shards from worker_topology`))[0]?.shards).toBe(1);
  });

  it("refuses a second organizer until the old width is drained and the transition commits", async () => {
    const db = makeDb(DB);
    const account = await accountWithHash((h) => Math.abs(h % 2) === 1);
    const mailboxId = await seedMailbox(db, account);
    const one = new FakeAdapterFleet();
    const two = new FakeAdapterFleet();
    const worker = await startWorker(cfgFor(one, { pollIntervalMs: 60_000 }));
    closers.push(() => worker.stop());
    expect(one.openFor(mailboxId)).toBe(1);
    await expect(startWorker(cfgFor(two, { shards: 2, shardIndex: 1 }))).rejects.toThrow(/leader lock/);
    expect(two.created).toBe(0);
    const [busy] = await db.execute<{ changed: boolean }>(sql`select change_worker_topology(1, 2) as changed`);
    expect(busy?.changed).toBe(false);
    await worker.stop();
    expect((await db.execute<{ changed: boolean }>(sql`select change_worker_topology(1, 2) as changed`))[0]?.changed).toBe(false);
    await truncateAll(DB);

    const transition = postgres(DB, { max: 1 });
    try {
      await expect(transition.begin(async (tx) => {
        expect((await tx`select change_worker_topology(1, 2) as changed`)[0]?.changed).toBe(true);
        expect(await acquireLeaderLock(DB, leaderLockKeyFor(1), { shards: 2 })).toBeNull();
        throw new Error("interrupt the transition");
      })).rejects.toThrow("interrupt the transition");
      expect((await transition`select shards from worker_topology`)[0]?.shards).toBe(1);
      expect((await transition`select change_worker_topology(1, 2) as changed`)[0]?.changed).toBe(true);
      await expect(startWorker(cfgFor(one, {}))).rejects.toThrow(/leader lock/);
      expect(one.created).toBe(1);
      const relocated = await seedMailbox(db, account);
      const a = await startWorker(cfgFor(new FakeAdapterFleet(), { shards: 2, shardIndex: 0 }));
      closers.push(() => a.stop());
      const b = await startWorker(cfgFor(two, { shards: 2, shardIndex: 1 }));
      closers.push(() => b.stop());
      expect(two.openFor(relocated)).toBe(1);
      expect(a.stats().mailboxes).toBe(0);
      expect(b.stats().mailboxes).toBe(1);
    } finally { await transition.end(); }
  }, 60_000);

  it("warns at sixty on a managed shard and keeps serving past the former cap", async () => {
    const plane = fakePlane();
    await new Promise<void>((resolve) => plane.server.listen(0, "127.0.0.1", resolve));
    closers.push(plane.close);
    await truncateAll(managed.seed);
    const db = makeDb(managed.seed);
    const account = randomUUID();
    for (let index = 0; index < 59; index++) await seedMailbox(db, account);

    const warnings: Record<string, unknown>[] = [];
    const logger = createLogger({
      service: "worker",
      sink: (line) => {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (entry.event === "mailbox_capacity_target") warnings.push(entry);
      },
    });
    const fleet = new FakeAdapterFleet();
    const worker = await startWorker(
      cfgFor(fleet, {
        databaseUrl: managed.worker,
        entitlements: { url: plane.url(), secret: "fixture".repeat(4) },
        logger,
        rosterIntervalMs: 100,
        pollIntervalMs: 60_000,
      }),
    );
    closers.unshift(() => worker.stop());
    await waitFor(() => worker.stats().mailboxes === 59, 20_000, "the initial roster");
    expect(warnings).toHaveLength(0);

    await seedMailbox(db, account);
    await waitFor(() => worker.stats().mailboxes === 60, 10_000, "the sixtieth mailbox");
    expect(warnings).toMatchObject([
      { level: "warn", shard: 0, selected: 60, limit: 60, reason: "Provision a second worker shard." },
    ]);
    expect(worker.stats().truncated).toBe(0);

    let newest = "";
    for (let index = 0; index < 5; index++) newest = await seedMailbox(db, account);
    await waitFor(() => worker.stats().mailboxes === 65, 10_000, "the full managed roster");
    expect(fleet.openFor(newest)).toBe(1);
    expect(worker.stats().truncated).toBe(0);
    expect(warnings).toHaveLength(1);
  }, 90_000);

  it("allows the managed roster to finish attaching during takeover", async () => {
    const plane = fakePlane();
    await new Promise<void>((resolve) => plane.server.listen(0, "127.0.0.1", resolve));
    closers.push(plane.close);
    await truncateAll(managed.seed);
    const db = makeDb(managed.seed);
    const account = randomUUID();
    const ids = await Promise.all(Array.from({ length: 16 }, () => seedMailbox(db, account)));
    const fleet = new FakeAdapterFleet();
    const adapterFactory: WorkerConfig["adapterFactory"] = (config, context) => {
      const adapter = fleet.factory(config, context);
      return {
        ...adapter,
        async connect() {
          await new Promise((resolve) => setTimeout(resolve, 450));
          await adapter.connect();
        },
      };
    };
    const failures: string[] = [];
    const supervisor = await runWorkerSupervised(
      cfgFor(fleet, {
        databaseUrl: managed.worker,
        entitlements: { url: plane.url(), secret: "fixture".repeat(4) },
        adapterFactory,
        maxMailboxes: 2,
        attachDeadlineMs: 1_000,
        stuckCycleMaxMs: 900,
        pollIntervalMs: 60_000,
      }),
      { onFatal: (error) => failures.push(error instanceof Error ? error.name : "Unknown error") },
    );
    closers.unshift(() => supervisor.stop());
    let led = false;
    void supervisor.whenLeader().then(() => { led = true; }, () => undefined);
    await waitFor(() => led || failures.length > 0, 15_000, "leadership or a startup failure");
    expect(failures).toEqual([]);
    expect(led).toBe(true);
    expect(ids.every((id) => fleet.openFor(id) === 1)).toBe(true);
  }, 35_000);

  it("admits every mailbox once after provisioning a second distinct shard", async () => {
    const db = makeDb(DB);
    const a = await accountWithHash((h) => h % 2 === 0);
    const b = await accountWithHash((h) => Math.abs(h % 2) === 1);
    const seeded: string[] = [];
    for (let i = 0; i < 65; i++) seeded.push(await seedMailbox(db, i < 33 ? a : b));
    const singleFleet = new FakeAdapterFleet();
    const single = await startWorker(cfgFor(singleFleet, { pollIntervalMs: 60_000, rosterIntervalMs: 50 }));
    closers.push(() => single.stop());
    await waitFor(() => single.stats().truncated === 1, 10_000, "the overflow count");
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(singleFleet.openFor(seeded[64]!)).toBe(0);
    }
    expect(singleFleet.created).toBe(64);
    await single.stop();
    expect((await db.execute<{ changed: boolean }>(sql`select change_worker_topology(1, 2) as changed`))[0]?.changed).toBe(false);
    // Exercise the roster at a pre-provisioned width; the resize command refuses a populated store.
    await db.execute(sql`UPDATE worker_topology SET shards = 2`);

    const fleets = [new FakeAdapterFleet(), new FakeAdapterFleet()];
    for (const [shardIndex, fleet] of fleets.entries()) {
      const worker = await startWorker(cfgFor(fleet, { shards: 2, shardIndex, pollIntervalMs: 60_000 }));
      closers.push(() => worker.stop());
      expect(worker.stats().truncated).toBe(0);
    }
    expect(fleets.map((fleet) => fleet.created)).toEqual([33, 32]);
    for (const id of seeded) expect(fleets.reduce((count, fleet) => count + fleet.openFor(id), 0)).toBe(1);
  }, 120_000);

  it("serves accounts whose hashtext is NEGATIVE (not a random-uuid coin flip)", async () => {
    const db = makeDb(DB);
    // `hashtext` is int4 and half its range is negative. For a negative ODD hash, a plain
    // `h % 2` yields -1, which equals NEITHER shardIndex 0 nor 1 — the account is served by
    // NOBODY. Picking such an id deliberately is what makes this assertion bite; 20 random
    // uuids only make it likely.
    const negative = await accountWithHash((h) => h < 0 && h % 2 !== 0);
    const positive = await accountWithHash((h) => h > 0 && h % 2 !== 0);
    const negMb = await seedMailbox(db, negative);
    const posMb = await seedMailbox(db, positive);

    const s0 = await loadEnabledMailboxes(db, { shards: 2, shardIndex: 0 });
    const s1 = await loadEnabledMailboxes(db, { shards: 2, shardIndex: 1 });
    const ids0 = new Set(s0.map((m) => m.mailboxId));
    const ids1 = new Set(s1.map((m) => m.mailboxId));

    // Each of the two lands in EXACTLY one shard — complete and disjoint.
    expect(Number(ids0.has(negMb)) + Number(ids1.has(negMb))).toBe(1);
    expect(Number(ids0.has(posMb)) + Number(ids1.has(posMb))).toBe(1);
    // Normalized modulo: a negative odd hash belongs to shard 1, a positive odd one to shard 1
    // as well only if its own modulo says so — assert against the arithmetic, not a guess.
    const expectShard = (h: number): number => ((h % 2) + 2) % 2;
    expect(ids1.has(negMb)).toBe(expectShard(await hashOf(negative)) === 1);
    expect(ids1.has(posMb)).toBe(expectShard(await hashOf(positive)) === 1);

    // `accountInShard` (the crons' guard) must agree with the roster query exactly.
    expect(await accountInShard(db, negative, { shards: 2, shardIndex: 0 })).toBe(ids0.has(negMb));
    expect(await accountInShard(db, negative, { shards: 2, shardIndex: 1 })).toBe(ids1.has(negMb));
    // shards = 1 ⇒ everything is in shard 0, and the key is the historical one.
    expect(await accountInShard(db, negative, { shards: 1, shardIndex: 0 })).toBe(true);
    expect(leaderLockKeyFor(0)).toBe(LEADER_LOCK_KEY);
    expect(leaderLockKeyFor(1)).toBe(LEADER_LOCK_KEY + 1n);
  }, 60000);

  it("runs TWO shard workers side by side, each serving a disjoint slice", async () => {
    await makeDb(DB).execute(sql`UPDATE worker_topology SET shards = 2`);
    const db = makeDb(DB);
    const byMailbox = new Map<string, string>();          // mailboxId → accountId
    for (let i = 0; i < 12; i++) {
      const accountId = randomUUID();
      byMailbox.set(await seedMailbox(db, accountId), accountId);
    }

    const f0 = new FakeAdapterFleet();
    const f1 = new FakeAdapterFleet();
    // Two REAL instances at once, on DIFFERENT lock keys — this is the seam's actual claim.
    const w0 = await runWorkerSupervised(cfgFor(f0, { shards: 2, shardIndex: 0 }));
    closers.push(() => w0.stop());
    const w1 = await runWorkerSupervised(cfgFor(f1, { shards: 2, shardIndex: 1 }));
    closers.push(() => w1.stop());

    expect(w0.state()).toBe("leader");
    expect(w1.state()).toBe("leader");                    // NOT standby: a different lock key

    const served = (f: FakeAdapterFleet): Set<string> =>
      new Set([...f.open.entries()].filter(([, n]) => n > 0).map(([id]) => id));
    await waitFor(() => served(f0).size + served(f1).size === 12, 15000, "both shards to attach their slice");

    const set0 = served(f0);
    const set1 = served(f1);
    expect(set0.size).toBeGreaterThan(0);
    expect(set1.size).toBeGreaterThan(0);
    expect([...set0].some((id) => set1.has(id))).toBe(false);      // disjoint
    expect(set0.size + set1.size).toBe(12);                        // complete
  }, 60000);

  it("a shard leader's tail tidies its own accounts' gone letters and leaves the other shard's to its leader", async () => {
    await makeDb(DB).execute(sql`UPDATE worker_topology SET shards = 2`);
    const db = makeDb(DB);
    const mine = await accountWithHash((h) => ((h % 2) + 2) % 2 === 0);
    const theirs = await accountWithHash((h) => ((h % 2) + 2) % 2 === 1);
    await db.insert(accounts).values([{ id: mine, name: "shard-0" }, { id: theirs, name: "shard-1" }]);
    /** A letter that left the server and still holds its preview: what the tail's tidy scrubs. */
    const goneLetter = async (accountId: string): Promise<string> => {
      const mailboxId = await seedMailbox(db, accountId);
      const [m] = await db.insert(messages).values({
        accountId, mailboxId, bodyHash: randomUUID(), dedupKey: `gone:${randomUUID()}`, subject: "ledger",
        fromAddress: "a@ex.example", snippet: "a preview left behind", deletedAt: new Date(),
        nativeLocator: { folder: "INBOX", ref: "1:1" },
      }).returning();
      await db.insert(messageBodies).values({ messageId: m!.id, accountId: m!.accountId, text: "", html: null, withheldReason: "expunged" });
      return m!.id;
    };
    const snippetOf = async (id: string): Promise<string | null> =>
      (await db.select({ s: messages.snippet }).from(messages).where(eq(messages.id, id)))[0]!.s;
    const own = await goneLetter(mine);
    const other = await goneLetter(theirs);

    const fleet = new FakeAdapterFleet();
    const w0 = await runWorkerSupervised(cfgFor(fleet, { shards: 2, shardIndex: 0 }));
    closers.push(() => w0.stop());
    await waitFor(async () => (await snippetOf(own)) === "", 30_000, "shard 0's tail to tidy its own gone letter");
    // The tidy visits every account of one tail in turn: a tail that read past its shard reaches the other by now.
    const cycles = fleet.syncs;
    await waitFor(() => fleet.syncs >= cycles + 4, 15_000, "four more cycles");
    expect(await snippetOf(other), "shard 0's tail scrubbed a letter of shard 1").toBe("a preview left behind");
  }, 60000);

  it("scopes the bubble-up backstop to its OWN shard's accounts", async () => {
    await makeDb(DB).execute(sql`UPDATE worker_topology SET shards = 2`);
    const db = makeDb(DB);
    const a = await accountWithHash((h) => ((h % 2) + 2) % 2 === 0);
    const b = await accountWithHash((h) => ((h % 2) + 2) % 2 === 1);
    const stateA = await seedDueBubbleUp(db, a, await seedMailbox(db, a));
    const stateB = await seedDueBubbleUp(db, b, await seedMailbox(db, b));

    // Shard 0's cron takes lock key `LEADER_LOCK_KEY + 0`; shard 1's worker would hold
    // `+ 1`. An unscoped pass would therefore mutate shard 1's rows behind that worker's back.
    const res = await runBubbleUpCron({
      databaseUrl: DB, pollIntervalMs: 1000, sentDomain: "trafficflow.test", shards: 2, shardIndex: 0,
    });
    expect(res.ran).toBe(true);
    expect(res.flipped).toBe(1);

    const [rowA] = await db.select().from(messageStates).where(eq(messageStates.id, stateA));
    const [rowB] = await db.select().from(messageStates).where(eq(messageStates.id, stateB));
    // `resurfaced`, not `none`: a due row's schedule is spent by being flipped, and the state it
    // lands in is what pins it at the top of the Ohbox until it is read. This assertion is about
    // SHARD SCOPING and still is — "flipped" versus "untouched" — but it named the flip's target,
    // and the target changed when resurfacing was introduced. Three other bubble-up tests were
    // updated with it and this one was missed, so it asserted a behaviour the pass no longer has.
    expect(rowA!.state).toBe("resurfaced");               // its own shard: flipped
    expect(rowB!.state).toBe("bubbled_up");               // the OTHER shard: untouched
  }, 60000);

  it("refuses a reconcile sweep of a mailbox outside its shard, or one it does not own", async () => {
    await makeDb(DB).execute(sql`UPDATE worker_topology SET shards = 2`);
    const db = makeDb(DB);
    const owner = await accountWithHash((h) => ((h % 2) + 2) % 2 === 1);   // lives in shard 1
    const mailboxId = await seedMailbox(db, owner);
    const imap = { host: "fake.invalid", port: 1143, secure: false, user: "u", pass: "p" };

    // Shard 0's cron must NOT sweep a shard-1 mailbox: shard 1's worker holds a different
    // lock and believes it is the only writer.
    const wrongShard = await runReconcileCron({
      databaseUrl: DB, accountId: owner, mailboxId, imap,
      pollIntervalMs: 1000, sentDomain: "trafficflow.test", shards: 2, shardIndex: 0,
    });
    expect(wrongShard).toEqual({ ran: false, reason: "other-shard" });

    // A TF_ACCOUNT_ID that does not own TF_MAILBOX_ID is a loud refusal, not a sweep that
    // writes rows under the wrong account.
    await expect(runReconcileCron({
      databaseUrl: DB, accountId: randomUUID(), mailboxId, imap,
      pollIntervalMs: 1000, sentDomain: "trafficflow.test", shards: 2, shardIndex: 1,
    })).rejects.toThrow(/belongs to account/);
  }, 60000);
});
