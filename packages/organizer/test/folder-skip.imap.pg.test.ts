import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it } from "vitest";
import { ImapAdapter, newImapTurnDiagnostics } from "@trafficflow/core/adapters/imap";
import { FOLDER_SWEEP_MS } from "../../core/src/adapters/folder-skip.js";
import type { FolderSkipPort } from "@trafficflow/core/adapters/imap-types";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import {
  accounts,
  bindDb,
  folderState,
  mailboxes,
  messageInstances,
  messages,
  type Tx,
} from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { CONDSTORE_HOST, CONDSTORE_PORT, probeCondstore } from "../../core/test/adapters/_imapenv.js";
import { KNOWN_WORKING_PAGE_ROWS, KnownSetCache, watchKnownSet } from "../src/known-set.js";
import { runSyncCycle, type SyncDeps } from "../src/sync.js";
import { FIXTURE_DOOR, FIXTURE_LEASE } from "./_door.js";
import { dbUrlFor } from "./_workerdb.js";

/**
 * A LARGE MAILBOX'S VISIT LEAVES UNCHANGED FOLDERS CLOSED, AND STILL FINDS EVERYTHING. The real cycle
 * on Postgres against Dovecot, the mailbox held to pages as one above the paging threshold is. Another
 * mail client changes something; the next visit, or the bounded full read where the server hides the
 * change, must bring it into the store.
 */
const CONDSTORE = await probeCondstore();
const FOLDERS = ["Alpha", "Beta", "Gamma", "Delta"];
const MINUTE = 60_000;
const closers: Array<() => Promise<unknown>> = [];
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

/** The servers the hosted worker meets, by the host the adapter is told; the mail itself is Dovecot's. */
const PROVIDERS = {
  dovecot: { host: CONDSTORE_HOST, condstore: true, listStatus: true },
  "a server without LIST-STATUS": { host: "imap.fixture.invalid", condstore: true, listStatus: false },
  microsoft: { host: "outlook.office365.com", condstore: false, listStatus: false },
} as const;
type Provider = keyof typeof PROVIDERS;

