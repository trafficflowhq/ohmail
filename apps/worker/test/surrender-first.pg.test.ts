import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { accounts, mailboxCredentials, mailboxes, messages } from "@trafficflow/db";
import { makeDb, workerHeartbeats } from "@trafficflow/db/cloud";
import { readOrganizerStanding } from "../../../packages/db/src/organizer-cycle.js";
import { serviceStatusOf } from "../../../packages/services/src/mailbox-service.js";
import { StaticKeyProvider } from "@trafficflow/core";
import { startWorker } from "../src/index.js";
import type { WorkerConfig } from "../src/config.js";
import { prepareIsolatedDb, truncateAll, ISOLATED_DB_RESET_BUDGET_MS } from "./_isolateddb.js";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";

const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 71));
let DB = "";
type Db = ReturnType<typeof makeDb>;

async function waitFor(condition: () => boolean | Promise<boolean>, ms: number, label: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function seedMailbox(db: Db): Promise<string> {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: "surrender-first" });
  const [mailbox] = await db.insert(mailboxes).values({
    accountId,
    provider: "imap",
    address: `${randomUUID()}@trafficflow.test`,
  }).returning();
  const encrypted = await KP.encrypt("pw");
  await db.insert(mailboxCredentials).values({
    mailboxId: mailbox!.id,
    accountId,
    transport: "imap",
    secretEnc: encrypted.ciphertext,
    keyVersion: encrypted.keyVersion,
    meta: { host: "fake.invalid", port: 1143, secure: false, user: "u" },
  });
  return mailbox!.id;
}

function config(fleet: FakeAdapterFleet): WorkerConfig {
  return {
    databaseUrl: DB,
    keyProvider: KP,
    sentDomain: "trafficflow.test",
    adapterFactory: fleet.factory,
    pollIntervalMs: 60_000,
    rosterIntervalMs: 60_000,
    lockHeartbeatMs: 60_000,
  };
}

describe("worker surrender ordering", () => {
  beforeAll(async () => { DB = await prepareIsolatedDb("trafficflow_worker_surrender_first"); }, 120_000);
  beforeEach(async () => { await truncateAll(DB); }, ISOLATED_DB_RESET_BUDGET_MS);

  const releases: Array<() => void> = [];
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const release of releases.splice(0)) release();
    for (const close of closers.splice(0)) await close().catch(() => undefined);
  }, ISOLATED_DB_RESET_BUDGET_MS);

  it("writes surrender during a slow cycle while the old instance still owns the shard lock", async () => {
    const db = makeDb(DB);
    const fleet = new FakeAdapterFleet();
    const mailboxId = await seedMailbox(db);
    let release!: () => void;
    const cycle = new Promise<void>((resolve) => { release = resolve; });
    releases.push(release);
    fleet.behave(mailboxId, {
      syncGate: cycle,
      deliver: [{ from: "sender@example.test", subject: "during stop", messageId: "during-stop@example.test" }],
    });

    const worker = await startWorker(config(fleet));
    closers.push(() => worker.stop());
    await waitFor(() => fleet.syncInFlight === 1, 30_000, "the slow in-flight cycle");

    const stopping = worker.stop();
    await waitFor(async () => {
      const [heartbeat] = await db.select({
        leader: workerHeartbeats.leader,
        degradedSince: workerHeartbeats.degradedSince,
      }).from(workerHeartbeats)
        .where(eq(workerHeartbeats.shardIndex, 0));
      return heartbeat?.leader === true && heartbeat.degradedSince !== null;
    }, 1_000, "the early surrender heartbeat");

    const standing = await readOrganizerStanding(db, new Date());
    expect(standing.stoppedAt).not.toBeNull();
    const later = new Date(Date.now() + 31 * 60_000);
    expect(serviceStatusOf(await readOrganizerStanding(db, later), later).state).toBe("updating");

    await expect(startWorker(config(new FakeAdapterFleet()))).rejects.toThrow(/another worker holds the leader lock/);

    release();
    await stopping;
    expect(await db.select().from(messages).where(eq(messages.mailboxId, mailboxId))).toHaveLength(1);
    const successor = await startWorker(config(new FakeAdapterFleet()));
    await waitFor(async () => {
      const [claimed] = await db.select({ degraded: workerHeartbeats.degraded, degradedSince: workerHeartbeats.degradedSince })
        .from(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, 0));
      return claimed?.degraded === false && claimed.degradedSince === null;
    }, 5_000, "the successor to clear the stopping marker");
    await successor.stop();
  }, 60_000);
});
