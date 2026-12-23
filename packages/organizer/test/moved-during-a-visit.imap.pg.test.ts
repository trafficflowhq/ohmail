import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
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
    paged?: boolean;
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
    await adapter.connect();
    known = new KnownSetCache(mailboxId);
    known.paged = opts.paged === true;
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
      ...(opts.paged ? { startHistorySweep: poll } : {}),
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
    leaveGap,
    accountId,
    other,
    visit,
    settle,
    stored,
    repo,
    during: (folder: string, act: () => Promise<unknown>) => {
      before = { folder, act };
    },
    append: (folder: string, subject: string) => other.append(folder, letter(subject)),
    move: (folder: string, subject: string, to: string) =>
      inside(folder, async () => other.messageMove(await uidOf(subject), to, { uid: true })),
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

  it("a letter taken out of Junk leaves the list of Spam", async () => {
    const w = await world({ folders: { INBOX: 2, Junk: 3 } });
    await w.settle();
    await w.visit();
    await w.remove("Junk", "Junk 2");
    await w.found("Junk 2", null);
    expect((await w.stored("Junk 1"))!.deletedAt).toBeNull();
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