async function world(
  opts: {
    provider?: Provider;
    mode?: "shadow" | "on" | "off";
    folders?: Record<string, number>;
    twoPages?: string;
    role?: "organizer" | "reader";
  } = {},
) {
  const provider = PROVIDERS[opts.provider ?? "dovecot"];
  const db = makeOwnedDb(dbUrlFor(import.meta.url));
  closers.push(() => db.close());
  const auth = {
    user: `t-${randomUUID()}@trafficflow.test`,
    pass: process.env.IMAP_CONDSTORE_PASS ?? "testpass-password",
  };
  const dial = () => {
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
    return client;
  };
  const other = dial();
  await other.connect();
  const seeds = opts.folders ?? { INBOX: 3, Alpha: 3, Beta: 3, Gamma: 3, Delta: 3 };
  for (const [folder, count] of Object.entries(seeds)) {
    if (folder !== "INBOX") await other.mailboxCreate(folder);
    for (let n = 1; n <= count; n++) await other.append(folder, letter(`${folder} ${n}`));
    if (folder !== opts.twoPages) continue;
    // Copies made and expunged on the server leave the folder's last letters a page further on.
    await other.mailboxOpen(folder);
    for (let uids = count; uids <= KNOWN_WORKING_PAGE_ROWS; uids *= 2) await other.messageCopy("1:*", folder);
    await other.messageDelete(`${count + 1}:*`, { uid: true });
    for (let n = 1; n <= 3; n++) await other.append(folder, letter(`${folder} far ${n}`));
  }
  const accountId = randomUUID();
  const tx = db.db as unknown as Tx;
  await tx.insert(accounts).values({ id: accountId, name: "folder skip" });
  const [box] = await tx
    .insert(mailboxes)
    .values({ accountId, address: auth.user, provider: "imap", status: "connected" })
    .returning();
  const mailboxId = box!.id;

  const state = {
    now: Date.now(),
    /** The host's steady clock: it never runs backwards, whatever the wall clock does. */
    steady: 1_000,
    mode: opts.mode ?? "on",
    notes: [] as string[],
    /** Folder → what the LIST goes on stating for it. */
    stale: new Map<string, object>(),
    /** How many letters one visit may bring in. */
    batch: 200,
    /** Runs once, between the LIST's answer and the first folder opened. */
    afterList: null as null | (() => Promise<void>),
  };
  const count = (event: string) => state.notes.filter((note) => note === event).length;
  const port: FolderSkipPort = {
    mode: () => (state.mode === "off" ? "shadow" : state.mode),
    note: (event) => {
      state.notes.push(event);
    },
    now: () => state.steady,
    memory: { swept: new Map(), proofs: new Map() },
  };
  let adapter!: ImapAdapter;
  let wire!: ImapFlow;
  let known!: KnownSetCache;
  let repo!: ReturnType<typeof makeDrizzleRepo>;
  const attach = async () => {
    wire = dial();
    await wire.connect();
    const list = wire.list.bind(wire);
    wire.list = async (options) => {
      const listed = (await list(options)).map((entry) =>
        entry.status && state.stale.has(entry.path)
          ? { ...entry, status: { ...entry.status, ...state.stale.get(entry.path) } }
          : entry,
      );
      const then = state.afterList;
      state.afterList = null;
      await then?.();
      return listed;
    };
    if (!provider.listStatus) wire.capabilities.delete("LIST-STATUS");
    if (!provider.condstore) wire.capabilities.delete("CONDSTORE");
    adapter = new ImapAdapter(
      { host: provider.host, port: 993, secure: false, auth, sentDomain: "trafficflow.test" },
      {
        client: wire,
        nowMs: () => state.now,
        capabilityOverrides: { condstore: provider.condstore },
        ...(state.mode === "off" ? {} : { folderSkip: port }),
      },
    );
    await adapter.connect();
    if (opts.role === "organizer") await adapter.ensureFolders(FIXTURE_DOOR);
    known = new KnownSetCache(mailboxId);
    known.paged = true;
    repo = makeDrizzleRepo(bindDb(tx, { account: accountId }) as unknown as Tx);
  };
  await attach();

  /** One full visit. `opened` counts the SELECTs it sent. */
  const visit = async (poll = true) => {
    known.beginCycle();
    const imapTurn = { ...newImapTurnDiagnostics(), commitMs: 0, distinctCreates: 0 };
    const deps = {
      repo: watchKnownSet(repo, known),
      adapter,
      accountId,
      mailboxId,
      storageCap: UNMETERED_STORAGE_CAP,
      knownSet: known,
      startHistorySweep: poll,
      batchMessages: state.batch,
      imapTurn,
      ...(opts.role === "organizer"
        ? { role: "organizer", writeAuthority: FIXTURE_LEASE, trustedAuthservIds: new Set<string>() }
        : { role: "reader", writeAuthority: { noLease: "reader" } }),
    } as unknown as SyncDeps;
    const done = await runSyncCycle(deps);
    // As the worker does between visits: the connection waits in the inbox.
    await wire.mailboxOpen("INBOX");
    return { ...done, opened: imapTurn.selects };
  };
  /** Polls until the mailbox owes nothing; answers how many visits that took. */
  const settle = async (max = 40) => {
    for (let n = 1; n <= max; n++) if (!(await visit(n === 1)).hasBacklog) return n;
    throw new Error("the mailbox never settled");
  };
  /** The first sweeps, and the turn the inbox and ohmail's folders take on a new connection. */
  const quiet = async () => {
    await settle();
    await settle();
    await settle();
    state.notes.length = 0;
  };

  const stored = async (subject: string) => {
    const [row] = await tx
      .select({
        id: messages.id,
        folder: sql<string>`${messages.nativeLocator}->>'folder'`,
        unread: messages.unread,
        deletedAt: messages.deletedAt,
      })
      .from(messages)
      .where(and(eq(messages.mailboxId, mailboxId), eq(messages.subject, subject)));
    return row;
  };
  const live = async (folder: string) =>
    (
      await tx
        .select({ subject: messages.subject })
        .from(messageInstances)
        .innerJoin(messages, eq(messages.id, messageInstances.messageId))
        .where(
          and(
            eq(messageInstances.mailboxId, mailboxId),
            eq(messageInstances.folder, folder),
            isNull(messages.deletedAt),
          ),
        )
    )
      .map((row) => row.subject)
      .sort();
  const inside = async <T>(folder: string, work: () => Promise<T>): Promise<T> => {
    const lock = await other.getMailboxLock(folder);
    try {
      return await work();
    } finally {
      lock.release();
    }
  };
  const uidOf = async (subject: string) => {
    const hits = await other.search({ header: { subject } }, { uid: true });
    expect(hits, subject).toHaveLength(1);
    return String((hits as number[])[0]);
  };
  const device = {
    append: (folder: string, subject: string) => other.append(folder, letter(subject)),
    read: (folder: string, subject: string) =>
      inside(folder, async () => other.messageFlagsAdd(await uidOf(subject), ["\\Seen"], { uid: true })),
    move: (folder: string, subject: string, to: string) =>
      inside(folder, async () => other.messageMove(await uidOf(subject), to, { uid: true })),
    remove: (folder: string, subject: string) =>
      inside(folder, async () => other.messageDelete(await uidOf(subject), { uid: true })),
    create: (folder: string) => other.mailboxCreate(folder),
    rename: (from: string, to: string) => other.mailboxRename(from, to),
    destroy: (folder: string) => other.mailboxDelete(folder),
  };
  /** The LIST goes on stating these keys of a folder as they are now. */
  const freeze = async (folder: string, ...keys: Array<"highestModseq" | "messages" | "uidNext">) => {
    const query = { messages: true, uidNext: true, highestModseq: true, uidValidity: true };
    const now = (await wire.list({ statusQuery: query })).find((entry) => entry.path === folder)!.status!;
    const kept = keys.length ? keys : (["highestModseq", "messages", "uidNext"] as const);
    state.stale.set(folder, Object.fromEntries(kept.map((key) => [key, now[key]])));
  };
  const minutes = (n: number) => {
    state.now += n * MINUTE;
    state.steady += n * MINUTE;
  };
  const cursor = async (folder: string) =>
    (await repo.getMailboxFolders(mailboxId)).find((row) => row.folder === folder);
  return {
    state,
    count,
    visit,
    settle,
    quiet,
    stored,
    live,
    device,
    freeze,
    minutes,
    cursor,
    tx,
    mailboxId,
    accountId,
    other,
    wire: () => wire,
    adapter: () => adapter,
    known: () => known,
    repo: () => repo,
    async reconnect() {
      await adapter.close();
      wire.close();
      await attach();
    },
  };
}

