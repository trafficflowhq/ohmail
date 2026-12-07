import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { changeLog, folderState, mailboxes, messageInstances, messages } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { realPgAvailable } from "@trafficflow/db/testing";
import { dbFor, MessageService, type Db } from "@trafficflow/services/mail";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

const dbUrl = dbUrlFor(import.meta.url);
const pgAvailable = await realPgAvailable(dbUrl);
const spam = "ohmail/Quarantine";
const trash = "Trash";

const providers = [
  { provider: "Gmail", junk: "[Gmail]/Spam" },
  { provider: "Dovecot", junk: "INBOX/Spam" },
];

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
      cycle: () =>
        runSyncCycle({
          repo: h.repo,
          adapter: h.adapter,
          accountId: h.accountId,
          mailboxId: h.mailboxId,
          storageCap: UNMETERED_STORAGE_CAP,
          role: "organizer",
          writeAuthority: FIXTURE_LEASE,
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
