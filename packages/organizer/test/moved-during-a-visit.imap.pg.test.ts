import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ImapAdapter, OHMAIL_FOLDERS } from "@trafficflow/core/adapters/imap";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import {
  accounts,
  bindDb,
  folderState,
  mailboxes,
  messageBodies,
  messageInstances,
  messages,
  type Tx,
} from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { CONDSTORE_HOST, CONDSTORE_PORT, probeCondstore } from "../../core/test/adapters/_imapenv.js";
import { KnownSetCache } from "../src/known-set.js";
import { runSyncCycle, type SyncDeps } from "../src/sync.js";
import { forgetTrashProof, trashGonePass } from "../src/trash-gone.js";
import { FIXTURE_LEASE } from "./_door.js";
import { dbUrlFor } from "./_workerdb.js";

/**
 * A LETTER THAT LIES ON THE SERVER IS NEVER MARKED DELETED. A visit reads one folder after the other;
 * a letter moved meanwhile, out of a folder not read yet into one already read, is missed in both. The
 * real cycle on Postgres against Dovecot, with another mail client at work, on a server with and
 * without the MOVE command.
 */
const CONDSTORE = await probeCondstore();
const closers: Array<() => Promise<unknown>> = [];
beforeAll(async () => {
  await runMigrations(dbUrlFor(import.meta.url));
}, 120_000);
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const letter = (subject: string) =>
  [
    `Message-ID: <${subject.replaceAll(" ", "-")}.${randomUUID()}@fixture.invalid>`,
    "From: mara@fixture.invalid",
    "To: lio@fixture.invalid",
    `Subject: ${subject}`,
    "Date: Tue, 01 Dec 2026 10:01:00 +0000",
    "",
    `about ${subject}`,
    "",
  ].join("\r\n");