describe.skipIf(!CONDSTORE.ok)("a large mailbox where nothing changed", () => {
  it("opens the inbox alone, where every folder was opened before", async () => {
    const before = await world({ mode: "off" });
    await before.quiet();
    expect((await before.visit()).opened).toBeGreaterThanOrEqual(FOLDERS.length + 1);

    const w = await world();
    await w.quiet();
    const visit = await w.visit();
    expect(visit.opened).toBe(1);
    expect(visit.hasBacklog).toBeFalsy();
    expect(w.count("skipped")).toBeGreaterThanOrEqual(FOLDERS.length + 1);
  });
});

describe.skipIf(!CONDSTORE.ok)("what another mail client did", () => {
  const cases: Array<[string, (w: Awaited<ReturnType<typeof world>>) => Promise<() => Promise<void>>]> = [
    [
      "a new letter",
      async (w) => {
        await w.device.append("Beta", "fresh");
        return async () => expect(await w.live("Beta")).toContain("fresh");
      },
    ],
    [
      "a letter read",
      async (w) => {
        await w.device.read("Gamma", "Gamma 2");
        return async () => expect((await w.stored("Gamma 2"))!.unread).toBe(false);
      },
    ],
    [
      "a letter read in the inbox",
      async (w) => {
        await w.device.read("INBOX", "INBOX 1");
        return async () => expect((await w.stored("INBOX 1"))!.unread).toBe(false);
      },
    ],
    [
      "a move between two folders",
      async (w) => {
        const before = await w.stored("Alpha 1");
        await w.device.move("Alpha", "Alpha 1", "Delta");
        return async () => {
          expect(await w.stored("Alpha 1")).toMatchObject({
            id: before!.id,
            folder: "Delta",
            deletedAt: null,
          });
          expect(await w.live("Alpha")).toEqual(["Alpha 2", "Alpha 3"]);
        };
      },
    ],
    [
      "a letter deleted",
      async (w) => {
        await w.device.remove("Delta", "Delta 3");
        return async () => {
          expect(await w.live("Delta")).toEqual(["Delta 1", "Delta 2"]);
          expect((await w.stored("Delta 3"))!.deletedAt).not.toBeNull();
        };
      },
    ],
    [
      "a letter deleted and another added, the count the same",
      async (w) => {
        await w.device.remove("Beta", "Beta 2");
        await w.device.append("Beta", "instead");
        return async () => expect(await w.live("Beta")).toEqual(["Beta 1", "Beta 3", "instead"]);
      },
    ],
    [
      "a folder deleted and made again with as many letters",
      async (w) => {
        await w.device.destroy("Gamma");
        await w.device.create("Gamma");
        for (const n of [7, 8, 9]) await w.device.append("Gamma", `Gamma ${n}`);
        return async () => expect(await w.live("Gamma")).toEqual(["Gamma 7", "Gamma 8", "Gamma 9"]);
      },
    ],
    [
      "a folder renamed",
      async (w) => {
        const before = await w.stored("Alpha 2");
        await w.device.rename("Alpha", "Omega");
        return async () => {
          expect(await w.live("Omega")).toEqual(["Alpha 1", "Alpha 2", "Alpha 3"]);
          expect(await w.live("Alpha")).toEqual([]);
          expect(await w.stored("Alpha 2")).toMatchObject({
            id: before!.id,
            folder: "Omega",
            deletedAt: null,
          });
        };
      },
    ],
    [
      "a new folder",
      async (w) => {
        await w.device.create("Epsilon");
        await w.device.append("Epsilon", "inside");
        return async () => expect(await w.live("Epsilon")).toEqual(["inside"]);
      },
    ],
  ];
  it.each(cases)("%s is found on the next poll", async (_name, change) => {
    const w = await world();
    await w.quiet();
    const found = await change(w);
    await w.settle();
    await found();
    expect(w.count("missed")).toBe(0);
    // Quiet again afterwards: what was found is stored, so the folder closes.
    await w.settle();
    await w.settle();
    expect((await w.visit()).opened).toBe(1);
  });

  it.each(["a server without LIST-STATUS", "microsoft"] as const)(
    "everything at once on %s",
    async (provider) => {
      const w = await world({ provider });
      await w.quiet();
      await w.device.append("Beta", "fresh");
      await w.device.read("Gamma", "Gamma 2");
      await w.device.remove("Delta", "Delta 3");
      await w.settle();
      expect(await w.live("Beta")).toContain("fresh");
      expect((await w.stored("Gamma 2"))!.unread).toBe(false);
      expect(await w.live("Delta")).toEqual(["Delta 1", "Delta 2"]);
      // No CONDSTORE: nothing is ever judged the same, and every folder is opened as before.
      if (provider === "microsoft") expect(w.state.notes).toEqual([]);
      // Nothing states a new folder here, and visits are few now: the folders are listed again in time.
      await w.device.create("Epsilon");
      await w.device.append("Epsilon", "inside");
      w.minutes(FOLDER_SWEEP_MS / MINUTE);
      await w.settle();
      expect(await w.live("Epsilon")).toEqual(["inside"]);
    },
  );
});

