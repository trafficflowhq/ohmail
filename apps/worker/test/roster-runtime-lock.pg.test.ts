import { runtimePg } from "../../../test/support/runtime-pg.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { accounts, folderState, mailboxCredentials, mailboxes, messages, type Tx } from "@trafficflow/db";
import type { OwnedDb } from "@trafficflow/db/cloud";
import { ownServersAvailable } from "@trafficflow/db/testing";
import { searchIndexOwedAccounts } from "@trafficflow/core/mail";
import { htmlWordsOwedAccounts } from "@ohmail/organizer/html-words-backfill";
import { senderCheckReentered, senderCheckRetirement } from "@ohmail/organizer/sender-check-backfill";
import { silentLogger } from "@trafficflow/core";
import { syncKickPass } from "../src/sync-kick.js";
import { loadAttachHosts, stampMailboxSyncNow } from "../src/mailboxes.js";
import { bindWorker, type WorkerBinding } from "../src/start/bind.js";

const own = ownServersAvailable("apps/worker/test/roster-runtime-lock.pg.test.ts");

describe.skipIf(!own)("worker scheduling under the forced account lock", () => {
  const worker = runtimePg();
  let migrator: Pick<OwnedDb, "db">;
  let binding: WorkerBinding;

  beforeAll(() => {
    migrator = { db: worker.fixtures };
    binding = bindWorker(worker.db);
  });

  async function mailbox(name: "A" | "B", withMail: boolean) {
    const [{ id: accountId }] = await migrator.db.insert(accounts).values({ name }).returning({ id: accounts.id });
    const [{ id: mailboxId }] = await migrator.db.insert(mailboxes).values({
      accountId, provider: "imap", address: [randomUUID(), "example.invalid"].join("@"),
    }).returning({ id: mailboxes.id });
    const host = `imap-${name.toLowerCase()}.example.invalid`;
    await migrator.db.insert(mailboxCredentials).values({
      accountId, mailboxId, transport: "imap", meta: { host }, secretEnc: "unused", keyVersion: 1,
    });
    if (withMail) {
      const [{ id: messageId }] = await migrator.db.insert(messages).values({
        accountId, mailboxId, dedupKey: randomUUID(), bodyHash: randomUUID(),
      }).returning({ id: messages.id });
      await migrator.db.insert(folderState).values({
        accountId, messageId, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us",
      });
    }
    return { accountId, mailboxId, host };
  }

  const forAccount = (accountId: string): Tx => binding.forAccount(accountId).db as unknown as Tx;

  it("persists completion stamps for two independent accounts", async () => {
    const a = await mailbox("A", false);
    const b = await mailbox("B", false);
    const ids = [a.mailboxId, b.mailboxId];
    for (const { accountId, mailboxId } of [a, b]) {
      await stampMailboxSyncNow(binding.forAccount(accountId).db, [mailboxId], 0);
    }
    const stamps = await migrator.db.select({ at: mailboxes.lastSyncAt }).from(mailboxes).where(inArray(mailboxes.id, ids));
    expect(stamps.filter((row) => row.at !== null)).toHaveLength(2);
  });

  it("reports a denied acknowledgement without interrupting another mailbox or blaming a newer request", async () => {
    const a = await mailbox("A", false);
    const b = await mailbox("B", false);
    const ids = [a.mailboxId, b.mailboxId];
    const stamp = (ids: string[], at: Date) =>
      migrator.db.update(mailboxes).set({ syncRequestedAt: at }).where(inArray(mailboxes.id, ids));
    await stamp(ids, new Date(1));
    const warn = vi.fn();
    const scan = (kick: () => Promise<void>) => syncKickPass({
      db: worker.db as unknown as Tx, rosterDb: binding.roster,
      forAccount: () => forAccount(b.accountId),
      served: () => ids, kick, log: { ...silentLogger, warn },
    });
    expect((await scan(async () => {})).cleared).toBe(1);
    expect(warn).toHaveBeenCalledWith("background_write_short", expect.objectContaining({
      operation: "sync_ack", expected: 1, actual: 0,
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain(a.mailboxId);
    warn.mockClear();
    expect((await scan(async () => { await stamp([a.mailboxId], new Date(2)); })).cleared).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("spends each served pull once under the worker role and leaves other mailboxes queued", async () => {
    const a = await mailbox("A", false);
    const b = await mailbox("B", false);
    const ids = [a.mailboxId, b.mailboxId];
    await migrator.db.update(mailboxes).set({ syncRequestedAt: new Date() }).where(inArray(mailboxes.id, ids));
    const scan = (served: string[]) => syncKickPass({
      db: worker.db as unknown as Tx, rosterDb: binding.roster, forAccount,
      served: () => served, kick: () => undefined,
    });
    expect((await scan([a.mailboxId])).kicked).toEqual([a.mailboxId]);
    expect((await scan(ids)).kicked).toEqual([b.mailboxId]);
    expect((await scan(ids)).kicked).toEqual([]);
  });

  it("classifies scheduled mailboxes by their own IMAP hosts", async () => {
    const a = await mailbox("A", false);
    const b = await mailbox("B", false);
    expect(await loadAttachHosts([a, b], binding.forAccount))
      .toEqual(new Map([[a.mailboxId, a.host], [b.mailboxId, b.host]]));
  });

  it("schedules HTML words only for the roster account holding live mail", async () => {
    const a = await mailbox("A", true);
    const b = await mailbox("B", false);
    expect(await htmlWordsOwedAccounts(binding.roster as unknown as Tx, {
      limit: 1, shard: inArray(accounts.id, [a.accountId, b.accountId]), forAccount,
    })).toEqual([a.accountId]);
  });

  it("schedules the search backfill only for the roster account holding live mail", async () => {
    const a = await mailbox("A", true);
    const b = await mailbox("B", false);
    expect(await searchIndexOwedAccounts(binding.roster as unknown as Tx, {
      limit: 1, shard: inArray(accounts.id, [a.accountId, b.accountId]), forAccount,
    })).toEqual([a.accountId]);
  });

  it("re-arms sender checks only for the retired account with a recent unchecked message", async () => {
    const a = await mailbox("A", true);
    const b = await mailbox("B", false);
    const candidates = [a.accountId, b.accountId];
    expect(await senderCheckReentered(binding.roster as unknown as Tx, candidates, new Date(0)))
      .toEqual(new Set());
    const tail = senderCheckRetirement({
      pass: async () => ({ done: true, contactsDone: true }) as never,
      forAccount,
    });
    await tail.run(forAccount(a.accountId), a.accountId);
    await tail.run(forAccount(b.accountId), b.accountId);
    expect(await tail.enter(binding.roster as unknown as Tx, candidates)).toEqual([a.accountId]);
  });
});
