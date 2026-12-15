import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, beforeAll, afterAll, expect, it } from "vitest";
import {
  accounts,
  accountSettings,
  mailboxCredentials,
  mailboxFolders,
  mailboxes,
  type Tx,
} from "@trafficflow/db";
import { makeOwnedDb, writeHeartbeat, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { dbFor, makeMailboxService, userFoldersByIds } from "@trafficflow/services";
import { readUiPreferences } from "@trafficflow/core/ui-preferences";
import { seedMailbox, seedSession, FIXED_NOW } from "../../../packages/api/test/helpers.js";
import { makeSyncWriteFence } from "../src/mailboxes.js";

describe.skipIf(!(await realPgAvailable()))("folder changes under the mailbox fence", () => {
  let worker: OwnedDb, api: OwnedDb;
  const leader = { shardIndex: 487, instanceId: randomUUID() };
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    worker = makeOwnedDb(PG_TEST_URL);
    api = makeOwnedDb(PG_TEST_URL);
    await writeHeartbeat(worker.db as unknown as Tx, {
      ...leader,
      shards: 1,
      mailboxes: 1,
      expected: 1,
      accounts: 1,
      quarantined: 0,
      degraded: false,
      lastCycleAt: null,
      startedAt: new Date(),
    });
  });
  afterAll(async () => {
    await Promise.all([worker?.close(), api?.close()]);
  });

  async function fixture() {
    const db = api.db;
    const { accountId, userId } = await seedSession(db, { now: FIXED_NOW });
    const mailboxId = await seedMailbox(db, { accountId, folders: [{ folder: "Work" }, { folder: "Keep" }] });
    const [mailbox] = await db
      .update(mailboxes)
      .set({ status: "connected", organizerRole: "reader", organizeConsentedAt: null })
      .where(eq(mailboxes.id, mailboxId))
      .returning();
    await db
      .insert(mailboxCredentials)
      .values({ accountId, mailboxId, transport: "imap", secretEnc: "fixture", keyVersion: 1 });
    const rows = await db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, mailboxId));
    const work = rows.find((row) => row.folder === "Work")!.id;
    const keep = rows.find((row) => row.folder === "Keep")!.id;
    const entry = { value: [work, keep], stamp: 1 };
    const uiPreferences = { version: 1, entries: { folderBranches: entry, folderPins: entry } };
    await db
      .insert(accountSettings)
      .values({ accountId, uiPreferences, updatedAt: FIXED_NOW })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { uiPreferences } });
    const check = async (value: string[]) => {
      const [row] = await db.select().from(accountSettings).where(eq(accountSettings.accountId, accountId));
      const entries = readUiPreferences(row!.uiPreferences).entries;
      expect(entries.folderBranches?.value).toEqual(value);
      expect(entries.folderPins?.value).toEqual(value);
    };
    const fence = makeSyncWriteFence(worker.db as never, mailboxId, leader);
    const ctx = {
      db: dbFor(db, accountId),
      accountId,
      userId,
      now: () => FIXED_NOW,
      requestId: randomUUID(),
    };
    return { ctx, accountId, mailboxId, work, keep, check, fence, address: mailbox!.address };
  }

  it("allows concurrent account readers while locking existing settings", async () => {
    const { accountId, fence } = await fixture();
    const verdict = await fence.transaction(async () => {
      await api.db.execute(
        sql`select ${accounts.id} from ${accounts} where ${accounts.id} = ${accountId} for share nowait`,
      );
    }, accountId);
    expect(verdict).toHaveProperty("result");
  });

  it("leaves no settings row when the worker lost leadership", async () => {
    const { accountId, mailboxId } = await fixture();
    await api.db.delete(accountSettings).where(eq(accountSettings.accountId, accountId));
    const stale = makeSyncWriteFence(worker.db as never, mailboxId, { ...leader, instanceId: randomUUID() });
    expect(await stale.transaction(async () => {}, accountId)).toEqual({ fenced: true });
    expect(
      await api.db
        .select({ id: accountSettings.accountId })
        .from(accountSettings)
        .where(eq(accountSettings.accountId, accountId)),
    ).toEqual([]);
  });

  it.each(["delete", "rename", "create", "erase"])("retires pins and open branches on %s", async (kind) => {
    const { accountId, mailboxId, work, keep, check, fence, ctx, address } = await fixture();
    if (kind === "erase") {
      await makeMailboxService({ allowance: async () => {} }).delete(ctx, mailboxId, {
        erase: { confirmAddress: address },
      });
      await check([]);
      return;
    }
    const verdict = await fence.transaction(async (repo) => {
      const op = { id: randomUUID(), accountId, mailboxId };
      if (kind === "delete") await repo.removeFolderRow(accountId, work);
      if (kind === "rename") await repo.applyFolderRename({ ...op, folder: "Keep", toFolder: "Work" });
      if (kind === "create")
        await repo.completeFolderCreate({ ...op, folder: "Work", folderId: work }, "Keep");
    }, accountId);
    expect(verdict).toHaveProperty("result");
    await check([keep]);
  });

  it("keeps delta lookup aligned with the folder snapshot during erasure", async () => {
    const { accountId, mailboxId, work } = await fixture();
    await api.db.update(mailboxes).set({ erasedAt: FIXED_NOW }).where(eq(mailboxes.id, mailboxId));
    expect((await userFoldersByIds(api.db, accountId, [work])).has(work)).toBe(true);
    expect((await userFoldersByIds(api.db, accountId, [work], "preference")).has(work)).toBe(false);
  });

  it.each(["organize", "erase"])(
    "commits cleanup concurrently with %s",
    async (kind) => {
      const { accountId, mailboxId, work, keep, check, fence, ctx, address } = await fixture();
      const svc = makeMailboxService({ allowance: async () => {} });
      let entered!: () => void;
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const cleanup = fence.transaction(async (repo) => {
        entered();
        await expect
          .poll(
            async () => {
              const waiting = await api.db.execute(
                sql`select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and state='active' and cardinality(pg_blocking_pids(pid))>0`,
              );
              return waiting.length;
            },
            { timeout: 5000 },
          )
          .toBeGreaterThan(0);
        await repo.removeFolderRow(accountId, work);
      }, accountId);
      const press = ready.then(async () => {
        if (kind === "erase") await svc.delete(ctx, mailboxId, { erase: { confirmAddress: address } });
        else
          await svc.organizeHere(ctx, mailboxId, {
            intent: "join",
            screening: { dormancyDays: 90, scope: "window" },
          });
      });
      const results = await Promise.allSettled([cleanup, press]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
      await check(kind === "erase" ? [] : [keep]);
    },
    20000,
  );
});
