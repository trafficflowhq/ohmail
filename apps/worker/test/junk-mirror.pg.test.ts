import { randomUUID } from "node:crypto";
import { StaticKeyProvider } from "@trafficflow/core";
import { makeSignatureCheck } from "@trafficflow/core/adapters/dkim";
import { UNMETERED_STORAGE_CAP, type PlanSignatures } from "@trafficflow/core/mail";
import { accounts, changeLog, contacts, folderState, junkRescues, mailboxes, mailboxCredentials, messageInstances, messages, rules } from "@trafficflow/db";
import { makeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { realPgAvailable } from "@trafficflow/db/testing";
import { dbFor, MessageService, setFoldersEnabled, setMailboxFoldersEnabled, type Db } from "@trafficflow/services/mail";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import {
  byMessageId,
  dbUrlFor,
  emlOf,
  imapCfg,
  makeHarness,
  ORGANIZER_CONSENT,
  rawClient,
  uidInFolder,
} from "../../../packages/organizer/test/_workerenv.js";
import { fakeKeys, letter as plain, nodemailerSign, rsaKey } from "../../../packages/core/test/fixtures/dkim-signed.js";
import { startWorker } from "../src/index.js";
import { fakePlane, waitFor } from "./_account-fixture.js";
import { workerDatabase } from "./_worker-db.js";
import { prepareIsolatedDb, truncateAll, ISOLATED_DB_RESET_BUDGET_MS } from "./_isolateddb.js";


const dbUrl = dbUrlFor(import.meta.url);
const pgAvailable = await realPgAvailable(dbUrl);
const spam = "ohmail/Quarantine";
const trash = "Trash";
const authserv = "mx.provider.example";

const providers = [
  { provider: "Gmail", junk: "[Gmail]/Spam" },
  { provider: "Dovecot", junk: "INBOX/Spam" },
];

const yesterday = () => new Date(Date.now() - 24 * 60 * 60 * 1000);

describe.skipIf(!pgAvailable)("provider Junk mirror (GreenMail and Postgres)", () => {
  beforeAll(async () => {
    await runMigrations(dbUrl);
  });

  const close: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of close.splice(0)) await cleanup();
  });

  async function mailbox(junk: string) {
    const cfg = imapCfg();
    const server = await rawClient(cfg);
    close.push(() => server.logout());
    const delimiter = (await server.list()).find((folder) => folder.path === "INBOX")!.delimiter;
    const serverJunk = junk.split("/").join(delimiter);
    await server.mailboxCreate(serverJunk);
    await server.mailboxCreate(trash);

    const h = await makeHarness(cfg);
    close.push(() => h.adapter.close());
    const special = await h.adapter.findSpecialFolders();
    expect(special).toMatchObject({ junk, trash });
    await h.db
      .update(mailboxes)
      .set({ ...ORGANIZER_CONSENT, junkFolder: special.junk, trashFolder: special.trash })
      .where(eq(mailboxes.id, h.mailboxId));

    const service = new MessageService();
    const ctx = {
      db: dbFor(h.db as unknown as Db, h.accountId),
      accountId: h.accountId,
      userId: null,
      now: () => new Date(),
      requestId: "junk-mirror",
    };
    return {
      server,
      serverJunk,
      adapter: h.adapter,
      recordRetry: (uid: number, uidValidity: string) =>
        h.repo.recordMessageFailure(h.mailboxId, {
          accountId: h.accountId,
          folder: junk,
          uid,
          uidValidity,
          code: "data_exception",
          version: "previous-build",
          nextAttemptAt: null,
        }),
      serverNews: `ohmail${delimiter}News`,
      /** The person let this sender in yesterday; the mailbox was connected then, unless stated. */
      letIn: async (address: string, connected = yesterday()) => {
        await h.db.update(mailboxes).set({ createdAt: connected }).where(eq(mailboxes.id, h.mailboxId));
        await h.db.insert(rules).values({
          accountId: h.accountId, kind: "sender", match: address, destination: "ohmail/News", provenance: "manual",
          createdAt: yesterday(),
        });
      },
      /** "Not junk" as the server records it. */
      notJunk: async (header: string) => {
        const [uid] = await uidInFolder(server, serverJunk, header);
        const lock = await server.getMailboxLock(serverJunk);
        try {
          const selected = server.mailbox;
          if (!selected) throw new Error("Junk was not selected");
          await h.db.insert(junkRescues).values({
            accountId: h.accountId, mailboxId: h.mailboxId, folder: junk, uidvalidity: BigInt(selected.uidValidity), uid: uid!,
          });
        } finally { lock.release(); }
      },
      press: (messageId: string, folder: string) => service.move(ctx, messageId, { folder }),
      foldersOff: () =>
        h.db.update(mailboxes).set({ foldersDisabledAt: new Date() }).where(eq(mailboxes.id, h.mailboxId)),
      cycle: (role: "organizer" | "reader" = "organizer", signatures: PlanSignatures | null = null) =>
        runSyncCycle({
          repo: h.repo,
          adapter: h.adapter,
          accountId: h.accountId,
          mailboxId: h.mailboxId,
          storageCap: UNMETERED_STORAGE_CAP,
          role,
          signatures,
          trustedAuthservIds: new Set([authserv]),
          writeAuthority: role === "reader" ? { noLease: "reader" } : FIXTURE_LEASE,
        }),
      rows: (header: string) =>
        h.db
          .select({ id: messages.id, deletedAt: messages.deletedAt })
          .from(messages)
          .where(byMessageId(h.mailboxId, header)),
      placement: (messageId: string) =>
        h.db
          .select({
            desiredFolder: folderState.desiredFolder,
            observedFolder: folderState.observedFolder,
            reconcileStatus: folderState.reconcileStatus,
          })
          .from(folderState)
          .where(eq(folderState.messageId, messageId)),
      junkCopies: (messageId: string) =>
        h.db
          .select({ isPrimary: messageInstances.isPrimary })
          .from(messageInstances)
          .where(and(eq(messageInstances.messageId, messageId), eq(messageInstances.folder, junk))),
      changes: (messageId: string) =>
        h.db
          .select({ seq: changeLog.seq, op: changeLog.op })
          .from(changeLog)
          .where(and(eq(changeLog.accountId, h.accountId), eq(changeLog.entityId, messageId)))
          .orderBy(changeLog.seq),
      deleteLetter: (messageId: string) => service.delete(ctx, messageId),
      spamIds: async () => (await service.list(ctx, { view: "quarantine" })).items.map((item) => item.id),
    };
  }

  function letter(messageId: string) {
    return emlOf({ from: "anna@x.example", subject: "A letter", messageId });
  }

  /** The sender's letter with what the mail server found out about it. */
  const checked = (messageId: string, verdict = "pass") =>
    `Authentication-Results: ${authserv}; dmarc=${verdict} header.from=lichtgrat.example\r\n`
    + emlOf({ from: "support@lichtgrat.example", subject: "What is new", messageId });
  async function byHand(m: Awaited<ReturnType<typeof mailbox>>, from: string, to: string, header: string) {
    const uids = await uidInFolder(m.server, from, header);
    expect(uids).toHaveLength(1);
    const lock = await m.server.getMailboxLock(from);
    try { await m.server.messageMove(uids, to, { uid: true }); } finally { lock.release(); }
  }

  it.each(providers)("files a letter the person's rule lets in out of $provider Junk, in the visit that finds it, once", async ({ junk }) => {
    const m = await mailbox(junk);
    const header = "let-in@lichtgrat.example";
    const forged = "forged@lichtgrat.example";
    await m.letIn("support@lichtgrat.example");
    await m.server.append(m.serverJunk, checked(header));
    await m.server.append(m.serverJunk, checked(forged, "fail"));
    await m.cycle();

    const [stored] = await m.rows(header);
    const [other] = await m.rows(forged);
    expect(await uidInFolder(m.server, m.serverNews, header), "on the server too").toHaveLength(1);
    expect(await uidInFolder(m.server, m.serverJunk, header)).toHaveLength(0);
    expect(await m.placement(stored!.id)).toEqual([
      { desiredFolder: "ohmail/News", observedFolder: "ohmail/News", reconcileStatus: "reconciled" },
    ]);
    expect(await m.spamIds(), "the forged one alone").toEqual([other!.id]);
    expect(await uidInFolder(m.server, m.serverJunk, forged)).toHaveLength(1);

    // The provider, or the person in another mail program, puts it back: that stands.
    await byHand(m, m.serverNews, m.serverJunk, header);
    await m.cycle();
    await m.cycle();
    expect(await uidInFolder(m.server, m.serverJunk, header)).toHaveLength(1);
    expect(await m.placement(stored!.id)).toEqual([
      { desiredFolder: spam, observedFolder: junk, reconcileStatus: "reconciled" },
    ]);
    expect((await m.spamIds()).sort()).toEqual([other!.id, stored!.id].sort());
  }, 60_000);

  it("brings home a letter stored in Spam before, when this install organizes the mailbox", async () => {
    const m = await mailbox("INBOX/Spam");
    const header = "stored-before@lichtgrat.example";
    await m.letIn("support@lichtgrat.example");
    await m.server.append(m.serverJunk, checked(header));
    await m.cycle("reader");
    const [stored] = await m.rows(header);
    expect(await m.placement(stored!.id)).toMatchObject([{ desiredFolder: spam }]);
    expect(await uidInFolder(m.server, m.serverJunk, header), "a reader moves nothing").toHaveLength(1);

    await m.cycle();
    expect(await uidInFolder(m.server, m.serverNews, header)).toHaveLength(1);
    expect(await m.placement(stored!.id)).toMatchObject([{ desiredFolder: "ohmail/News", reconcileStatus: "reconciled" }]);
    expect(await m.spamIds()).toEqual([]);
  }, 60_000);

  it("files a let-in letter that is read on retry", async () => {
    const m = await mailbox("INBOX/Spam");
    const header = "let-in-retry@lichtgrat.example";
    await m.letIn("support@lichtgrat.example");
    await m.server.append(m.serverJunk, checked(header));
    const uids = await uidInFolder(m.server, m.serverJunk, header);
    const lock = await m.server.getMailboxLock(m.serverJunk);
    try {
      const selected = m.server.mailbox;
      if (!selected) throw new Error("Junk was not selected");
      await m.recordRetry(uids[0]!, String(selected.uidValidity));
    } finally { lock.release(); }
    await m.cycle();
    const [stored] = await m.rows(header);
    expect(await m.placement(stored!.id)).toMatchObject([{ desiredFolder: "ohmail/News" }]);
  }, 60_000);

  it("checks the sender's own signature where the provider says nothing: on arrival, and for a stored letter", async () => {
    const key = rsaKey();
    const keys = fakeKeys({ "s1._domainkey.lichtgrat.example": key.record });
    const signatures = { ...makeSignatureCheck({ keys }), listLetters: false, needsAction: false };
    const signed = (id: string) => nodemailerSign(
      plain({ from: "support@lichtgrat.example", messageId: `<${id}>` }), "lichtgrat.example", "s1", key);
    const m = await mailbox("INBOX/Spam");
    await m.letIn("support@lichtgrat.example");
    const before = "signed-before@lichtgrat.example";
    const fresh = "signed-fresh@lichtgrat.example";
    const bare = "unsigned@lichtgrat.example";
    await m.server.append(m.serverJunk, await signed(before));
    await m.cycle("reader");
    expect(keys.calls, "a reader asks nothing").toEqual([]);
    await m.server.append(m.serverJunk, await signed(fresh));
    await m.server.append(m.serverJunk, plain({ from: "support@lichtgrat.example", messageId: `<${bare}>` }));
    await m.cycle("organizer", signatures);
    for (const header of [before, fresh]) expect(await uidInFolder(m.server, m.serverNews, header), header).toHaveLength(1);
    expect(await uidInFolder(m.server, m.serverJunk, bare)).toHaveLength(1);
    expect(keys.calls).toHaveLength(2);
  }, 60_000);

  it("Not junk brings a letter to the place of the person's rule, confirmed or not, and to the inbox without one", async () => {
    const m = await mailbox("INBOX/Spam");
    const forged = "pressed@lichtgrat.example";
    const stranger = "stranger@x.example";
    const marked = "marked@lichtgrat.example";
    await m.letIn("support@lichtgrat.example");
    await m.server.append(m.serverJunk, checked(forged, "fail"));
    await m.server.append(m.serverJunk, letter(stranger));
    await m.server.append("INBOX", checked(marked));
    await m.cycle();
    // Marked as spam here: it lies in the server's folder, and ohmail keeps no place of it.
    const [own] = await m.rows(marked);
    await m.press(own!.id, spam);
    await m.cycle();
    expect(await uidInFolder(m.server, m.serverJunk, marked)).toHaveLength(1);

    for (const header of [forged, stranger, marked]) await m.notJunk(header);
    await m.cycle();
    await m.cycle();
    for (const [header, where, desiredFolder] of [
      [forged, m.serverNews, "ohmail/News"], [marked, m.serverNews, "ohmail/News"], [stranger, "INBOX", "INBOX"],
    ] as const) {
      expect(await uidInFolder(m.server, where, header), header).toHaveLength(1);
      const [stored] = await m.rows(header);
      expect(await m.placement(stored!.id), header).toEqual([
        { desiredFolder, observedFolder: desiredFolder, reconcileStatus: "reconciled" },
      ]);
    }
    expect(await m.spamIds()).toEqual([]);
  }, 60_000);

  it("moves nothing out of Junk while folders are off, nor at a first import", async () => {
    for (const quiet of ["folders off", "first import"]) {
      const m = await mailbox("INBOX/Spam");
      const header = "quiet@lichtgrat.example";
      await m.letIn("support@lichtgrat.example", quiet === "first import" ? new Date(Date.now() + 60_000) : undefined);
      if (quiet === "folders off") await m.foldersOff();
      await m.server.append(m.serverJunk, checked(header));
      await m.cycle();
      expect(await uidInFolder(m.server, m.serverJunk, header), quiet).toHaveLength(1);
      const [stored] = await m.rows(header);
      expect(await m.placement(stored!.id), quiet).toMatchObject([{ desiredFolder: spam }]);
    }
  }, 60_000);

  it.each(providers)("keeps a deleted letter deleted when $provider Junk still has a copy", async ({ junk }) => {
    const m = await mailbox(junk);
    const header = "deleted@fixture.test";
    const raw = letter(header);
    await m.server.append("INBOX", raw);
    await m.cycle();
    const [original] = await m.rows(header);
    expect(original!.deletedAt).toBeNull();

    await m.deleteLetter(original!.id);
    await m.cycle();
    expect(await uidInFolder(m.server, "INBOX", header)).toHaveLength(0);
    expect(await uidInFolder(m.server, trash, header)).toHaveLength(1);
    const [deleted] = await m.rows(header);
    expect(deleted!.deletedAt).toBeInstanceOf(Date);
    const before = await m.changes(original!.id);
    expect(before.some(({ op }) => op === "delete")).toBe(true);

    await m.server.append(m.serverJunk, raw);
    await m.cycle();
    await m.cycle();

    expect(await uidInFolder(m.server, m.serverJunk, header)).toHaveLength(1);
    expect(await m.rows(header)).toEqual([deleted]);
    expect(await m.junkCopies(original!.id)).toEqual([{ isPrimary: false }]);
    expect(await m.placement(original!.id)).toEqual([
      { desiredFolder: trash, observedFolder: trash, reconcileStatus: "reconciled" },
    ]);
    expect(await m.changes(original!.id)).toEqual(before);
    expect(await m.spamIds()).toEqual([]);
  }, 60_000);

  it.each(providers)("uses Spam for moved and new letters in $provider Junk", async ({ junk }) => {
    const m = await mailbox(junk);
    const moved = "moved@fixture.test";
    const fresh = "fresh@fixture.test";
    await m.server.append("INBOX", letter(moved));
    await m.cycle();
    const [original] = await m.rows(moved);
    expect(await m.placement(original!.id)).toMatchObject([{ desiredFolder: "INBOX" }]);

    const uids = await uidInFolder(m.server, "INBOX", moved);
    expect(uids).toHaveLength(1);
    const lock = await m.server.getMailboxLock("INBOX");
    try {
      await m.server.messageCopy(uids, m.serverJunk, { uid: true });
      await m.server.messageDelete(uids, { uid: true });
    } finally {
      lock.release();
    }
    await m.server.append(m.serverJunk, letter(fresh));
    await m.cycle();
    await m.cycle();

    const arrivals = await m.rows(fresh);
    expect(await m.rows(moved)).toEqual([original]);
    expect(arrivals).toHaveLength(1);
    const ids = [original!.id, arrivals[0]!.id];
    for (const id of ids) {
      expect(await m.placement(id)).toEqual([
        { desiredFolder: spam, observedFolder: junk, reconcileStatus: "reconciled" },
      ]);
    }
    expect((await m.spamIds()).sort()).toEqual(ids.sort());
  }, 60_000);

  it.each(providers)("uses Spam when a new letter in $provider Junk is read on retry", async ({ junk }) => {
    const m = await mailbox(junk);
    const target = "retry@fixture.test";
    const retry = vi.spyOn(m.adapter, "fetchByUid");
    await m.server.append(m.serverJunk, letter(target));
    const uids = await uidInFolder(m.server, m.serverJunk, target);
    expect(uids).toHaveLength(1);
    const lock = await m.server.getMailboxLock(m.serverJunk);
    try {
      const selected = m.server.mailbox;
      if (!selected) throw new Error("Junk was not selected");
      await m.recordRetry(uids[0]!, String(selected.uidValidity));
    } finally {
      lock.release();
    }

    await m.cycle();

    expect(retry).toHaveBeenCalledWith(junk, uids, expect.anything());
    const [stored] = await m.rows(target);
    expect(await m.placement(stored!.id)).toEqual([
      { desiredFolder: spam, observedFolder: junk, reconcileStatus: "reconciled" },
    ]);
    expect(await m.spamIds()).toEqual([stored!.id]);
  }, 60_000);
});


