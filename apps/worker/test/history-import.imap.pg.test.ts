import { randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { createLogger, StaticKeyProvider, UNMETERED_STORAGE_CAP } from "@trafficflow/core";
import { accountSettings, contacts, mailboxes, mailboxCredentials, messages, rules } from "@trafficflow/db";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { ImapAdapter, type ImapCursor } from "@trafficflow/core/adapters/imap";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { throwawayDb } from "@trafficflow/db/testing";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import { emlOf, imapCfg, rawClient } from "../../../packages/organizer/test/_workerenv.js";
import { rigAppendDate } from "../../../test/support/rig-append-date.js";
import { INGEST_RUN_BOUNDS } from "../src/config.js";
import { startWorker } from "../src/index.js";

vi.mock(import("../../../packages/core/src/adapters/imap-history.js"), async (load) => {
  const history = await load();
  return { ...history, historyPolicy: () => history.historyPolicy("outlook.office365.com", false) };
});

it("imports history through the worker while another account receives live mail", async () => {
  const fixture = throwawayDb("worker_history_import");
  await fixture.createFromTemplate();
  const owned = makeOwnedDb(fixture.url);
  const { db } = owned;
  const keyProvider = StaticKeyProvider.fromSecret(Buffer.alloc(32, 58));
  const accountId = randomUUID();
  const liveAccountId = randomUUID();
  async function mailbox(account: string) {
    const cfg = imapCfg();
    const [row] = await db
      .insert(mailboxes)
      .values({
        accountId: account,
        provider: "imap",
        address: cfg.auth.user,
        organizeConsentedAt: new Date(),
      })
      .returning({ id: mailboxes.id });
    const encrypted = await keyProvider.encrypt(cfg.auth.pass);
    await db.insert(mailboxCredentials).values({
      mailboxId: row!.id,
      accountId: account,
      transport: "imap",
      secretEnc: encrypted.ciphertext,
      keyVersion: encrypted.keyVersion,
      meta: { host: cfg.host, port: cfg.port, secure: cfg.secure, user: cfg.auth.user },
    });
    return { id: row!.id, cfg };
  }

  const targets: Array<number | undefined> = [];
  let importingAdapter: ImapAdapter | undefined;
  const record = ImapAdapter.prototype.recordSyncTurn;
  const observeTarget = vi.spyOn(ImapAdapter.prototype, "recordSyncTurn");
  observeTarget.mockImplementation(function (this: ImapAdapter, elapsed, turn, backlog, target) {
    if (turn.history && backlog && "distinctCreates" in turn && Number(turn.distinctCreates) > 0) {
      importingAdapter = this;
      targets.push(target);
    }
    return record.call(this, elapsed, turn, backlog, target);
  });
  const resume = Promise.withResolvers<void>();
  let held = false;
  const read = ImapAdapter.prototype.changesSince;
  const holdImport = vi.spyOn(ImapAdapter.prototype, "changesSince").mockImplementation(async function (
    this: ImapAdapter,
    cursor,
    budget,
  ) {
    const batch = await read.call(this, cursor, budget);
    if (this === importingAdapter && !held && batch.hasBacklog && batch.creates.length > 0) {
      held = true;
      await resume.promise;
    }
    return batch;
  });
  let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
  try {
    const [importer, sibling, live] = await Promise.all([
      mailbox(accountId),
      mailbox(accountId),
      mailbox(liveAccountId),
    ]);
    await db.insert(accountSettings).values({ accountId, screeningBaselineAt: new Date(), dormancyDays: 14 });
    await db.insert(contacts).values({ accountId, address: "history@known.example", source: "person" });
    await db.insert(rules).values({
      accountId,
      kind: "domain",
      match: "fixture.example",
      destination: "INBOX",
      provenance: "manual",
    });
    // Warm both idle inboxes before measuring, including the sibling in the importing account.
    for (const fixture of [sibling, live]) {
      const imap = await rawClient(fixture.cfg);
      await imap.logout();
    }
    const history = await rawClient(importer.cfg);
    const total = 1_200;
    try {
      for (let index = 0; index < total; index++) {
        const header = emlOf({
          from: index % 3 === 0 ? "history@fixture.example" : "history@known.example",
          subject: `Quarterly correspondence ${index}`,
          messageId: `history-${index}@fixture.example`,
        }).replace(
          "Content-Type: text/plain",
          'Content-Type: multipart/alternative; boundary="alternatives"',
        );
        const raw = [
          header.slice(0, -2),
          "--alternatives",
          "Content-Type: text/plain",
          "",
          "This is a copy of the quarterly correspondence.\r\n".repeat(200),
          "--alternatives",
          "Content-Type: text/html",
          "",
          "<p>This is a copy of the quarterly correspondence.</p>\r\n".repeat(850),
          "--alternatives--",
          "",
        ].join("\r\n");
        await history.append("INBOX", raw, ["\\Seen"], rigAppendDate(86_400_000 * 90 - index * 1_000));
      }
    } finally {
      await history.logout();
    }

    const turns: Record<string, number>[] = [];
    const visits: number[] = [];
    const warmed = new Set<string>();
    const logger = createLogger({
      service: "history-test",
      level: "info",
      sink: (line) => {
        const row = JSON.parse(line);
        if (row.event === "mailbox_visit") warmed.add(row.mailboxId);
        if (row.mailboxId !== importer.id) return;
        if (row.event === "imap_sync_turn" && row.distinctCreates > 0) turns.push(row);
        if (row.event === "mailbox_visit") visits.push(row.visitMs);
      },
    });
    const stored = async (mailboxId: string, account: string) => {
      const [row] = await db
        .select({ total: count() })
        .from(messages)
        .where(and(eq(messages.mailboxId, mailboxId), eq(messages.accountId, account)));
      return row!.total;
    };
    let historyModelCalls = 0;
    let liveModelCalls = 0;
    let modelMs = 0;
    const started = performance.now();
    worker = await startWorker({
      databaseUrl: fixture.url,
      keyProvider,
      ingestRuns: INGEST_RUN_BOUNDS,
      classifier: {
        async classify(input) {
          if (input.subject.startsWith("Quarterly correspondence")) historyModelCalls++;
          if (input.subject.startsWith("Live in the importing")) liveModelCalls++;
          const callStarted = performance.now();
          await delay(40);
          modelMs += performance.now() - callStarted;
          return {
            destination: "ohmail/News",
            confidence: 0.8,
            rationale: "General correspondence",
            spam: false,
          };
        },
      },
      pollIntervalMs: 300_000,
      cycleLanes: 3,
      rosterIntervalMs: 1_000,
      sentDomain: "trafficflow.test",
      logger,
    });
    await expect
      .poll(() => held && warmed.has(live.id) && warmed.has(sibling.id), { timeout: 40_000 })
      .toBe(true);

    async function deliver(fixture: typeof live, from: string, subject: string, messageId: string) {
      const client = await rawClient(fixture.cfg);
      try {
        // A sender's backdated header must have no effect on live admission.
        const raw = emlOf({ from, subject, messageId });
        const headerDate = new Date(Date.UTC(2018, 1, 1)).toUTCString();
        await client.append("INBOX", `Date: ${headerDate}\r\n${raw}`);
      } finally {
        await client.logout();
      }
    }

    const liveStarted = performance.now();
    const [liveMs, siblingMs] = await Promise.all([
      (async () => {
        await deliver(live, "fresh@fixture.example", "Live in another account", "live@fixture.example");
        await expect.poll(() => stored(live.id, liveAccountId), { timeout: 10_000 }).toBe(1);
        return Math.round(performance.now() - liveStarted);
      })(),
      (async () => {
        await deliver(
          sibling,
          "history@known.example",
          "Live in the importing account",
          "sibling-live@fixture.example",
        );
        await expect.poll(() => stored(sibling.id, accountId), { timeout: 10_000 }).toBe(1);
        return Math.round(performance.now() - liveStarted);
      })(),
    ]);
    expect(await stored(importer.id, accountId)).toBeLessThan(total);

    const importerLiveStarted = performance.now();
    const liveMessageId = "importer-live@fixture.example";
    await deliver(importer, "history@known.example", "Live in the importing mailbox", liveMessageId);
    resume.resolve();
    await expect
      .poll(
        async () => {
          const [row] = await db
            .select({ total: count() })
            .from(messages)
            .where(
              and(
                eq(messages.mailboxId, importer.id),
                eq(messages.accountId, accountId),
                eq(messages.messageIdHeader, liveMessageId),
              ),
            );
          return row!.total;
        },
        { timeout: 25_000 },
      )
      .toBe(1);
    const importerLiveMs = Math.round(performance.now() - importerLiveStarted);
    await expect.poll(() => stored(importer.id, accountId), { timeout: 120_000 }).toBe(total + 1);
    await expect
      .poll(() => turns.reduce((sum, turn) => sum + (turn.distinctCreates ?? 0), 0))
      .toBe(total + 1);
    const elapsedMs = Math.round(performance.now() - started);
    await expect.poll(() => visits.length).toBeGreaterThanOrEqual(turns.length);
    const phaseTotals = Object.fromEntries(
      ["selectMs", "metadataMs", "mimeMs", "commitMs"].map((field) => [
        field,
        turns.reduce((sum, turn) => sum + (turn[field] ?? 0), 0),
      ]),
    );
    console.info(
      JSON.stringify({
        total,
        turns: turns.length,
        elapsedMs,
        visitMs: visits.reduce((sum, ms) => sum + ms, 0),
        ...phaseTotals,
        messagesPerMinute: Math.round((total * 60_000) / elapsedMs),
        liveMs,
        siblingMs,
        importerLiveMs,
        historyModelCalls,
        modelMs: Math.round(modelMs),
        targets,
      }),
    );
    expect.soft(historyModelCalls).toBe(0);
    expect(liveModelCalls).toBe(2);
    expect(targets).toContain(120_000);
  } finally {
    resume.resolve();
    try {
      await worker?.stop();
    } finally {
      holdImport.mockRestore();
      observeTarget.mockRestore();
      try {
        await owned.close();
      } finally {
        await fixture.drop();
      }
    }
  }
}, 180_000);

it("recovers due mail on successive history yields and keeps the cursor behind unfinished history", async () => {
  const fixture = throwawayDb("worker_history_yield");
  await fixture.createFromTemplate();
  const { db, close } = makeOwnedDb(fixture.url);
  try {
    const accountId = randomUUID();
    const [mailbox] = await db
      .insert(mailboxes)
      .values({
        accountId,
        address: "mirror@fixture.example",
        provider: "imap",
      })
      .returning({ id: mailboxes.id });
    const mailboxId = mailbox!.id;
    const fleet = new FakeAdapterFleet();
    fleet.targetedRetry = true;
    const adapter = fleet.factory(imapCfg(), { accountId, mailboxId, onConnectionError: () => {} });
    const repo = makeDrizzleRepo(db);
    const owed = [
      { uid: 88, subject: "First recovered letter" },
      { uid: 89, subject: "Second recovered letter" },
    ];
    fleet.behave(mailboxId, {
      behindWatermark: owed.map((letter) => ({
        ...letter,
        from: "sender@fixture.example",
        messageId: `recovery-${letter.uid}@fixture.example`,
      })),
    });
    for (const { uid } of owed) {
      await repo.recordMessageFailure(mailboxId, {
        accountId,
        folder: "INBOX",
        uidValidity: "1",
        uid,
        code: "unclassified",
        version: "previous",
        nextAttemptAt: new Date(uid),
      });
    }
    const letters = [
      { uid: 1, subject: "First history", exchangeHistory: true },
      { uid: 2, subject: "Deferred history", exchangeHistory: true },
      { uid: 3, subject: "Last history", exchangeHistory: true },
      { uid: 4, subject: "New arrival" },
    ] as const;
    adapter.changesSince = async (cursor: ImapCursor) => {
      const inbox = cursor.folders.INBOX!;
      return {
        creates: letters
          .filter(({ uid }) => uid >= inbox.uidNext && !inbox.known.some((k) => k.uid === uid))
          .map(({ uid, subject, ...history }) => ({
            type: "create",
            locator: { folder: "INBOX", ref: `1:${uid}` },
            raw: Buffer.from(
              emlOf({ from: "sender@fixture.example", subject, messageId: `${uid}@fixture.example` }),
            ),
            ...history,
          })),
        flagChanges: [],
        moves: [],
        deletes: [],
        newCursor: { folders: { INBOX: { uidValidity: "1", uidNext: 5, highestModseq: "0" } } },
      };
    };
    const cycle = (yieldHistory: boolean) =>
      runSyncCycle({
        repo,
        adapter,
        accountId,
        mailboxId,
        role: "reader",
        trustedAuthservIds: new Set(),
        signatures: null,
        writeAuthority: FIXTURE_LEASE,
        storageCap: UNMETERED_STORAGE_CAP,
        shouldYieldExchangeHistory: () => yieldHistory,
      });
    const subjects = async () =>
      (
        await db
          .select({ subject: messages.subject })
          .from(messages)
          .where(eq(messages.mailboxId, mailboxId))
          .orderBy(messages.subject)
      ).map(({ subject }) => subject);
    expect((await cycle(true)).hasBacklog).toBe(true);
    expect.soft(fleet.targetedFetches.map(({ uids }) => uids)).toEqual([[88]]);
    expect.soft(await subjects()).toEqual(["First history", "First recovered letter", "New arrival"]);

    expect((await cycle(true)).hasBacklog).toBe(true);
    expect.soft(fleet.targetedFetches.map(({ uids }) => uids)).toEqual([[88], [89]]);
    expect
      .soft(await subjects())
      .toEqual([
        "Deferred history",
        "First history",
        "First recovered letter",
        "New arrival",
        "Second recovered letter",
      ]);

    expect((await cycle(false)).hasBacklog).toBe(false);
    expect(await subjects()).toEqual([
      "Deferred history",
      "First history",
      "First recovered letter",
      "Last history",
      "New arrival",
      "Second recovered letter",
    ]);
    expect(fleet.targetedFetches.map(({ uids }) => uids)).toEqual([[88], [89]]);
  } finally {
    try {
      await close();
    } finally {
      await fixture.drop();
    }
  }
}, 90_000);
