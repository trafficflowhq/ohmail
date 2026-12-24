import { accountOfMailbox } from "@trafficflow/db";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { and, count, eq } from "drizzle-orm";
import { mailboxes, mailboxCredentials, contacts, mailboxFolders, messageInstances, messages } from "@trafficflow/db";
import { makeDb } from "@trafficflow/db/cloud";
import { createLogger, StaticKeyProvider } from "@trafficflow/core";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { decryptMailboxCredential } from "@trafficflow/core/mail";
import { dbFor, mailboxService } from "@trafficflow/services/mail";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import { startWorker } from "../src/index.js";
import { imapCfg, rawClient, emlOf } from "../../../packages/organizer/test/_workerenv.js";
import { prepareIsolatedDb, truncateAll, ISOLATED_DB_RESET_BUDGET_MS } from "./_isolateddb.js";
import { randomUUID } from "node:crypto";

// Its OWN database: since that change there is no account filter, so a worker pointed at the shared
// `trafficflow_test` accumulator would try to open every historical mailbox (see _isolateddb.ts).
let DB_URL = "";

type Db = ReturnType<typeof makeDb>;
type Cfg = ReturnType<typeof imapCfg>;

const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 7));

/** Seed an ENCRYPTED imap cred row (pure DB-creds path — the worker never sees plaintext env). */
async function seedImapCreds(db: Db, mailboxId: string, host: string, port: number, user: string, pass: string): Promise<void> {
  const enc = await KP.encrypt(pass);
  await db.insert(mailboxCredentials).values({
    mailboxId, accountId: accountOfMailbox(mailboxId), transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
    meta: { host, port, secure: false, user },
  });
}

async function seedImportMailbox(db: Db, fixture: Cfg, complete = false) {
  const [row] = await db
    .insert(mailboxes)
    .values({
      accountId: randomUUID(),
      provider: "imap",
      address: fixture.auth.user,
      organizerRole: "reader",
      initialImportCompletedAt: complete ? new Date() : null,
    })
    .returning({ id: mailboxes.id, accountId: mailboxes.accountId });
  await seedImapCreds(db, row!.id, fixture.host, fixture.port, fixture.auth.user, fixture.auth.pass);
  return row!;
}

async function appendTo(cfg: Cfg, from: string, subject: string, messageId: string): Promise<void> {
  const c = await rawClient(cfg);
  await c.append("INBOX", emlOf({ from, subject, messageId }));
  await c.logout();
}

/**
 * Wait for the message with this Message-ID (RFC 5322) to be ingested into this mailbox.
 *
 * By `message_id_header`, not `dedup_key`: since that change slice 2 the key is `fp1:<sha256>` over every
 * field a sender chooses, so a test cannot spell it out — and "the message I appended" is exactly
 * what the header names. Case is significant now (`normalizeMessageId` stopped folding it).
 */
async function waitForMessage(db: Db, mailboxId: string, messageId: string, ms = 10000): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const rows = await db.select().from(messages)
      .where(and(eq(messages.mailboxId, mailboxId), eq(messages.messageIdHeader, messageId)));
    if (rows.length > 0) return rows.length;
    await new Promise((r) => setTimeout(r, 200));
  }
  return 0;
}

