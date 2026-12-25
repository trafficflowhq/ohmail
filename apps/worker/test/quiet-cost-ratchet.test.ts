import { MIGRATED_DB_SETUP_BUDGET_MS } from "@trafficflow/db/testing";
import { randomUUID } from "node:crypto";
import { beforeAll, expect, it, vi } from "vitest";
import { StaticKeyProvider, createLogger } from "@trafficflow/core";
import { accounts, mailboxCredentials, mailboxes } from "@trafficflow/db";
import { makeOwnedDb, setStatementSink } from "@trafficflow/db/cloud";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.ts";
import { quietCostPin, quietCostOnPin } from "../../../scripts/perf/quiet-cost-pin.mjs";
import { runThreadBackfill } from "../src/thread-backfill.js";
import { startWorker } from "../src/index.js";
import * as cycles from "../src/start/cycle.js";
import * as screener from "../src/screener-sample.js";
import { loadConfig } from "../src/config.js";
import { meter } from "../src/cost-meter.js";
import { prepareIsolatedDb, truncateAll } from "./_isolateddb.js";

let databaseUrl: string;
beforeAll(async () => {
  databaseUrl = await prepareIsolatedDb("trafficflow_worker_quiet_cost");
}, MIGRATED_DB_SETUP_BUDGET_MS);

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

// Count calls at the fake server boundary, including the lease and profile handles.
function counted<T extends object>(target: T, record: () => void): T {
  return new Proxy(target, {
    get(object, name) {
      const method = Reflect.get(object, name);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        if (name === "leaseIo" || name === "leasePeekIo" || name === "profileIo")
          return counted(method.apply(object, args), record);
        record();
        return method.apply(object, args);
      };
    },
  });
}

async function cycle(accountsCount: number, width: number, control = false, candidate = false) {
  const keyProvider = await seedMailboxes(accountsCount, width);
  const timers = vi.spyOn(globalThis, "setInterval");
  const pollIntervalMs = 600001;
  let walks = 0;
  let drained = 0;
  let statements = 0;
  let commands = 0;
  const fleet = new FakeAdapterFleet();
  const worker = await startWorker({
    databaseUrl,
    keyProvider,
    ...(candidate && { quietTail: "on" as const, quietTurn: "on" as const, quietProfiles: ["dovecot"], quietRandom: () => 0.5 }),
    meter: control ? loadConfig({ DATABASE_URL_SESSION: databaseUrl }).meter : true,
    pollIntervalMs,
    sentDomain: "example.invalid",
    adapterFactory: control
      ? (cfg, ctx) => counted(fleet.factory(cfg, ctx), () => commands++)
      : fleet.factory,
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
    if (control) {
      expect(meter()).toBeUndefined();
      expect(worker.costWindow).toBeUndefined();
      setStatementSink(() => statements++);
    }
    for (let i = 0; i < 5; i++) {
      const slices = drained;
      const before = walks;
      if (!control) meter()!.window();
      statements = 0;
      commands = 0;
      poll();
      await vi.waitFor(() => expect(drained).toBeGreaterThan(slices), { timeout: 10000, interval: 10 });
      await vi.waitFor(() => expect(walks).toBeGreaterThan(before), { timeout: 10000, interval: 10 });
    }
    if (control) {
      // The repairs' question for living mail and the workflows' two reads are each asked once.
      expect({ statements, commands }).toEqual({ statements: 171, commands: 14 });
      return statements;
    }
    const counts = meter()!.window();
    expect(
      counts.reasons["tail.global_maintenance"] ||
        Object.keys(counts.reasons).some((k) => k.startsWith("tail.")),
    ).toBeTruthy();
    return counts.statements;
  } finally {
    if (control) setStatementSink();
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

it("keeps a settled quiet poll at its original cost with the meter unset", async () => {
  await cycle(1, 1, true);
}, 30000);

it("reduces the account term even on a fleet with no eligible IMAP connection", async () => {
  const one = await cycle(1, 1, false, true);
  const two = await cycle(1, 2, false, true);
  const pair = await cycle(2, 1, false, true);
  const mailbox = two - one;
  const account = pair - two;
  expect(account).toBeLessThanOrEqual(quietCostOnPin.account);
  expect(mailbox).toBeLessThanOrEqual(quietCostOnPin.mailbox);
  expect(one - account - mailbox).toBeLessThanOrEqual(quietCostOnPin.shard);
}, 90000);

it("keeps the full visit permit decision when recovery revokes the permit before publication", async () => {
  const keyProvider = await seedMailboxes(1, 1);
  let recovered = false;
  const publish = vi.fn(async () => {});
  const install = cycles.cycleSection;
  const section = vi.spyOn(cycles, "cycleSection").mockImplementationOnce((scope) => {
    install(scope);
    const completed = scope.noteCheckCompleted;
    scope.noteCheckCompleted = (id) => {
      completed(id);
      const rt = scope.runtimes.get(id)!;
      rt.needsRecovery = true;
      scope.markRecovered = async () => {
        rt.leasePermit = Object.create(rt.leasePermit, { revoked: { value: true } });
        rt.profile.onOrganize = publish;
        recovered = true;
      };
    };
  });
  try {
    const worker = await startWorker({
      databaseUrl,
      keyProvider,
      pollIntervalMs: 600000,
      sentDomain: "example.invalid",
      adapterFactory: new FakeAdapterFleet().factory,
      logger: createLogger({ service: "worker", level: "info", sink: () => {} }),
    });
    try {
      await vi.waitFor(() => {
        expect(recovered).toBe(true);
        expect(worker.stats().lastCycleAt).not.toBeNull();
      }, { timeout: 15000 });
      expect(publish).toHaveBeenCalledTimes(1);
    } finally {
      await worker.stop();
    }
  } finally {
    section.mockRestore();
  }
}, 30000);