describe.skipIf(!CONDSTORE.ok)("changes that keep a folder's keys from moving", () => {
  it("an expunge that raised no change counter is found by the count, on the next poll", async () => {
    const w = await world();
    await w.quiet();
    await w.freeze("Delta", "highestModseq");
    await w.device.remove("Delta", "Delta 1");
    await w.settle();
    expect(await w.live("Delta")).toEqual(["Delta 2", "Delta 3"]);
  });

  it("a status that never moves hides a change no longer than the full read, and ends the short cut", async () => {
    const w = await world();
    await w.quiet();
    await w.freeze("Beta");
    await w.device.read("Beta", "Beta 1");
    await w.visit();
    expect((await w.stored("Beta 1"))!.unread, "the short cut believed the server").toBe(true);
    // The wall clock is set back by an hour; the promise holds all the same.
    w.state.now -= 60 * MINUTE;
    const from = w.state.steady;
    while ((await w.stored("Beta 1"))!.unread) {
      w.minutes(1);
      expect(w.state.steady - from).toBeLessThanOrEqual(15 * MINUTE);
      await w.settle();
    }
    await w.visit();
    expect(w.count("missed"), "the full read told on the server").toBe(1);
  });

  it("shadow finds the same change at once and counts it", async () => {
    const w = await world({ mode: "shadow" });
    // One letter in two folders, read in one: reported on every walk, and never a change.
    const twin = letter("twin");
    await w.other.append("Alpha", twin);
    await w.settle();
    await w.other.append("Gamma", twin, ["\\Seen"]);
    await w.quiet();
    await w.freeze("Beta");
    await w.device.read("Beta", "Beta 1");
    expect((await w.visit()).opened).toBeGreaterThanOrEqual(FOLDERS.length + 1);
    expect((await w.stored("Beta 1"))!.unread).toBe(false);
    // An arrival now moves the keys. It explains nothing: the read mark stays a change that was hidden.
    w.state.stale.clear();
    await w.device.append("Beta", "later");
    await w.settle();
    expect([w.count("missed"), w.count("raced")]).toEqual([1, 0]);
  });
});