async function world(
  opts: {
    move?: boolean;
    /** Read a page at a time, as the managed worker asks for it or as a desktop does. */
    paged?: boolean | "desktop";
    folders?: Record<string, number>;
    role?: "organizer" | "reader";
    /** How many letters one visit may bring in. */
    batch?: number;
    /** The managed worker reads the cursors itself, before the visit. */
    bundle?: boolean;
    /** Leaves a gap of this many UIDs behind INBOX's first letters, for the pages after the first. */
    gap?: number;
  } = {},
) {
  const db = makeOwnedDb(dbUrlFor(import.meta.url));
  closers.push(() => db.close());
  const auth = {
    user: `t-${randomUUID()}@trafficflow.test`,
    pass: process.env.IMAP_CONDSTORE_PASS ?? "testpass-password",
  };
  const dial = async () => {
    const client = new ImapFlow({
      host: CONDSTORE_HOST,
      port: CONDSTORE_PORT,
      secure: false,
      auth,
      logger: false,
      disableAutoIdle: true,
    });
    client.on("error", () => undefined);
    closers.push(async () => {
      client.close();
    });
    await client.connect();
    // The servers without MOVE that people have offer no LIST-STATUS either.
    if (opts.move === false) for (const name of ["MOVE", "LIST-STATUS"]) client.capabilities.delete(name);
    return client;
  };
  const other = await dial();
  /** Copies made and expunged on the server: this many UIDs or more with no letter behind them. */
  const leaveGap = async (folder: string, uids: number) => {
    await other.mailboxOpen(folder);
    const { exists, uidNext } = other.mailbox as { exists: number; uidNext: number };
    for (let n = exists; n <= uids; n *= 2) await other.messageCopy("1:*", folder);
    await other.messageDelete(`${uidNext}:*`, { uid: true });
  };
  for (const [folder, count] of Object.entries(opts.folders ?? { INBOX: 3, Sent: 2, Alpha: 3, Delta: 3 })) {
    if (folder !== "INBOX") await other.mailboxCreate(folder);
    for (let n = 1; n <= count; n++) await other.append(folder, letter(`${folder} ${n}`));
    if (folder !== "INBOX" || opts.gap === undefined) continue;
    await leaveGap(folder, opts.gap);
    for (let n = 1; n <= 3; n++) await other.append(folder, letter(`${folder} far ${n}`));
  }
  const accountId = randomUUID();
  const tx = db.db as unknown as Tx;
  await tx.insert(accounts).values({ id: accountId, name: "moved during a visit" });
  const [box] = await tx
    .insert(mailboxes)
    .values({
      accountId,
      address: auth.user,
      provider: "imap",
      status: "connected",
      trashFolder: "Trash",
      junkFolder: "Junk",
    })
    .returning();
  const mailboxId = box!.id;

  /** Runs just before the visit opens this folder, once. */
  let before: { folder: string; act: () => Promise<unknown> } | null = null;
  let walks = 0;
  /** The folders in which letters were asked for one by one. */
  const askedIn: string[] = [];
  let adapter!: ImapAdapter;
  let wire!: ImapFlow;
  let known!: KnownSetCache;
  const repo = makeDrizzleRepo(bindDb(tx, { account: accountId }) as unknown as Tx);
  const attach = async () => {
    wire = await dial();
    const open = wire.getMailboxLock.bind(wire);
    wire.getMailboxLock = async (path, options) => {
      if (before !== null && path === before.folder) {
        const { act } = before;
        before = null;
        await act();
      }
      return open(path, options);
    };
    adapter = new ImapAdapter(
      { host: CONDSTORE_HOST, port: CONDSTORE_PORT, secure: false, auth, sentDomain: "trafficflow.test" },
      { client: wire, ...(opts.batch ? { maxBatchMessages: opts.batch } : {}) },
    );
    const walk = adapter.changesSince.bind(adapter);
    adapter.changesSince = async (...args) => {
      walks++;
      return walk(...args);
    };
    const held = adapter.uidsHeld.bind(adapter);
    adapter.uidsHeld = async (folder, ...rest) => {
      askedIn.push(folder);
      return held(folder, ...rest);
    };
    await adapter.connect();
    known = new KnownSetCache(mailboxId);
    known.paged = opts.paged !== undefined && opts.paged !== false;
  };
  await attach();

  /** One visit as a host makes it. Answers how often it walked the folders. */
  const visit = async (poll = true) => {
    walks = 0;
    const deps = {
      // The plain store, as every host hands it over: the cycle watches it itself.
      repo,
      adapter,
      accountId,
      mailboxId,
      storageCap: UNMETERED_STORAGE_CAP,
      knownSet: known,
      ...(opts.paged === true ? { startHistorySweep: poll } : {}),
      ...(opts.bundle
        ? {
            visit: {
              failures: await repo.listMessageFailures(mailboxId),
              folders: await repo.getMailboxFolders(mailboxId),
              operations: false,
              rescues: false,
              sweep: false,
              pending: false,
              junkFolder: "Junk",
              trashFolder: "Trash",
              sentFolder: "Sent",
            },
          }
        : {}),
      ...(opts.role === "organizer"
        ? { role: "organizer", writeAuthority: FIXTURE_LEASE, trustedAuthservIds: new Set<string>() }
        : { role: "reader", writeAuthority: { noLease: "reader" } }),
    } as unknown as SyncDeps;
    const { hasBacklog } = await runSyncCycle(deps);
    return { hasBacklog, walks };
  };
  const settle = async () => {
    for (let n = 1; n <= 30; n++) if (!(await visit()).hasBacklog) return;
    throw new Error("the mailbox never settled");
  };
  /**
   * Visits until the letter is there (`null`: is marked deleted). It may take three: Dovecot states a
   * change in its LIST one LIST late, so a folder that was left closed is opened a visit later. On the
   * way a letter that is still on the server is never marked.
   */
  const found = async (subject: string, folder: string | null) => {
    for (let n = 1; ; n++) {
      const { walks: looks } = await visit();
      const row = (await stored(subject))!;
      if (folder === null ? row.deletedAt !== null : row.folder === folder && row.deletedAt === null)
        return looks;
      if (folder !== null) expect(row.deletedAt, `${subject}, visit ${n}`).toBeNull();
      expect(n, `${subject} is not found`).toBeLessThan(4);
    }
  };
  const stored = async (subject: string) =>
    (
      await tx
        .select({
          id: messages.id,
          folder: sql<string>`${messages.nativeLocator}->>'folder'`,
          deletedAt: messages.deletedAt,
          text: messageBodies.text,
          withheld: messageBodies.withheldReason,
        })
        .from(messages)
        .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
        .where(and(eq(messages.mailboxId, mailboxId), eq(messages.subject, subject)))
    )[0];
  /**
   * Where a person finds the letter: the folder it is shown in, and every list with that name they can
   * open. The place the row names is not it: a list goes by the wanted folder (`materialize.ts`).
   */
  const shown = async (subject: string) => {
    const row = (await stored(subject))!;
    const folder = (await repo.getFolderState(row.id))?.desiredFolder ?? row.folder;
    const own = (await repo.getMailboxFolders(mailboxId)).map((entry) => entry.folder);
    const lists = new Set([
      ...own.filter((name) => name !== "Junk" && name !== "Trash"),
      "INBOX",
      ...OHMAIL_FOLDERS,
    ]);
    return { folder, lists: [...lists].filter((name) => name === folder && row.deletedAt === null) };
  };
  const inside = async <T>(folder: string, work: () => Promise<T>): Promise<T> => {
    const lock = await other.getMailboxLock(folder);
    try {
      return await work();
    } finally {
      lock.release();
    }
  };
  const uidOf = async (subject: string) =>
    String(((await other.search({ header: { subject } }, { uid: true })) as number[])[0]);
  return {
    tx,
    mailboxId,
    found,
    shown,
    leaveGap,
    accountId,
    other,
    visit,
    settle,
    stored,
    repo,
    adapter,
    askedIn,
    during: (folder: string, act: () => Promise<unknown>) => {
      before = { folder, act };
    },
    append: (folder: string, subject: string) => other.append(folder, letter(subject)),
    move: (folder: string, subject: string, to: string) =>
      inside(folder, async () => other.messageMove(await uidOf(subject), to, { uid: true })),
    copy: (folder: string, subject: string, to: string) =>
      inside(folder, async () => other.messageCopy(await uidOf(subject), to, { uid: true })),
    remove: (folder: string, subject: string) =>
      inside(folder, async () => other.messageDelete(await uidOf(subject), { uid: true })),
    /** The place of a letter on the server. */
    at: (folder: string, subject: string) =>
      inside(folder, async () => ({
        folder,
        ref: `${String((other.mailbox as { uidValidity: bigint }).uidValidity)}:${await uidOf(subject)}`,
      })),
    /** The bytes of a folder's letters, in order. */
    sources: (folder: string) =>
      inside(folder, async () => {
        const bytes: Buffer[] = [];
        for await (const m of other.fetch("1:*", { source: true, uid: true })) bytes.push(m.source!);
        return bytes;
      }),
    /** Every letter on the server, and where. */
    async server() {
      const at = new Map<string, string>();
      for (const { path } of await other.list()) {
        await inside(path, async () => {
          await other.mailboxOpen(path);
          if ((other.mailbox as { exists: number }).exists === 0) return;
          for await (const m of other.fetch("1:*", { envelope: true, uid: true }))
            at.set(m.envelope!.subject!, path);
        });
      }
      return at;
    },
    folders: async () => (await other.list()).map((entry) => entry.path),
    drop: () => known.drop("a test wrote the rows itself"),
    async reconnect() {
      await adapter.close();
      wire.close();
      await attach();
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

describe.skipIf(!CONDSTORE.ok).each([
  ["with MOVE", true],
  ["without MOVE", false],
] as const)("on a server %s", (_name, move) => {
  it.each(["Sent", "INBOX", "Alpha"])(
    "a letter moved into %s while a visit runs is found there by that visit",
    async (to) => {
      const w = await world({ move });
      await w.settle();
      const { id } = (await w.stored("Delta 2"))!;
      // Every other folder is read by now: Delta comes last.
      await w.append("Delta", "opens Delta");
      w.during("Delta", () => w.move("Delta", "Delta 2", to));
      await w.found("Delta 2", to);
      await w.settle();
      expect(await w.stored("Delta 2")).toMatchObject({ id, folder: to, deletedAt: null });
    },
  );

  it("a letter moved into a folder just made is found there", async () => {
    const w = await world({ move });
    await w.settle();
    const { id } = (await w.stored("INBOX 2"))!;
    await w.other.mailboxCreate("Made today");
    await w.move("INBOX", "INBOX 2", "Made today");
    await w.found("INBOX 2", "Made today");
    expect((await w.stored("INBOX 2"))!.id).toBe(id);
  });

  it("a letter that is really gone is marked deleted by the visit that misses it", async () => {
    const w = await world({ move });
    await w.settle();
    await w.remove("Delta", "Delta 2");
    expect(await w.found("Delta 2", null), "one more look, and no third").toBe(2);
    expect((await w.visit()).walks).toBe(1);
  });
});

describe.skipIf(!CONDSTORE.ok)("a letter is listed where it lies", () => {
  const copied = "whose copy in Delta goes too";
  const nameless = "without a Message-ID";
  it.each([
    // `during`: the letter goes just before this folder is opened, so its new place may be met first.
    { from: "Alpha", to: "INBOX", kind: copied, list: "INBOX" },
    { from: "INBOX", to: "Alpha", kind: copied, list: "Alpha" },
    { from: "INBOX", to: "Alpha", kind: copied, list: "Alpha", during: "Alpha" },
    { from: "INBOX", to: "Junk", kind: copied, list: "ohmail/Quarantine" },
    { from: "INBOX", to: "Junk", kind: copied, list: "ohmail/Quarantine", during: "Junk" },
    { from: "INBOX", to: "Junk", kind: nameless, list: "ohmail/Quarantine" },
    { from: "INBOX", to: "Junk", kind: nameless, list: "ohmail/Quarantine", during: "Junk" },
    { from: "Junk", to: "INBOX", kind: nameless, list: "INBOX" },
  ])("$from to $to, $kind, during $during", async ({ from, to, kind, list, during }) => {
    const w = await world({ move: false, folders: { INBOX: 2, Sent: 1, Junk: 1, Alpha: 1, Delta: 1 } });
    const raw = letter("wanderer");
    await w.other.append(from, kind === nameless ? raw.replace(/^Message-ID:.*\r\n/im, "") : raw);
    await w.settle();
    if (kind === copied) {
      await w.copy(from, "wanderer", "Delta");
      await w.visit();
      await w.visit();
      const known = await w.tx
        .select()
        .from(messageInstances)
        .where(eq(messageInstances.messageId, (await w.stored("wanderer"))!.id));
      expect(known).toHaveLength(2);
    }
    const go = async () => {
      if (kind === copied) await w.remove("Delta", "wanderer");
      await w.move(from, "wanderer", to);
    };
    if (during) {
      if (during !== "INBOX") await w.append(during, "opens it");
      w.during(during, go);
    } else await go();
    for (let n = 0; n < 3; n++) await w.visit();
    // The folder it came from goes, and with it a list that would still name it.
    if (from === "Alpha") {
      await w.other.mailboxOpen("INBOX");
      await w.other.mailboxDelete("Alpha");
    }
    await w.reconnect();
    for (let n = 0; n < 3; n++) await w.visit();
    expect(await w.stored("wanderer")).toMatchObject({ folder: to, deletedAt: null });
    expect(await w.shown("wanderer")).toEqual({ folder: list, lists: [list] });
  });
});

describe.skipIf(!CONDSTORE.ok)("a mailbox at work on something larger", () => {
  it("a folder the provider renumbered, larger than a batch and one letter short, is read once and settles", async () => {
    const w = await world({ batch: 4, folders: { INBOX: 2, Sent: 1, Delta: 12 } });
    await w.settle();
    await w.visit();
    const kept = await w.sources("Delta");
    // A new UIDVALIDITY is a second younger at the least.
    await new Promise((done) => setTimeout(done, 1_100));
    await w.other.mailboxOpen("INBOX");
    await w.other.mailboxDelete("Delta");
    await w.other.mailboxCreate("Delta");
    for (const source of kept.slice(1)) await w.other.append("Delta", source);
    await w.settle();
    await w.settle();
    const rows = await w.tx
      .select({ subject: messages.subject, deletedAt: messages.deletedAt })
      .from(messages)
      .where(and(eq(messages.mailboxId, w.mailboxId), sql`${messages.nativeLocator}->>'folder' = 'Delta'`));
    expect(rows.filter((row) => row.deletedAt === null)).toHaveLength(11);
    expect(rows.filter((row) => row.deletedAt !== null).map((row) => row.subject)).toEqual(["Delta 1"]);
  }, 60_000);

  it("a folder read by the page takes in new letters past the first page while one is missing", async () => {
    const w = await world({ paged: true, folders: { INBOX: 5, Sent: 1, Alpha: 2 } });
    await w.settle();
    for (const n of [1, 2, 3]) await w.append("INBOX", `near ${n}`);
    await w.leaveGap("INBOX", 512);
    for (const n of [1, 2, 3]) await w.append("INBOX", `far ${n}`);
    await w.remove("INBOX", "INBOX 2");
    let visits = 0;
    while ((await w.visit(visits++ === 0)).hasBacklog)
      expect(visits, "the visits come to an end").toBeLessThan(8);
    const rows = await w.tx
      .select({ subject: messages.subject, deletedAt: messages.deletedAt })
      .from(messages)
      .where(and(eq(messages.mailboxId, w.mailboxId), sql`${messages.nativeLocator}->>'folder' = 'INBOX'`));
    expect(rows.filter((row) => row.deletedAt === null)).toHaveLength(10);
    expect(rows.filter((row) => row.deletedAt !== null).map((row) => row.subject)).toEqual(["INBOX 2"]);
  });

  it("the poll of a desktop reads a large mailbox once, also when one of its newest letters is gone", async () => {
    const w = await world({ paged: "desktop", gap: 1200, folders: { INBOX: 5, Sent: 1, Alpha: 2 } });
    const poll = async () => {
      for (let visits = 1; ; visits++) if (!(await w.visit()).hasBacklog) return visits;
    };
    await poll();
    const quiet = await poll();
    expect(quiet, "more than one page").toBeGreaterThan(2);
    await w.remove("INBOX", "INBOX far 3");
    expect(await poll()).toBe(quiet);
    expect((await w.stored("INBOX far 3"))!.deletedAt).not.toBeNull();
    expect(await poll()).toBe(quiet);
  });

  it("only a letter deleted in ohmail has the whole Trash asked again when it loses its place", async () => {
    const w = await world({ folders: { INBOX: 3, Trash: 0, Delta: 3 } });
    await w.settle();
    /** As a delete in ohmail leaves it; `copy`: another copy of it is still known in Delta. */
    const press = async (subject: string, copy: boolean) => {
      const { id } = (await w.stored(subject))!;
      if (copy) await w.copy("Delta", subject, "Trash");
      else await w.move("Delta", subject, "Trash");
      const set = { desiredFolder: "Trash", observedFolder: "Trash", trashedFrom: "Delta" };
      await w.tx
        .update(folderState)
        .set({ reconcileStatus: "reconciled", ...set })
        .where(eq(folderState.messageId, id));
      await w.tx
        .update(messages)
        .set({ deletedAt: new Date(), ...(copy ? {} : { nativeLocator: await w.at("Trash", subject) }) })
        .where(eq(messages.id, id));
      if (!copy) await w.tx.delete(messageInstances).where(eq(messageInstances.messageId, id));
    };
    const inTrash = async () =>
      (await w.repo.listTrashParked!(w.accountId, w.mailboxId, { folder: "Trash", limit: 9 })).length;
    await press("Delta 1", false);
    await press("Delta 2", true);
    w.drop();
    for (let n = 0; n < 4; n++) await w.visit();
    expect(await inTrash()).toBe(1);

    w.askedIn.length = 0;
    await w.remove("INBOX", "INBOX 2");
    await w.found("INBOX 2", null);
    await w.visit();
    expect(w.askedIn).toEqual([]);

    // Its last copies go at once, in Trash and in Delta.
    await w.remove("Trash", "Delta 2");
    await w.remove("Delta", "Delta 2");
    for (let n = 0; n < 4; n++) await w.visit();
    expect(
      await w.tx
        .select()
        .from(messageInstances)
        .where(eq(messageInstances.messageId, (await w.stored("Delta 2"))!.id)),
    ).toEqual([]);
    expect(await inTrash(), "the other one is still there").toBe(1);
  });

  it("a letter taken out of Junk leaves the list of Spam", async () => {
    const w = await world({ folders: { INBOX: 2, Junk: 3 } });
    await w.settle();
    await w.visit();
    await w.remove("Junk", "Junk 2");
    await w.found("Junk 2", null);
    expect((await w.stored("Junk 1"))!.deletedAt).toBeNull();
  });

  const junkLost: Array<[string, (w: World) => Promise<void>]> = [
    [
      "the letter's copy in Junk is deleted",
      async (w) => {
        await w.remove("Junk", "wanderer");
      },
    ],
    [
      "the Junk folder is removed",
      async (w) => {
        await w.other.mailboxOpen("INBOX");
        await w.other.mailboxDelete("Junk");
      },
    ],
    [
      "the Junk folder is renumbered",
      async (w) => {
        // A new UIDVALIDITY is a second younger at the least.
        await new Promise((done) => setTimeout(done, 1_100));
        await w.other.mailboxOpen("INBOX");
        await w.other.mailboxDelete("Junk");
        await w.other.mailboxCreate("Junk");
      },
    ],
  ];
  it.each(junkLost)("%s, the letter leaves the list of Spam", async (_what, go) => {
    const w = await world({ folders: { INBOX: 1, Junk: 1, Delta: 2 } });
    await w.settle();
    await w.append("Junk", "wanderer");
    await w.settle();
    await w.copy("Junk", "wanderer", "Delta");
    await w.settle();
    expect((await w.shown("wanderer")).folder, "the copy in Junk still lists it in Spam").toBe(
      "ohmail/Quarantine",
    );
    await go(w);
    for (let n = 0; n < 4; n++) await w.visit();
    expect((await w.shown("wanderer")).folder, "the letter left the Spam list").toBe("Delta");
  });

  it("A letter I marked as Spam stays in Spam when an older copy turns up", async () => {
    const w = await world({ folders: { INBOX: 1, Junk: 1, Delta: 1, Echo: 1 } });
    await w.settle();
    // The letter lies in Delta; another client copied it to Echo and then to Junk, so the
    // copy in Echo is the older of the two that survive the copy in Delta going.
    await w.append("Delta", "wanderer");
    await w.settle();
    await w.copy("Delta", "wanderer", "Echo");
    await w.settle();
    await w.copy("Delta", "wanderer", "Junk");
    await w.settle();
    const { id } = (await w.stored("wanderer"))!;
    // The person marks the letter as Spam: their own decision, settled, ohmail's Spam
    // lying physically in Junk — the copy there is theirs.
    await w.tx
      .update(folderState)
      .set({
        reconcileStatus: "reconciled",
        lastSetBy: "us",
        desiredFolder: "ohmail/Quarantine",
        observedFolder: "Junk",
      })
      .where(eq(folderState.messageId, id));
    expect((await w.shown("wanderer")).folder, "the letter is in the person's Spam").toBe(
      "ohmail/Quarantine",
    );
    // The copy in Delta goes; the older copy in Echo becomes the letter's place.
    await w.remove("Delta", "wanderer");
    for (let n = 0; n < 4; n++) await w.visit();
    expect((await w.shown("wanderer")).folder, "the letter I marked as Spam stays in Spam").toBe(
      "ohmail/Quarantine",
    );
    expect((await w.stored("wanderer"))!.deletedAt).toBeNull();
  });

  it("an Undo still on its way keeps its folder", async () => {
    const w = await world({ folders: { INBOX: 2, Delta: 3 } });
    await w.settle();
    // Another client holds a copy in INBOX, so a copy survives whatever loses its place.
    await w.copy("Delta", "Delta 1", "INBOX");
    await w.visit();
    await w.visit();
    const { id } = (await w.stored("Delta 1"))!;
    // What an unfinished Undo leaves: the delete's move never landed, the row went back to the
    // letter's own folder and stays pending, its origin the mark.
    await w.tx
      .update(folderState)
      .set({
        reconcileStatus: "pending",
        lastSetBy: "us",
        desiredFolder: "Delta",
        observedFolder: "Delta",
        trashedFrom: "Delta",
      })
      .where(eq(folderState.messageId, id));
    // Its place in Delta goes; the copy in INBOX is promoted.
    await w.remove("Delta", "Delta 1");
    for (let n = 0; n < 4; n++) await w.visit();
    expect((await w.repo.getFolderState(id))!.desiredFolder, "the Undo's folder stands").toBe("Delta");
  });

  it("My Undo brings the letter back from Trash although another copy lies elsewhere", async () => {
    const w = await world({ role: "organizer", folders: { INBOX: 1, Alpha: 1, Delta: 1, Trash: 0 } });
    await w.settle();
    // The letter lies in Alpha; another client holds a copy in Delta.
    await w.append("Alpha", "wanderer");
    await w.settle();
    await w.copy("Alpha", "wanderer", "Delta");
    await w.settle();
    const { id } = (await w.stored("wanderer"))!;
    // The delete's move lands with its answer lost, and the visit that misses the copy in
    // Alpha forgets its place: the copy in Delta becomes the letter's place.
    const alpha = await w.at("Alpha", "wanderer");
    await w.move("Alpha", "wanderer", "Trash");
    await w.repo.forgetInstanceAt(w.mailboxId, alpha);
    // What the Undo leaves: the row back at the letter's own folder, pending, its origin the mark.
    await w.tx
      .update(folderState)
      .set({
        reconcileStatus: "pending",
        lastSetBy: "us",
        desiredFolder: "Alpha",
        observedFolder: "Alpha",
        trashedFrom: "Alpha",
      })
      .where(eq(folderState.messageId, id));
    for (let n = 0; n < 4; n++) await w.visit();
    expect((await w.stored("wanderer"))!.folder, "the Undo brought the letter back to Alpha").toBe("Alpha");
    expect((await w.stored("wanderer"))!.deletedAt).toBeNull();
    expect(await w.shown("wanderer")).toEqual({ folder: "Alpha", lists: ["Alpha"] });
    await w.other.mailboxOpen("Trash");
    expect(
      (await w.other.search({ header: { subject: "wanderer" } }, { uid: true })) as number[],
      "no copy of the letter stays in Trash",
    ).toHaveLength(0);
  });

  it("My Undo brings the letter back from its other copy, with nothing in Trash", async () => {
    const w = await world({ role: "organizer", folders: { INBOX: 1, Alpha: 1, Delta: 1, Trash: 0 } });
    await w.settle();
    // The letter lies in Alpha; another client holds a copy in Delta.
    await w.append("Alpha", "wanderer");
    await w.settle();
    await w.copy("Alpha", "wanderer", "Delta");
    await w.settle();
    const { id } = (await w.stored("wanderer"))!;
    // The delete's move lands and nothing stays in Trash afterwards: the original is gone for
    // good. The copy in Delta becomes the letter's place, and the Undo leaves the row back at
    // the letter's own folder.
    const alpha = await w.at("Alpha", "wanderer");
    await w.move("Alpha", "wanderer", "Trash");
    await w.remove("Trash", "wanderer");
    await w.repo.forgetInstanceAt(w.mailboxId, alpha);
    await w.tx
      .update(folderState)
      .set({
        reconcileStatus: "pending",
        lastSetBy: "us",
        desiredFolder: "Alpha",
        observedFolder: "Alpha",
        trashedFrom: "Alpha",
      })
      .where(eq(folderState.messageId, id));
    for (let n = 0; n < 4; n++) await w.visit();
    expect((await w.shown("wanderer")).folder, "where the Undo wants it").toBe("Alpha");
    expect((await w.stored("wanderer"))!.folder, "carried out on the server").toBe("Alpha");
    expect((await w.stored("wanderer"))!.deletedAt).toBeNull();
  });

  it.each([
    ["the Ohbox", "INBOX"],
    ["the same folder again", "Alpha"],
  ])(
    "I file the letter in %s while my Undo still looks for it in Trash: it is there",
    async (_name, wish) => {
      const w = await world({ role: "organizer", folders: { INBOX: 1, Alpha: 1, Delta: 1, Trash: 0 } });
      await w.settle();
      await w.append("Alpha", "wanderer");
      await w.settle();
      await w.copy("Alpha", "wanderer", "Delta");
      await w.settle();
      const { id } = (await w.stored("wanderer"))!;
      const alpha = await w.at("Alpha", "wanderer");
      await w.move("Alpha", "wanderer", "Trash");
      await w.remove("Trash", "wanderer");
      await w.repo.forgetInstanceAt(w.mailboxId, alpha);
      const say = (row: Partial<typeof folderState.$inferInsert>) =>
        w.tx.update(folderState).set(row).where(eq(folderState.messageId, id));
      await say({
        reconcileStatus: "pending",
        lastSetBy: "us",
        desiredFolder: "Alpha",
        observedFolder: "Alpha",
        trashedFrom: "Alpha",
      });
      // The press lands after the pass has read the row, while Trash is being asked.
      const ask = w.adapter.findLetters!.bind(w.adapter);
      let pressed = false;
      w.adapter.findLetters = async (...asked) => {
        if (!pressed) {
          pressed = true;
          await say({
            desiredFolder: wish,
            observedFolder: "Alpha",
            reconcileStatus: "pending",
            trashedFrom: null,
          });
        }
        return ask(...asked);
      };
      for (let n = 0; n < 4; n++) await w.visit();
      expect(pressed, "Trash was never asked").toBe(true);
      expect((await w.shown("wanderer")).folder, "the later press").toBe(wish);
      expect((await w.stored("wanderer"))!.folder, "carried out on the server").toBe(wish);
    },
  );

  it("a letter deleted behind the cursor of a two-row Trash walk is gone after the next visits, while more letters are deleted on every visit", async () => {
    const w = await world({ folders: { INBOX: 1, Trash: 0, Delta: 6 } });
    await w.settle();
    // Role by id keeps the geometry fixed though ids are random: the two smallest are the letters
    // deleted behind the cursor, the four larger ones keep the walk paging.
    const byId = (
      await Promise.all(
        [1, 2, 3, 4, 5, 6].map(async (n) => ({
          subject: `Delta ${n}`,
          id: (await w.stored(`Delta ${n}`))!.id,
        })),
      )
    ).sort((a, b) => (a.id < b.id ? -1 : 1));
    const behind = byId.slice(0, 2);
    const walking = byId.slice(2);
    /** A landed delete's park, as a delete in ohmail leaves it: the copy lies in Trash, held. */
    const press = async ({ subject, id }: { subject: string; id: string }) => {
      await w.move("Delta", subject, "Trash");
      await w.tx
        .update(folderState)
        .set({
          reconcileStatus: "reconciled",
          desiredFolder: "Trash",
          observedFolder: "Trash",
          trashedFrom: "Delta",
        })
        .where(eq(folderState.messageId, id));
      await w.tx
        .update(messages)
        .set({ deletedAt: new Date(), nativeLocator: await w.at("Trash", subject) })
        .where(eq(messages.id, id));
      await w.tx.delete(messageInstances).where(eq(messageInstances.messageId, id));
    };
    /** Deleted in ohmail behind the walk's cursor: its copy in Delta goes, the park stands at that copy. */
    const lose = async ({ subject, id }: { subject: string; id: string }) => {
      await w.remove("Delta", subject);
      await w.tx
        .update(folderState)
        .set({
          reconcileStatus: "reconciled",
          desiredFolder: "Trash",
          observedFolder: "Trash",
          trashedFrom: "Delta",
        })
        .where(eq(folderState.messageId, id));
      await w.tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, id));
      await w.tx.delete(messageInstances).where(eq(messageInstances.messageId, id));
    };
    // The pass reads its keys between visits, and the adapter still holds the last visit's STATUS
    // of the empty Trash: read them fresh, or the walk compares a stale picture.
    const keysOf = w.adapter.folderKeys.bind(w.adapter);
    w.adapter.folderKeys = (folder, opts) => keysOf(folder, { ...opts, fresh: true });
    const walk = () =>
      trashGonePass({
        repo: w.repo,
        adapter: w.adapter,
        accountId: w.accountId,
        mailboxId: w.mailboxId,
        page: 2,
        write: (fn) => w.repo.transaction(fn),
      });
    for (const row of walking) await press(row);
    await walk();
    await lose(behind[0]!);
    // As the cycle does it when it records a delete's place gone.
    forgetTrashProof(w.adapter);
    await walk();
    await lose(behind[1]!);
    forgetTrashProof(w.adapter);
    await walk();
    await walk();
    await walk();
    const parked = (
      await w.repo.listTrashParked!(w.accountId, w.mailboxId, { folder: "Trash", limit: 9 })
    ).map((r) => r.messageId);
    for (const { id } of behind) expect(parked, "the letter left the list of Trash").not.toContain(id);
  });

  it("two letters deleted at once, one on a later page of INBOX, are gone after one poll", async () => {
    const w = await world({
      paged: true,
      bundle: true,
      gap: 1_024,
      folders: { INBOX: 3, Sent: 1, Delta: 3 },
    });
    const poll = async () => {
      for (let first = true; (await w.visit(first)).hasBacklog; first = false);
    };
    for (let n = 0; n < 4; n++) await poll();
    await w.remove("INBOX", "INBOX far 2");
    await w.remove("Delta", "Delta 2");
    await poll();
    expect((await w.stored("Delta 2"))!.deletedAt).not.toBeNull();
    expect((await w.stored("INBOX far 2"))!.deletedAt).not.toBeNull();
  }, 60_000);
});

/** Moves, deletes and arrivals between visits and in their middle, the same ones for the same seed. */
describe.skipIf(!CONDSTORE.ok)("whatever another mail client does", () => {
  it.each([
    [1, false],
    [5, false],
    [6, false],
    [3, true],
    [4, true],
  ])(
    "run %i, letters read a page at a time: %s",
    async (seed, paged) => {
      let x = (seed * 2654435761) >>> 0;
      const below = (n: number) => {
        x ^= x << 13;
        x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5;
        x >>>= 0;
        return x % n;
      };
      const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
      const w = await world({ paged, folders: { INBOX: 4, Sent: 3, Alpha: 4, Delta: 4 } });
      await w.settle();
      const done: string[] = [];
      const check = async (visits: string) => {
        const server = await w.server();
        for (const [subject, folder] of server) {
          const row = await w.stored(subject);
          expect(
            row === undefined || row.deletedAt === null,
            `${visits}: ${subject} lies in ${folder}\n${done.join("\n")}`,
          ).toBe(true);
        }
        return server;
      };
      for (let step = 0; step < 24; step++) {
        const [subject, from] = pick([...(await w.server())]);
        const to = pick((await w.folders()).filter((folder) => folder !== from));
        const what = pick(["move", "during", "during", "during", "remove", "arrive", "reconnect"]);
        done.push(`${step} ${what} ${subject}: ${from} -> ${to}`);
        if (what === "move") await w.move(from, subject, to);
        if (what === "during") w.during(pick(await w.folders()), () => w.move(from, subject, to));
        if (what === "remove") await w.remove(from, subject);
        if (what === "arrive") await w.append(from, `new ${step}`);
        if (what === "reconnect") await w.reconnect();
        expect((await w.visit()).walks).toBeLessThanOrEqual(2);
        await check(`after step ${step}`);
      }
      await w.settle();
      await w.settle();
      const server = await check("at the end");
      const rows = await w.tx
        .select({
          subject: messages.subject,
          deletedAt: messages.deletedAt,
          folder: sql<string>`${messages.nativeLocator}->>'folder'`,
        })
        .from(messages)
        .where(eq(messages.mailboxId, w.mailboxId));
      expect(
        rows
          .filter((row) => row.deletedAt === null)
          .map((row) => [row.subject, row.folder])
          .sort(),
        done.join("\n"),
      ).toEqual([...server].sort());
    },
    60_000,
  );
});

describe.skipIf(!CONDSTORE.ok)(
  "letters an older version marked deleted though they lie in Sent or Junk",
  () => {
    /** What that version left: the letter there on the server, its row marked and emptied, the place only noted. */
    async function lose(w: World, subject: string, to = "Sent") {
      const { id } = (await w.stored(subject))!;
      await w.move("Delta", subject, to);
      const at = await w.at(to, subject);
      await w.tx.delete(messageInstances).where(eq(messageInstances.messageId, id));
      await w.tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, id));
      await w.tx
        .update(messageBodies)
        .set({ text: "", html: null, withheldReason: "expunged" })
        .where(eq(messageBodies.messageId, id));
      await w.repo.recordInstance(id, at);
    }

    it("come back with their text, and only those", async () => {
      // More than one step brings back.
      const lost = Array.from({ length: 12 }, (_, n) => `Delta ${n + 1}`);
      const [pressed, voided, purged] = [13, 14, 15].map((n) => `Delta ${n}`) as [string, string, string];
      const w = await world({ folders: { INBOX: 1, Sent: 2, Junk: 1, Delta: 15 } });
      await w.settle();
      for (const [n, subject] of lost.entries()) await lose(w, subject, n % 4 === 0 ? "Junk" : "Sent");
      for (const subject of [pressed, voided, purged]) await lose(w, subject);
      // Deleted by the person: one filed to Trash, one whose move found the letter gone already.
      const state = async (subject: string, set: Partial<typeof folderState.$inferInsert>) => {
        await w.tx
          .update(folderState)
          .set({ reconcileStatus: "reconciled", ...set })
          .where(eq(folderState.messageId, (await w.stored(subject))!.id));
      };
      await state(pressed, { desiredFolder: "Trash", observedFolder: "Trash", trashedFrom: "Delta" });
      await state(voided, { desiredFolder: "Delta", observedFolder: "Delta", trashedFrom: "Delta" });
      // And one the server no longer holds.
      await w.remove("Sent", purged);
      w.drop();
      await w.reconnect();

      // A letter comes in once INBOX is read: it is not kept waiting for the rest of them.
      w.during("Sent", () => w.append("INBOX", "fresh"));
      await w.visit();
      const back = await Promise.all(
        lost.map(async (subject) => (await w.stored(subject))!.deletedAt === null),
      );
      // One step of five, of which one may be the letter the server no longer holds.
      expect([4, 5]).toContain(back.filter(Boolean).length);
      await w.visit();
      expect((await w.stored("fresh"))!.folder).toBe("INBOX");
      await w.visit();
      for (const [n, subject] of lost.entries()) {
        expect(await w.stored(subject), subject).toMatchObject({
          folder: n % 4 === 0 ? "Junk" : "Sent",
          deletedAt: null,
          withheld: null,
        });
        expect((await w.stored(subject))!.text).toContain(`about ${subject}`);
      }
      for (const subject of [pressed, voided, purged])
        expect((await w.stored(subject))!.deletedAt, subject).not.toBeNull();
    }, 60_000);
  },
);
