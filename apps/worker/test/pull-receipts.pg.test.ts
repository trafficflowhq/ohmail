import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { StaticKeyProvider } from "@trafficflow/core";
import { mailboxCredentials, mailboxes, type Tx } from "@trafficflow/db";
import { makeOwnedDb, readLock, type OwnedDb } from "@trafficflow/db/cloud";
import { MIGRATOR_ROLE, ownServersAvailable, startLockGround, type LockGround } from "@trafficflow/db/testing";
import { apiRoutes, createApp } from "@trafficflow/api";
import { makeDeps, perRequest, req, seedSession } from "../../../packages/api/test/helpers.js";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import { startWorker } from "../src/index.js";
import { bindWorker } from "../src/start/bind.js";
import { acceptPull, type PullState } from "../src/pull-receipts.js";
import { syncKickPass } from "../src/sync-kick.js";

const available = ownServersAvailable("apps/worker/test/pull-receipts.pg.test.ts");

describe.skipIf(!available)("pull receipts under account row security", () => {
  const database = "pull";
  const app = createApp(apiRoutes);
  const now = new Date();
  let session: Awaited<ReturnType<typeof seedSession>>;
  const keyProvider = StaticKeyProvider.fromSecret(Buffer.alloc(32, 57));
  const ids = Array.from({ length: 8 }, () => randomUUID());
  const polling = new Set(ids.slice(5));
  let ground: LockGround;
  let worker: OwnedDb;
  let api: OwnedDb;

  beforeAll(async () => {
    ground = await startLockGround(17, "pull", database);
    await ground.setup(database);
    await ground.makeRoles(database);
    await ground.setup(database, MIGRATOR_ROLE, { lock: "apply" });
    const login = ground.connectAs(database, "ohmail_worker");
    try {
      const lock = await readLock(login, { role: "ohmail_worker" });
      expect(lock.verdict).toBe("locked");
      expect(lock.role.bypass).toBe(false);
    } finally {
      await login.end();
    }
    worker = makeOwnedDb(ground.urlAs(database, "ohmail_worker"), { role: "worker" });
    api = makeOwnedDb(ground.urlAs(database, "ohmail_api"), { role: "api" });
    const fixture = makeOwnedDb(ground.urlAs(database, MIGRATOR_ROLE));
    try {
      session = await seedSession(fixture.db, { now });
      const { accountId } = session;
      for (const id of ids) {
        const host = polling.has(id) ? `mail-${id}.invalid` : "push.invalid";
        await fixture.db.insert(mailboxes).values({
          accountId, id, address: [id, host].join("@"), provider: "imap", status: "connected", organizerRole: "reader",
        });
        const encrypted = await keyProvider.encrypt(randomUUID());
        await fixture.db.insert(mailboxCredentials).values({
          accountId, mailboxId: id, transport: "imap", meta: { host, port: 993, secure: true, user: id },
          secretEnc: encrypted.ciphertext, keyVersion: encrypted.keyVersion,
        });
      }
    } finally {
      await fixture.close();
    }
  }, 90_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await api?.close();
    await worker?.close();
    ground?.stop();
  });

  const pull = async () => {
    const { deps } = await makeDeps(now, {}, { db: api.db });
    const response = await app.handle(req("POST", "/sync/pull", { bearer: session.token }), perRequest({ ...deps, db: api.db }));
    expect(response.status).toBe(202);
    return await response.json() as { requested: number; requestedAt: string };
  };
  const rows = () => worker.db.select({
    id: mailboxes.id, pending: mailboxes.syncRequestedAt, full: mailboxes.lastSyncAt, inbox: mailboxes.inboxCheckedAt,
  }).from(mailboxes).where(eq(mailboxes.accountId, session.accountId));

  it.each(["detached", "closing"])("preserves the request when a mailbox is %s during pickup", async (state) => {
    const binding = bindWorker(worker.db);
    const lost = ids.at(-1)!;
    const connected = new Map<string, PullState>(ids.map((id) => [id, {}]));
    const closing = new Set<string>();
    const checks = new Set<string>();
    expect((await pull()).requested).toBe(ids.length);
    const scan = () => syncKickPass({
      db: worker.db as unknown as Tx, rosterDb: binding.roster,
      forAccount: (id) => binding.forAccount(id).db as unknown as Tx,
      served: () => connected.keys(),
      kick: (id, stamp) => acceptPull(connected.get(id), stamp, closing.has(id), () => checks.add(id)),
    });
    const first = scan();
    if (state === "closing") closing.add(lost);
    else connected.delete(lost);
    const result = await first;
    expect(checks.size).toBe(ids.length - 1);
    expect((await rows()).filter((row) => row.pending).map((row) => row.id)).toEqual([lost]);
    expect(result.cleared).toBe(checks.size);
    closing.clear();
    connected.set(lost, {});
    expect((await scan()).kicked).toEqual([lost]);
    expect(checks).toEqual(new Set(ids));
    expect((await scan()).kicked).toEqual([]);
  });

  it.each(["resume", "retry"])("reports one stalled check until a successful %s", async (mode) => {
    const fleet = new FakeAdapterFleet();
    const slow = ids.at(-1)!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const intervals = vi.spyOn(globalThis, "setInterval");
    const pollIntervalMs = 601_234;
    const running = await startWorker({
      databaseUrl: ground.urlAs(database, "ohmail_worker"), keyProvider, sentDomain: "example.invalid",
      pollIntervalMs, rosterIntervalMs: 600_000, syncKickFloorMs: 100,
      adapterFactory: (config, ctx) => {
        const adapter = fleet.factory(config, ctx);
        if (polling.has(ctx.mailboxId)) {
          const capabilities = adapter.capabilities.bind(adapter);
          adapter.capabilities = async () => ({ ...await capabilities(), idle: false });
          adapter.watch = async () => async () => {};
        }
        return adapter;
      },
    });
    const poll = intervals.mock.calls.find(([, ms]) => ms === pollIntervalMs)?.[0];
    intervals.mockRestore();
    try {
      await expect.poll(() => ids.every((id) => fleet.indicesOf(id, "sync_end").length > 0)
        && !!running.stats().lastCycleAt, { timeout: 20_000 }).toBe(true);
      await expect.poll(async () => (await rows()).filter((row) => row.full).length).toBe(ids.length);
      expect(fleet.signal.size).toBe(ids.length - polling.size);
      fleet.behave(slow, { syncGate: gate });
      const request = await pull();
      expect(request.requested).toBe(ids.length);
      const since = Date.parse(request.requestedAt);
      const checked = async () => (await rows()).filter((row) =>
        [row.full, row.inbox].some((at) => at && at.getTime() >= since)).length;
      await expect.poll(checked, { timeout: 20_000 }).toBe(ids.length - 1);
      await expect.poll(async () => (await rows()).some((row) => row.pending)).toBe(false);
      expect(fleet.syncInFlight).toBe(1);
      const later = (elapsed: number) => {
        const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + elapsed);
        try { return running.stats().pullOverdue; } finally { now.mockRestore(); }
      };
      expect(later(20_000)).toBe(1);
      if (mode === "retry") {
        // Fail the admitted visit, then trigger an ordinary poll without
        // another press. It must settle the original request.
        fleet.behave(slow, { failSync: true });
        const before = running.stats().lastCycleAt;
        release();
        await expect.poll(() => running.stats().lastCycleAt).not.toEqual(before);
        fleet.behave(slow, { failSync: false });
        expect(await checked()).toBe(ids.length - 1);
        expect(typeof poll).toBe("function");
        const after = running.stats().lastCycleAt;
        poll!();
        await expect.poll(() => running.stats().lastCycleAt).not.toEqual(after);
      } else {
        release();
      }
      await expect.poll(checked, { timeout: 10_000 }).toBe(ids.length);
      expect(later(90_000)).toBe(0);
    } finally {
      release();
      await running.stop();
    }
  }, 60_000);
});
