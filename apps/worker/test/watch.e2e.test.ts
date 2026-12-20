import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { accounts, mailboxes, contacts, messages, sessions, users } from "@trafficflow/db";
import { makeDb } from "@trafficflow/db/cloud";
import { StaticKeyProvider } from "@trafficflow/core";
import { startWorker } from "../src/index.js";
import { byMessageId, imapCfg, rawClient, emlOf } from "../../../packages/organizer/test/_workerenv.js";
import { prepareIsolatedDb, truncateAll, ISOLATED_DB_RESET_BUDGET_MS } from "./_isolateddb.js";
import { randomUUID } from "node:crypto";

// Its OWN database: since that change there is no account filter, so a worker pointed at the shared
// `trafficflow_test` accumulator would try to open every historical mailbox (see _isolateddb.ts).
let DB = "";

describe("worker main loop (IDLE → cycle)", () => {
  beforeAll(async () => { DB = await prepareIsolatedDb("trafficflow_worker_watch"); }, 60000);
  beforeEach(async () => { await truncateAll(DB); }, ISOLATED_DB_RESET_BUDGET_MS);
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const c of closers.splice(0)) await c(); }, ISOLATED_DB_RESET_BUDGET_MS);

  it("ingests a message pushed while idling, then stops cleanly", async () => {
    const cfg = imapCfg();
    const accountId = randomUUID();
    const db = makeDb(DB);
    const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: cfg.auth.user }).returning();
    await db.insert(contacts).values({ accountId, address: "anna@x.example" });

    const worker = await startWorker({
      databaseUrl: DB, accountId, mailboxId: mb.id,
      imap: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user, pass: cfg.auth.pass },
      smtp: undefined, keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 7)),
      pollIntervalMs: 1000, sentDomain: "trafficflow.test",
    });
    closers.push(() => worker.stop());

    const c = await rawClient(cfg);
    await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "idle ingest", messageId: "w1@x" }));
    await c.logout();

    // poll for ingestion (IDLE signal OR the 1s safety poll)
    const start = Date.now();
    let seen = 0;
    while (Date.now() - start < 10000) {
      const rows = await db.select().from(messages).where(byMessageId(mb.id, "w1@x"));
      seen = rows.length;
      if (seen > 0) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(seen).toBe(1);
  }, 20000);

  it("checks a metered inbox between full polls for a recently synced session without IDLE", async () => {
    const cfg = imapCfg();
    const accountId = randomUUID();
    const db = makeDb(DB);
    await db.insert(accounts).values({ id: accountId, name: "fixture" });
    const [user] = await db.insert(users).values({ accountId, email: cfg.auth.user }).returning();
    const expires = new Date(Date.now() + 60_000);
    await db.insert(sessions).values({
      accountId, userId: user.id, familyId: randomUUID(), lastSyncedAt: new Date(),
      accessExpiresAt: expires, refreshExpiresAt: expires,
    });
    const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: cfg.auth.user }).returning();
    const worker = await startWorker({
      databaseUrl: DB, accountId, mailboxId: mb.id,
      imap: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user, pass: cfg.auth.pass },
      smtp: undefined, keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 7)),
      pollIntervalMs: 60_000, sentDomain: cfg.sentDomain, imapIdle: false,
      meter: true,
    });
    closers.push(() => worker.stop());
    await vi.waitFor(() => expect(worker.stats().lastCycleAt).not.toBeNull(), { timeout: 10_000 });

    // Deliver after the first check so the next one depends on recent activity.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const client = await rawClient(cfg);
    const subject = randomUUID();
    try {
      await client.append("INBOX", emlOf({ from: cfg.auth.user, subject, messageId: subject }));
      await vi.waitFor(async () => {
        const found = await db.select({ id: messages.id }).from(messages)
          .where(and(eq(messages.mailboxId, mb.id), eq(messages.subject, subject)));
        expect(found).toHaveLength(1);
      }, { timeout: 10_000, interval: 100 });
    } finally {
      await client.logout();
    }
  }, 30_000);
});