describe.skipIf(!CONDSTORE.ok)("a read that spans several visits", () => {
  it("finds a flag set in a page it has passed, once the read is over", async () => {
    const w = await world({ twoPages: "Alpha", folders: { INBOX: 1, Alpha: 8 } });
    await w.quiet();
    await w.device.append("Alpha", "opens the folder");
    expect((await w.visit()).hasBacklog, "one page of two").toBe(true);
    expect((await w.cursor("Alpha"))!.scanNextUid).toBeGreaterThan(1);
    await w.device.read("Alpha", "Alpha 3");
    while ((await w.visit(false)).hasBacklog);
    await w.settle();
    expect((await w.stored("Alpha 3"))!.unread).toBe(false);
  });

  it("goes on after the connection is lost, and misses nothing of what happened meanwhile", async () => {
    const w = await world({ twoPages: "Alpha", folders: { INBOX: 1, Alpha: 8, Beta: 2 } });
    await w.quiet();
    await w.device.append("Alpha", "opens the folder");
    await w.visit();
    const at = (await w.cursor("Alpha"))!.scanNextUid!;
    expect(at).toBeGreaterThan(1);
    w.wire().close();
    await w.device.read("Alpha", "Alpha 3");
    await w.device.remove("Alpha", "Alpha 5");
    await w.device.append("Beta", "while away");
    await expect(w.visit()).rejects.toThrow();
    expect((await w.cursor("Alpha"))!.scanNextUid).toBe(at);
    await w.reconnect();
    await w.settle();
    await w.settle();
    expect((await w.stored("Alpha 3"))!.unread).toBe(false);
    expect(await w.live("Alpha")).not.toContain("Alpha 5");
    expect(await w.live("Beta")).toContain("while away");
  });

  it("an arrival brought by a wake does not cover a flag set before it", async () => {
    const w = await world();
    await w.quiet();
    await w.device.read("Beta", "Beta 2");
    await w.device.append("Beta", "right after");
    await w.visit(false);
    expect(await w.live("Beta")).toContain("right after");
    await w.settle();
    expect((await w.stored("Beta 2"))!.unread).toBe(false);
  });
});

describe.skipIf(!CONDSTORE.ok)("what the store itself still owes", () => {
  it("a letter the store lost is fetched again", async () => {
    const w = await world();
    await w.quiet();
    const row = await w.stored("Gamma 1");
    await w.repo().forgetInstanceAt(w.mailboxId, await locatorOf(w, row!.id));
    w.known().drop("a write of ours");
    expect(await w.live("Gamma")).toHaveLength(2);
    await w.settle();
    expect(await w.live("Gamma")).toHaveLength(3);
  });

  it("our own move and our own read are carried out and settle", async () => {
    const w = await world({ role: "organizer" });
    await w.quiet();
    const moved = await w.stored("Alpha 1");
    const read = await w.stored("Beta 1");
    await w.tx
      .insert(folderState)
      .values({
        messageId: moved!.id,
        accountId: w.accountId,
        desiredFolder: "Delta",
        observedFolder: "Alpha",
        lastSetBy: "us",
        reconcileStatus: "pending",
      } as typeof folderState.$inferInsert)
      .onConflictDoUpdate({
        target: folderState.messageId,
        set: { desiredFolder: "Delta", observedFolder: "Alpha", lastSetBy: "us", reconcileStatus: "pending" },
      });
    await w.repo().upsertFlagState(read!.id, { desiredSeen: true, observedSeen: false, lastSetBy: "us" });
    await w.tx.update(messages).set({ unread: false }).where(eq(messages.id, read!.id));
    // Another device works in the very same folders at the same time.
    await w.device.read("Alpha", "Alpha 2");
    await w.device.append("Delta", "from elsewhere");
    await w.settle();
    await w.settle();
    expect(await w.stored("Alpha 1")).toMatchObject({ folder: "Delta", deletedAt: null });
    expect((await w.stored("Beta 1"))!.unread).toBe(false);
    expect((await w.stored("Alpha 2"))!.unread).toBe(false);
    expect(await w.live("Delta")).toEqual(["Alpha 1", "Delta 1", "Delta 2", "Delta 3", "from elsewhere"]);
    const lock = await w.other.getMailboxLock("Beta");
    try {
      const seen = await w.other.search({ seen: true }, { uid: true });
      expect(seen).toHaveLength(1);
    } finally {
      lock.release();
    }
    await w.settle();
    expect((await w.visit()).opened).toBe(1);
    expect(w.count("missed")).toBe(0);
  });
});

/**
 * WHEN A LETTER MAY BE CALLED GONE: only after a visit that began once it was missed and that left no
 * folder closed. Until then the store keeps it where it was, so nothing is forgotten in between.
 */
