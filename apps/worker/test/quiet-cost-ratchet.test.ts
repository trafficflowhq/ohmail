import { randomUUID } from "node:crypto";
import { beforeAll, expect, it, vi } from "vitest";
import { StaticKeyProvider, createLogger } from "@trafficflow/core";
import { accounts, mailboxCredentials, mailboxes } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.ts";
import { quietCostPin } from "../../../scripts/perf/quiet-cost-pin.mjs";
import { runThreadBackfill } from "../src/thread-backfill.js";
import { startWorker } from "../src/index.js";
import * as screener from "../src/screener-sample.js";
import { meter } from "../src/cost-meter.js";
import { prepareIsolatedDb, truncateAll } from "./_isolateddb.js";

let databaseUrl: string;
beforeAll(async () => {
  databaseUrl = await prepareIsolatedDb("trafficflow_worker_quiet_cost");
});

async function seedMailboxes(accountsCount: number, width: number) {
  await truncateAll(databaseUrl);
  const seed = makeOwnedDb(databaseUrl);
  const keyProvider = StaticKeyProvider.fromSecret(Buffer.alloc(32, 23));
  const secret = await keyProvider.encrypt(randomUUID());
  try {
    for (let i = 0; i < accountsCount; i++) {
      const accountId = randomUUID();
      await seed.db.insert(accounts).values({ id: accountId, name: "fixture" });
      for (let j = 0; j < width; j++) {
        const [box] = await seed.db
          .insert(mailboxes)
          .values({
            accountId,
            provider: "imap",
            address: [randomUUID(), "example.invalid"].join("@"),
            organizerRole: "organizer",
            organizeConsentedAt: new Date(),
          })
          .returning();
        await seed.db.insert(mailboxCredentials).values({
          accountId,
          mailboxId: box!.id,
          transport: "imap",
          secretEnc: secret.ciphertext,
          keyVersion: secret.keyVersion,
          meta: { host: "fake.invalid", port: 1143, secure: false, user: "u" },
        });
      }
    }
  } finally {
    await seed.close();
  }

  return keyProvider;
}

it("charges the scheduled Screener reads to their own task", async () => {
  const keyProvider = await seedMailboxes(1, 1);
  const schedule = vi.spyOn(screener, "scheduleScreenerSample");
  try {
    const worker = await startWorker({
      databaseUrl,
      keyProvider,
      meter: true,
      sentDomain: "example.invalid",
      adapterFactory: new FakeAdapterFleet().factory,
      logger: createLogger({ service: "worker", level: "info", sink: () => {} }),
    });
    try {
      await vi.waitFor(() => expect(worker.stats().accounts).toBe(1), { timeout: 10000 });
      schedule.mock.calls[0]![0]();
      await vi.waitFor(() => expect(worker.stats().screener).toBeDefined(), { timeout: 10000 });
      expect(worker.costWindow!().reasons["screener.sample"]?.select).toBeGreaterThan(0);
    } finally {
      await worker.stop();
    }
  } finally {
    schedule.mockRestore();
  }
}, 30000);

async function cycle(accountsCount: number, width: number) {
  const keyProvider = await seedMailboxes(accountsCount, width);
  const timers = vi.spyOn(globalThis, "setInterval");
  const pollIntervalMs = 600001;
  let walks = 0;
  let drained = 0;
  const worker = await startWorker({
    databaseUrl,
    keyProvider,
    meter: true,
    pollIntervalMs,
    sentDomain: "example.invalid",
    adapterFactory: new FakeAdapterFleet().factory,
    tailTurn: { minTurnMs: 1, turnBudgetMs: 600000 },
    rosterIntervalMs: 600000,
    lockHeartbeatMs: 60000,
    syncKickFloorMs: 600000,
    alertIntervalMs: 600000,
    mailboxRetryMs: 60000,
    maxSyncFailures: 50,
    threadBackfill: async (opts) => {
      const result = await runThreadBackfill(opts);
      drained++;
      return result;
    },
    logger: createLogger({
      service: "worker",
      level: "info",
      sink: (line) => {
        if (JSON.parse(line).event === "cycle_phases") walks++;
      },
    }),
  });
  try {
    const poll = timers.mock.calls.find((call) => call[1] === pollIntervalMs)![0] as () => void;
    await vi.waitFor(() => expect(worker.stats().mailboxes).toBe(accountsCount * width), { timeout: 10000 });
    await vi.waitFor(() => expect(drained).toBeGreaterThan(0), { timeout: 10000 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    for (let i = 0; i < 5; i++) {
      const slices = drained;
      const before = walks;
      meter()!.window();
      poll();
      await vi.waitFor(() => expect(drained).toBeGreaterThan(slices), { timeout: 10000, interval: 10 });
      await vi.waitFor(() => expect(walks).toBeGreaterThan(before), { timeout: 10000, interval: 10 });
    }
    const counts = meter()!.window();
    expect(
      counts.reasons["tail.global_maintenance"] ||
        Object.keys(counts.reasons).some((k) => k.startsWith("tail.")),
    ).toBeTruthy();
    return counts.statements;
  } finally {
    timers.mockRestore();
    await worker.stop();
  }
}

it("bounds the quiet cycle's fixed, per account and per mailbox statements", async () => {
  const one = await cycle(1, 1);
  const two = await cycle(1, 2);
  const pair = await cycle(2, 1);
  const four = await cycle(2, 2);
  const mailbox = two - one;
  const account = pair - two;
  const shard = one - account - mailbox;
  expect(four).toBe(shard + 2 * account + 4 * mailbox);
  expect(shard).toBeLessThanOrEqual(quietCostPin.shard);
  expect(account).toBeLessThanOrEqual(quietCostPin.account);
  expect(mailbox).toBeLessThanOrEqual(quietCostPin.mailbox);
}, 90000);