describe("worker multi-mailbox (DB creds)", () => {
  beforeAll(async () => { DB_URL = await prepareIsolatedDb("trafficflow_worker_mmb"); }, 60000);
  beforeEach(async () => { await truncateAll(DB_URL); }, ISOLATED_DB_RESET_BUDGET_MS);
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const c of closers.splice(0)) await c(); }, ISOLATED_DB_RESET_BUDGET_MS);

  it("syncs ALL enabled mailboxes from encrypted DB creds (one message per mailbox)", async () => {
    const cfg1 = imapCfg();
    const cfg2 = imapCfg();
    const accountId = randomUUID();
    const db = makeDb(DB_URL);
    const [m1] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: cfg1.auth.user }).returning();
    const [m2] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: cfg2.auth.user }).returning();
    await db.insert(contacts).values({ accountId, address: "anna@x.example" });

    // Pure DB-creds path: encrypted rows, NO env imap passed to the worker.
    await seedImapCreds(db, m1.id, cfg1.host, cfg1.port, cfg1.auth.user, cfg1.auth.pass);
    await seedImapCreds(db, m2.id, cfg2.host, cfg2.port, cfg2.auth.user, cfg2.auth.pass);

    await appendTo(cfg1, "anna@x.example", "mbox one", "mm1@x");
    await appendTo(cfg2, "anna@x.example", "mbox two", "mm2@x");

    const worker = await startWorker({
      databaseUrl: DB_URL, accountId, keyProvider: KP,
      pollIntervalMs: 1000, sentDomain: "trafficflow.test",
    });
    closers.push(() => worker.stop());

    expect(await waitForMessage(db, m1.id, "mm1@x")).toBe(1);
    expect(await waitForMessage(db, m2.id, "mm2@x")).toBe(1);
  }, 30000);

  it("bootstraps env creds into an encrypted row exactly once (RC3 idempotency)", async () => {
    const cfg = imapCfg();
    const accountId = randomUUID();
    const db = makeDb(DB_URL);
    const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: cfg.auth.user }).returning();

    const envConfig = {
      databaseUrl: DB_URL, accountId, mailboxId: mb.id,
      imap: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user, pass: cfg.auth.pass },
      keyProvider: KP, pollIntervalMs: 1000, sentDomain: "trafficflow.test",
    };

    const w1 = await startWorker(envConfig);
    await w1.stop();

    const after1 = await db.select().from(mailboxCredentials)
      .where(and(eq(mailboxCredentials.mailboxId, mb.id), eq(mailboxCredentials.transport, "imap")));
    expect(after1.length).toBe(1);
    // The stored secret is encrypted (not the plaintext) and round-trips to the env pass.
    expect(after1[0]!.secretEnc).not.toContain(cfg.auth.pass);
    expect(await decryptMailboxCredential(KP, { ...after1[0]!, transport: "imap" })).toBe(cfg.auth.pass);
    const firstSecret = after1[0]!.secretEnc;

    // Second boot with the same env creds must NOT create a duplicate or overwrite.
    const w2 = await startWorker(envConfig);
    await w2.stop();

    const after2 = await db.select().from(mailboxCredentials)
      .where(and(eq(mailboxCredentials.mailboxId, mb.id), eq(mailboxCredentials.transport, "imap")));
    expect(after2.length).toBe(1);
    expect(after2[0]!.secretEnc).toBe(firstSecret); // unchanged — env never overwrites a DB row
  }, 30000);

  it("isolates a failed mailbox: marks it status=error and keeps syncing the healthy one (RC2)", async () => {
    const good = imapCfg();
    const accountId = randomUUID();
    const db = makeDb(DB_URL);
    const [mGood] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: good.auth.user }).returning();
    const [mBad] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "bad@trafficflow.test" }).returning();
    await db.insert(contacts).values({ accountId, address: "anna@x.example" });

    await seedImapCreds(db, mGood.id, good.host, good.port, good.auth.user, good.auth.pass);
    // Unreachable endpoint (nothing listening on 127.0.0.1:1) → connect fails fast.
    await seedImapCreds(db, mBad.id, "127.0.0.1", 1, "bad@trafficflow.test", "nope");

    await appendTo(good, "anna@x.example", "healthy", "ok1@x");

    const worker = await startWorker({
      databaseUrl: DB_URL, accountId, keyProvider: KP,
      pollIntervalMs: 1000, sentDomain: "trafficflow.test",
    });
    closers.push(() => worker.stop());

    // The healthy mailbox still syncs...
    expect(await waitForMessage(db, mGood.id, "ok1@x")).toBe(1);
    // ...and the failed one is quarantined, not fatal to the worker.
    const [badRow] = await db.select().from(mailboxes).where(eq(mailboxes.id, mBad.id));
    expect(badRow!.status).toBe("error");
  }, 30000);

  it("keeps the provider wait when a refused folder follows retained import work", async () => {
    const db = makeDb(DB_URL);
    const cfg = imapCfg();
    const { id } = await seedImportMailbox(db, cfg);
    await appendTo(cfg, "sender@fixture.test", "first batch", "first-batch@fixture.test");
    const wait = 600_000;
    const refusal = Object.assign(new Error("folder refused"), {
      code: "ETHROTTLE", responseStatus: "NO", throttleReset: wait,
    });
    let visits = 0;
    const worker = await startWorker({
      databaseUrl: DB_URL,
      keyProvider: KP,
      sentDomain: "fixture.test",
      pollIntervalMs: 100,
      rosterIntervalMs: 100,
      mailboxRetryMs: 60_000,
      adapterFactory: (config, ctx) => {
        const adapter = new ImapAdapter(config, { onConnectionError: ctx.onConnectionError });
        const scan = adapter.changesSince.bind(adapter);
        adapter.changesSince = async (...args) => {
          visits++;
          const batch = await scan(...args);
          return { ...batch, hasBacklog: true, incompleteFolders: ["Sent"], scanFailure: refusal };
        };
        return adapter;
      },
    });
    try {
      const mailbox = async () => (await db.select().from(mailboxes).where(eq(mailboxes.id, id)))[0]!;
      const started = Date.now();
      await expect.poll(async () => (await mailbox()).syncBlockedReason, { timeout: 8_000 })
        .toBe("provider_unavailable");
      expect((await mailbox()).retryAfter!.getTime()).toBeGreaterThanOrEqual(started + wait - 1_000);
      expect((await mailbox()).initialImportCompletedAt).toBeNull();
      expect(await waitForMessage(db, id, "first-batch@fixture.test")).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 4_100));
      expect(visits).toBe(1);
    } finally {
      await worker.stop();
      await db.$client.end();
    }
  }, 30_000);

  /* 4,400 letters take the import more than twenty passes, after which the adapter reads the folder list again.
     An import without a restart never reads the known letters in pages, however many there are: that is held by
     known-set-cache.pg.test.ts and refused-letter-window.e2e.test.ts, which start over 4,096 of them. */
  it(
    "imports both GreenMail histories while the worker still serves new mail during an open rotation",
    async () => {
      const inboxTotal = 2_200;
      const sentTotal = 2_200;
      const db = makeDb(DB_URL);
      function fixtureMail(label: string) {
        return emlOf({ from: "sender@fixture.test", subject: label, messageId: `${label}@fixture.test` });
      }
      const history = imapCfg();
      const live = imapCfg();
      const historyClient = await rawClient(history);
      try {
        await historyClient.mailboxCreate("Sent");
        for (const [folder, total] of [
          ["INBOX", inboxTotal],
          ["Sent", sentTotal],
        ] as const) {
          for (let index = 1; index <= total; index++) {
            await historyClient.append(folder, fixtureMail(`${folder}-${index}`));
          }
        }
      } finally {
        await historyClient.logout();
      }

      const { id: historyId, accountId } = await seedImportMailbox(db, history);
      const { id: liveId } = await seedImportMailbox(db, live, true);
      const { id: parkedId } = await seedImportMailbox(db, imapCfg(), true);
      const readCard = async () =>
        (
          await mailboxService.list(
            { db: dbFor(db, accountId), accountId, now: () => new Date(), requestId: "history", userId: null },
            { counts: true },
          )
        )[0]!;
      const fleet = new FakeAdapterFleet();
      let releaseParked!: () => void;
      const park = new Promise<void>((resolve) => {
        releaseParked = resolve;
      });
      fleet.behave(parkedId, { syncGate: park });
      const visits: { start: number; end: number; heavy: boolean }[] = [];
      const logger = createLogger({
        service: "worker",
        level: "info",
        sink: (line) => {
          const event = JSON.parse(line);
          if (event.event === "mailbox_visit" && event.mailboxId === historyId) {
            const end = Date.now();
            visits.push({ start: end - event.visitMs, end, heavy: event.heavy });
          }
        },
      });

      const worker = await startWorker({
        databaseUrl: DB_URL,
        keyProvider: KP,
        sentDomain: "fixture.test",
        pollIntervalMs: 60_000,
        logger,
        adapterFactory: (cfg, ctx) =>
          ctx.mailboxId === parkedId
            ? fleet.factory(cfg, ctx)
            : new ImapAdapter(cfg, { onConnectionError: ctx.onConnectionError }),
      });
      try {
        const mailbox = async (id: string) =>
          (await db.select().from(mailboxes).where(eq(mailboxes.id, id)))[0]!;
        const counts = () =>
          db
            .select({ folder: messageInstances.folder, total: count() })
            .from(messageInstances)
            .where(eq(messageInstances.mailboxId, historyId))
            .groupBy(messageInstances.folder);
        await expect.poll(() => visits.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
        const first = await mailbox(historyId);
        const firstCard = await readCard();
        expect(first.syncProgressAt).toBeInstanceOf(Date);
        expect(firstCard.messageCount).toBeGreaterThan(0);
        expect.soft(firstCard.serverMessageCount).toBe(inboxTotal + sentTotal);
        expect(first.initialImportCompletedAt).toBeNull();
        expect.soft(await counts()).toEqual(
          expect.arrayContaining([
            { folder: "INBOX", total: expect.any(Number) },
            { folder: "Sent", total: expect.any(Number) },
          ]),
        );
        const folders = await db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, historyId));
        expect
          .soft(folders)
          .toEqual(
            expect.arrayContaining([
              expect.objectContaining({ folder: "INBOX", serverExists: inboxTotal }),
              expect.objectContaining({ folder: "Sent", serverExists: sentTotal }),
            ]),
          );

        await expect
          .poll(async () => (await mailbox(liveId)).lastSyncAt, { timeout: 10_000 })
          .toBeInstanceOf(Date);
        const liveClient = await rawClient(live);
        const liveStarted = Date.now();
        try {
          await liveClient.append("INBOX", fixtureMail("live-during-import"));
        } finally {
          liveClient.close();
        }
        expect(await waitForMessage(db, liveId, "live-during-import@fixture.test")).toBe(1);
        const liveLatency = Date.now() - liveStarted;
        await expect.poll(() => visits.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
        const second = await mailbox(historyId);
        expect(second.syncProgressAt!.getTime()).toBeGreaterThan(first.syncProgressAt!.getTime());
        expect((await readCard()).messageCount).toBeGreaterThan(firstCard.messageCount!);
        expect(fleet.indicesOf(parkedId, "sync_start")).toHaveLength(1);
        expect(fleet.indicesOf(parkedId, "sync_end")).toHaveLength(0);
        releaseParked();

        await expect
          .poll(async () => (await mailbox(historyId)).initialImportCompletedAt, {
            timeout: 9 * 60_000,
            interval: 500,
          })
          .toBeInstanceOf(Date);
        expect(await counts()).toEqual(
          expect.arrayContaining([
            { folder: "INBOX", total: inboxTotal },
            { folder: "Sent", total: sentTotal },
          ]),
        );
        const completeCard = await readCard();
        expect([completeCard.messageCount, completeCard.serverMessageCount]).toEqual([
          inboxTotal + sentTotal,
          inboxTotal + sentTotal,
        ]);
        expect((await mailbox(historyId)).syncProgressAt!.getTime()).toBeGreaterThan(
          second.syncProgressAt!.getTime(),
        );
        await worker.stop();
        expect(visits.length, "the import takes smaller turns than it did").toBeLessThanOrEqual(27); // a hundred letters of each folder a turn
        const gaps = visits.slice(1).map(({ end }, index) => end - visits[index]!.end);
        const maxGap = Math.max(...gaps);
        expect(maxGap).toBeLessThanOrEqual(30_000);
        // A queued poll may follow completion immediately. Only a visit that starts
        // after the stored completion time can be an ordinary poll on this mailbox.
        const completed = (await mailbox(historyId)).initialImportCompletedAt!.getTime();
        const lastImport = visits.map((visit) => visit.heavy).lastIndexOf(true);
        expect(lastImport).toBeGreaterThanOrEqual(1);
        expect(visits[lastImport]!.end).toBeGreaterThanOrEqual(completed);
        for (const poll of visits.slice(lastImport + 1)) expect(poll.start).toBeGreaterThanOrEqual(completed);
        // Measure the pause itself. A slow fetch must never count towards it.
        const pauses = visits.slice(1, lastImport + 1).map(({ start }, index) => start - visits[index]!.end);
        expect(Math.min(...pauses)).toBeGreaterThanOrEqual(3_900);
        console.info({ turns: visits.length, maxGapMs: maxGap, liveLatencyMs: liveLatency });
      } finally {
        releaseParked();
        await worker.stop();
      }
    },
    11 * 60_000,
  );
});