describe.skipIf(!CONDSTORE.ok)("a letter that is no longer where it was", () => {
  it("moved into a folder whose status stays stale is found there, over a reconnect too", async () => {
    const w = await world();
    await w.quiet();
    const [one, two, three] = [
      await w.stored("INBOX 1"),
      await w.stored("INBOX 2"),
      await w.stored("INBOX 3"),
    ];
    const lock = await w.other.getMailboxLock("INBOX");
    let uid = 0;
    try {
      uid = ((await w.other.search({ header: { subject: "INBOX 1" } }, { uid: true })) as number[])[0]!;
    } finally {
      lock.release();
    }
    // Every `changesSince` call that carries a look-again budget is noted: what the letter stood at
    // then, and whether the budget still asks for its inbox place. The original is kept and put
    // back at the end.
    const looks: Array<{ deletedAt: Date | null; held: boolean }> = [];
    const restores: Array<() => void> = [];
    /** Set once the third move runs: the confirming call then loses the connection. */
    let lost = false;
    const wrap = () => {
      const adapter = w.adapter();
      const real = adapter.changesSince.bind(adapter);
      restores.push(() => {
        adapter.changesSince = real;
      });
      adapter.changesSince = async (cursor, budget) => {
        if (budget?.lookAgain !== undefined) {
          if (lost) {
            w.wire().close();
            throw new Error("connection lost");
          }
          const row = await w.stored("INBOX 1");
          looks.push({
            deletedAt: row?.deletedAt ?? null,
            held: budget.lookAgain.get("INBOX")?.includes(uid) === true,
          });
        }
        return real(cursor, budget);
      };
    };
    wrap();
    await w.freeze("Gamma");
    await w.device.move("INBOX", "INBOX 1", "Gamma");
    await w.visit();
    expect((await w.stored("INBOX 1"))!.deletedAt, "in the visit that missed it").toBeNull();
    expect(looks.length, "the visit asked for another look within itself").toBeGreaterThan(0);
    expect(looks[0], "the first confirming call").toEqual({ deletedAt: null, held: true });
    await w.settle();
    expect(await w.stored("INBOX 1")).toMatchObject({ id: one!.id, folder: "Gamma", deletedAt: null });

    await w.freeze("Beta");
    await w.device.move("INBOX", "INBOX 2", "Beta");
    await w.visit();
    await w.reconnect();
    for (let n = 0; n < 3; n++) {
      await w.settle();
      expect((await w.stored("INBOX 2"))!.deletedAt).toBeNull();
    }
    expect(await w.stored("INBOX 2")).toMatchObject({ id: two!.id, folder: "Beta", deletedAt: null });

    // A third move: the confirming call loses the connection under the visit; the letter is
    // found in its new folder over the reconnect.
    await w.freeze("Alpha");
    await w.device.move("INBOX", "INBOX 3", "Alpha");
    lost = true;
    wrap();
    try {
      await w.visit();
    } catch {
      // The connection was lost mid-visit; the reconnect takes it up.
    }
    lost = false;
    await w.reconnect();
    for (let n = 0; n < 3; n++) {
      await w.settle();
      expect((await w.stored("INBOX 3"))!.deletedAt, `in between, round ${n}`).toBeNull();
    }
    expect(await w.stored("INBOX 3")).toMatchObject({ id: three!.id, folder: "Alpha", deletedAt: null });
    for (const restore of restores.reverse()) restore();
  });

  it("moved on while it is looked for, into a folder whose status stays stale, is never called gone", async () => {
    const w = await world();
    await w.quiet();
    const one = await w.stored("Alpha 1");
    await w.freeze("Beta");
    await w.freeze("Gamma");
    await w.device.move("Alpha", "Alpha 1", "Gamma");
    // The pass that looks for it has read Beta and comes to Gamma: there the letter moves on to Beta.
    const client = (w.adapter() as unknown as { client: ImapFlow }).client;
    const lockOf = client.getMailboxLock.bind(client);
    let betaRead = false;
    let moved = false;
    client.getMailboxLock = async (path, options) => {
      if (path === "Beta") betaRead = true;
      if (path === "Gamma" && betaRead && !moved) {
        moved = true;
        await w.device.move("Gamma", "Alpha 1", "Beta");
      }
      return lockOf(path, options);
    };
    for (let n = 0; n < 3; n++) {
      await w.visit();
      expect((await w.stored("Alpha 1"))!.deletedAt, `after visit ${n + 1}`).toBeNull();
    }
    expect(moved, "the letter moved on while it was looked for").toBe(true);
    client.getMailboxLock = lockOf;
    w.minutes(12);
    await w.settle();
    expect(await w.stored("Alpha 1")).toMatchObject({ id: one!.id, folder: "Beta", deletedAt: null });
  });

  it("moved on while it is looked for, into a folder just deleted and made anew, is never called gone", async () => {
    const w = await world({ folders: { INBOX: 2, Alpha: 2, Beta: 1, Gamma: 2 } });
    await w.quiet();
    const one = await w.stored("Alpha 1");
    await w.freeze("Gamma");
    await w.device.move("Alpha", "Alpha 1", "Gamma");
    // The pass that looks for it has read Beta and comes to Gamma: there the letter moves on to Beta.
    const client = (w.adapter() as unknown as { client: ImapFlow }).client;
    const lockOf = client.getMailboxLock.bind(client);
    let betaRead = false;
    let moved = false;
    client.getMailboxLock = async (path, options) => {
      if (path === "Beta") betaRead = true;
      if (path === "Gamma" && betaRead && !moved) {
        moved = true;
        await w.device.destroy("Beta");
        await w.device.create("Beta");
        await w.device.move("Gamma", "Alpha 1", "Beta");
      }
      return lockOf(path, options);
    };
    for (let n = 0; n < 3; n++) {
      await w.visit();
      expect((await w.stored("Alpha 1"))!.deletedAt, `after visit ${n + 1}`).toBeNull();
    }
    expect(moved, "the letter moved on while it was looked for").toBe(true);
    client.getMailboxLock = lockOf;
    w.minutes(12);
    await w.settle();
    expect(await w.stored("Alpha 1")).toMatchObject({ id: one!.id, folder: "Beta", deletedAt: null });
  });

  it("moved into Sent between the listing and the opening stands in Sent", async () => {
    const w = await world({ folders: { INBOX: 3, Sent: 2, Alpha: 2 } });
    await w.quiet();
    const before = await w.stored("INBOX 2");
    w.state.afterList = () => w.device.move("INBOX", "INBOX 2", "Sent").then(() => undefined);
    await w.settle();
    await w.settle();
    expect(await w.stored("INBOX 2")).toMatchObject({ id: before!.id, folder: "Sent", deletedAt: null });
    expect(await w.live("INBOX")).toEqual(["INBOX 1", "INBOX 3"]);
  });

  it("moved into Sent behind more new letters than one visit may read stands in Sent", async () => {
    const w = await world({ folders: { INBOX: 3, Sent: 1, Alpha: 2 } });
    await w.quiet();
    await w.freeze("Sent");
    // The newest letters are read first, so what came after the move is read before it.
    await w.device.move("INBOX", "INBOX 2", "Sent");
    for (const n of [1, 2, 3]) await w.device.append("Sent", `written ${n}`);
    w.state.batch = 1;
    await w.settle();
    await w.settle();
    expect(await w.stored("INBOX 2")).toMatchObject({ folder: "Sent", deletedAt: null });
    expect(await w.live("Sent")).toEqual(["INBOX 2", "Sent 1", "written 1", "written 2", "written 3"]);
  });

  it("moved out of a folder that was then deleted is found where it went", async () => {
    const w = await world();
    await w.quiet();
    await w.freeze("Beta");
    for (const n of [1, 2, 3]) await w.device.move("Alpha", `Alpha ${n}`, "Beta");
    await w.other.mailboxOpen("INBOX");
    await w.device.destroy("Alpha");
    for (let n = 0; n < 3; n++) {
      await w.settle();
      for (const m of [1, 2, 3]) expect((await w.stored(`Alpha ${m}`))!.deletedAt, `Alpha ${m}`).toBeNull();
    }
    expect(await w.live("Beta")).toEqual(["Alpha 1", "Alpha 2", "Alpha 3", "Beta 1", "Beta 2", "Beta 3"]);
  });

  it("a letter to oneself kept beside its Sent copy is read again and stands in the inbox", async () => {
    const w = await world({ folders: { INBOX: 1, Sent: 1, Alpha: 1 } });
    const self = letter("to myself");
    await w.other.append("Sent", self);
    await w.other.append("INBOX", self);
    await w.quiet();
    const row = await w.stored("to myself");
    expect(row!.folder).toBe("INBOX");
    // What an older version stored: the row on the Sent copy, the inbox copy a mere second place.
    const places = await w.tx.select().from(messageInstances).where(eq(messageInstances.messageId, row!.id));
    const sent = places.find((place) => place.folder === "Sent")!;
    await w.tx
      .update(messageInstances)
      .set({ isPrimary: false })
      .where(eq(messageInstances.messageId, row!.id));
    await w.tx.update(messageInstances).set({ isPrimary: true }).where(eq(messageInstances.id, sent.id));
    await w.tx
      .update(messages)
      .set({ nativeLocator: { folder: "Sent", ref: `${sent.uidvalidity}:${sent.uid}` } })
      .where(eq(messages.id, row!.id));
    await w.tx
      .update(folderState)
      .set({ desiredFolder: "Sent", observedFolder: "Sent" })
      .where(eq(folderState.messageId, row!.id));
    w.known().drop("an older version's row");
    await w.settle();
    await w.settle();
    expect((await w.stored("to myself"))!.folder).toBe("INBOX");
  });
});