describe("provider Junk across worker modes", () => {
  const keyProvider = StaticKeyProvider.fromSecret(Buffer.alloc(32, 13));
  const closers: Array<() => Promise<void>> = [];
  let dbURL = "";

  const managed = workerDatabase("worker_junk");
  beforeAll(async () => { dbURL = await prepareIsolatedDb("trafficflow_worker_junk_e2e"); }, 60_000);
  beforeEach(async () => { await truncateAll(dbURL); }, ISOLATED_DB_RESET_BUDGET_MS);
  afterEach(async () => {
    for (const close of closers.splice(0)) {
      try { await close(); } catch { /* Finish closing the other fixture doors. */ }
    }
  }, ISOLATED_DB_RESET_BUDGET_MS);

  it.each(["Cloud", "self-hosted"])("keeps server Junk in Spam with folders off on a %s worker", async (door) => {
    const db = makeDb(door === "Cloud" ? managed.seed : dbURL);
    const cfg = imapCfg();
    const server = await rawClient(cfg);
    closers.push(() => server.logout());
    await server.mailboxCreate("Junk");

    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "Spam round trip" });
    const [mb] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: cfg.auth.user, organizeConsentedAt: new Date(),
    }).returning();
    const mailboxId = mb!.id;
    await db.insert(contacts).values({ accountId, address: "sender@fixture.test" });
    const enc = await keyProvider.encrypt(cfg.auth.pass);
    await db.insert(mailboxCredentials).values({
      mailboxId, accountId, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
      meta: { host: cfg.host, port: cfg.port, secure: false, user: cfg.auth.user },
    });

    const ctx = { db: dbFor(db, accountId), accountId, userId: null, requestId: "spam", now: () => new Date() };
    await setFoldersEnabled(ctx, true);
    await setMailboxFoldersEnabled(ctx, mailboxId, false);
    await setFoldersEnabled(ctx, false);

    const plane = door === "Cloud" ? fakePlane() : null;
    if (plane) {
      await new Promise<void>((resolve) => { plane.server.listen(0, "127.0.0.1", resolve); });
      closers.push(plane.close);
    }
    const worker = await startWorker({
      databaseUrl: plane ? managed.worker : dbURL, keyProvider, pollIntervalMs: 500, sentDomain: "trafficflow.test",
      organizer: { installId: "spam-round-trip", displayName: door, staleAfterMs: 60_000 },
      entitlements: plane ? { url: plane.url(), secret: "x".repeat(24) } : null,
    });
    closers.unshift(() => worker.stop());
    expect(worker.stats().parkedReader).toBe(plane ? "composed" : "absent");

    const provider = "provider-filed@fixture.test";
    const marked = "person-filed@fixture.test";
    await server.append("Junk", emlOf({ from: "provider@fixture.test", subject: "Provider spam", messageId: provider }));
    await server.append("INBOX", emlOf({ from: "sender@fixture.test", subject: "Personal verdict", messageId: marked }));

    const service = new MessageService();
    const spam = async () => (await service.list(ctx, { view: "quarantine" })).items.map(({ subject }) => subject).sort();
    await waitFor(async () => (await spam()).includes("Provider spam"), 30_000, "provider Junk in Spam");
    const inboxId = async () => (await db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.mailboxId, mailboxId), eq(messages.messageIdHeader, marked))))[0]?.id;
    await waitFor(async () => (await inboxId()) !== undefined, 30_000, "the letter to mark as Spam");
    const result = await service.move(ctx, (await inboxId())!, { folder: "ohmail/Quarantine" });
    expect("pending" in result).toBe(false);
    await waitFor(async () => (await uidInFolder(server, "Junk", marked)).length === 1, 30_000, "the Spam verdict in server Junk");
    expect(await uidInFolder(server, "INBOX", marked)).toHaveLength(0);

    await setFoldersEnabled(ctx, true);
    expect(await spam()).toEqual(["Personal verdict", "Provider spam"]);
    await setMailboxFoldersEnabled(ctx, mailboxId, true);
    expect(await spam()).toEqual(["Personal verdict", "Provider spam"]);
    expect(await uidInFolder(server, "Junk", provider)).toHaveLength(1);
    expect(await uidInFolder(server, "Junk", marked)).toHaveLength(1);
  }, 120_000);

});