/**
 * WHATEVER ANOTHER MAIL CLIENT DOES, WITH FOLDERS LEFT CLOSED: moves, removals, reads, arrivals,
 * lost connections, wakes and waits between the visits. No letter that lies on the server is ever
 * called gone, and at the end the store's living letters are the server's, exactly.
 */
describe.skipIf(!CONDSTORE.ok)("what another mail client does", () => {
  it.each([1, 2, 3, 4, 5, 6])(
    "run %i with the folders left closed",
    async (seed) => {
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
      const w = await world({ mode: "on" });
      await w.settle();
      /** Every letter on the server, read from the server itself: where it lies and whether it is read. */
      const server = async () => {
        const onServer = new Map<string, { folder: string; seen: boolean }>();
        for (const { path } of await w.other.list()) {
          const held = await w.other.getMailboxLock(path);
          try {
            await w.other.mailboxOpen(path);
            // An empty folder answers no FETCH at all.
            if ((w.other.mailbox as { exists: number }).exists === 0) continue;
            for await (const m of w.other.fetch("1:*", { envelope: true, flags: true })) {
              onServer.set(m.envelope!.subject!, { folder: path, seen: m.flags!.has("\\Seen") });
            }
          } finally {
            held.release();
          }
        }
        return onServer;
      };
      const done: string[] = [];
      /** Every letter that lies on the server and the store knows is not called gone. */
      const check = async (where: string) => {
        const onServer = await server();
        for (const [subject, place] of onServer) {
          const row = await w.stored(subject);
          expect(
            row === undefined || row.deletedAt === null,
            `${where}: ${subject} lies in ${place.folder}\n${done.join("\n")}`,
          ).toBe(true);
        }
        return onServer;
      };
      for (let step = 0; step < 24; step++) {
        const onServer = await server();
        const folders = (await w.other.list()).map((entry) => entry.path);
        let what = pick(["move", "remove", "read", "arrive", "reconnect", "wake", "wait"]);
        let subject = "";
        let place = { folder: "", seen: false };
        if (what === "move" || what === "remove" || what === "read") {
          // A step that needs a letter takes one from what lies on the server; with none left
          // (never in these runs) an arrival stands in.
          if (onServer.size === 0) what = "arrive";
          else [subject, place] = pick([...onServer.entries()]);
        }
        const to = place.folder === "" ? "" : pick(folders.filter((folder) => folder !== place.folder));
        const arrival = what === "arrive" ? pick(folders) : "";
        done.push(
          what === "move"
            ? `${step} move ${subject}: ${place.folder} -> ${to}`
            : what === "remove"
              ? `${step} remove ${subject} from ${place.folder}`
              : what === "read"
                ? `${step} read ${subject} in ${place.folder}`
                : what === "arrive"
                  ? `${step} a new letter arrives in ${arrival}`
                  : what === "reconnect"
                    ? `${step} the connection is lost`
                    : what === "wake"
                      ? `${step} a wake comes`
                      : `${step} three minutes pass`,
        );
        if (what === "move") await w.device.move(place.folder, subject, to);
        if (what === "remove") await w.device.remove(place.folder, subject);
        if (what === "read") await w.device.read(place.folder, subject);
        if (what === "arrive") await w.device.append(arrival, `new ${step}`);
        if (what === "reconnect") await w.reconnect();
        if (what === "wake") await w.visit(false);
        if (what === "wait") w.minutes(3);
        await w.visit();
        await check(`after step ${step}`);
      }
      w.minutes(12);
      await w.settle();
      await w.settle();
      const onServer = await check("at the end");
      const rows = await w.tx
        .select({
          subject: messages.subject,
          deletedAt: messages.deletedAt,
          folder: sql<string>`${messages.nativeLocator}->>'folder'`,
          unread: messages.unread,
        })
        .from(messages)
        .where(eq(messages.mailboxId, w.mailboxId));
      const living = rows.filter((row) => row.deletedAt === null);
      expect(
        living.map((row) => [row.subject, row.folder]).sort(),
        `the store's living letters are the server's\n${done.join("\n")}`,
      ).toEqual([...onServer].map(([subject, place]) => [subject, place.folder]).sort());
      // A letter made in Sent stands read in the store whatever the server's flag says: the pipeline
      // ingests own-sent mail seen by rule, so its \Seen is not compared here.
      for (const [subject, place] of onServer) {
        if (place.folder === "Sent") continue;
        const row = living.find((candidate) => candidate.subject === subject)!;
        expect(row.unread, `${subject} unread as the server says\n${done.join("\n")}`).toBe(!place.seen);
      }
      expect(w.count("missed"), `${done.join("\n")}`).toBe(0);
      // Nothing owed any more: the last visit opens the inbox alone.
      w.minutes(1);
      await w.visit();
      expect((await w.visit()).opened, `the last visit opens one folder\n${done.join("\n")}`).toBe(1);
    },
    120_000,
  );
});

async function locatorOf(w: Awaited<ReturnType<typeof world>>, messageId: string) {
  const [row] = await w.tx.select().from(messageInstances).where(eq(messageInstances.messageId, messageId));
  return { folder: row!.folder, ref: `${row!.uidvalidity}:${row!.uid}` };
}
