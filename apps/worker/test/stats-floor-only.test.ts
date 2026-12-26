import { accountOfMessage, accounts, accountStorage, accountSyncState, mailboxes, messageBodies, messageInstances, messages, recordChange, type Tx } from "@trafficflow/db";
import { mailboxStorageStats } from "@trafficflow/db/cloud";
import { randomUUID } from "node:crypto";
import type { MockInstance } from "vitest";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { resetStorageStatsAttempts, storageStatsPass, STORAGE_STATS_EVERY_MS } from "../src/storage-stats.js";

/**
 * AN UNCHANGED CONFIRMATION reads the prune floor twice on purpose — once for the change window, once
 * after it — but the trim stamp (lastHuskedAt) it carries in both reads is the same, so the second read
 * of the storage stamp is work thrown away. These cases pin the second floor read to the sync-state row
 * alone, and the confirmations' figures to what the first read left.
 */

type Db = Awaited<ReturnType<typeof makeTestDb>>;
const START = new Date("2026-11-07T12:00:00.000Z");
const later = (ms: number): Date => new Date(START.getTime() + ms);

let seedState = 172;
const reseed = (): void => { seedState = 172; };
/** The plan's little generator: every draw multiplies and takes the remainder. */
const draw = (): number => (seedState = seedState * 16807 % 2147483647);

async function account(db: Db): Promise<string> {
  const id = randomUUID();
  await db.insert(accounts).values({ id, name: "Floor" });
  return id;
}

async function mailbox(db: Db, accountId: string): Promise<string> {
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `mb-${randomUUID().slice(0, 8)}@example.com`,
  }).returning({ id: mailboxes.id });
  return mb!.id;
}

/** One letter holding text, with exactly one place on the server. */
async function letter(db: Db, accountId: string, mailboxId: string, text: string): Promise<string> {
  const key = randomUUID();
  return db.transaction(async (tx) => {
    const [m] = await tx.insert(messages).values({
      accountId, mailboxId, messageIdHeader: `<${key}@example.com>`, bodyHash: key, dedupKey: key,
      subject: "s", fromAddress: "a@example.com", snippet: "",
    }).returning({ id: messages.id });
    await tx.insert(messageBodies).values({
      messageId: m!.id, accountId: accountOfMessage(m!.id), text, html: null, withheldReason: null,
    });
    await tx.insert(messageInstances).values({
      accountId, mailboxId, messageId: m!.id, folder: "INBOX", uidvalidity: 7n, uid: nextUid++, isPrimary: true,
    });
    await recordChange(tx as never, { accountId, entityType: "message", entityId: m!.id, op: "create" });
    return m!.id;
  });
}
let nextUid = 100;

const rowsOf = async (db: Db, accountId: string) =>
  (await db.select().from(mailboxStorageStats).where(eq(mailboxStorageStats.accountId, accountId)))
    .map(({ at: _at, accountId: _a, throughSeq: _s, huskedAt: _h, walkedAt: _w, ...r }) => r).sort((a, b) => a.mailboxId.localeCompare(b.mailboxId));

/** The two dates rowsOf strips: when the row was written, and when it was last read whole. */
const datesOf = async (db: Db, accountId: string) =>
  new Map((await db.select({
    mailboxId: mailboxStorageStats.mailboxId, at: mailboxStorageStats.at, walkedAt: mailboxStorageStats.walkedAt,
  }).from(mailboxStorageStats).where(eq(mailboxStorageStats.accountId, accountId)))
    .map((r) => [r.mailboxId, { at: r.at, walkedAt: r.walkedAt }]));

/** How many recorded db.select calls ask for the given column among their fields. */
const readsOf = (spy: MockInstance, column: unknown): number =>
  spy.mock.calls.filter(([fields]) => Object.values(fields as Record<string, unknown>).includes(column)).length;

interface Acct { id: string; roster: string[] }

/** Three accounts, each a plan-sized roster of mailboxes with text letters in every one. */
async function world(db: Db): Promise<Acct[]> {
  const accts: Acct[] = [];
  for (let i = 0; i < 3; i++) {
    const id = await account(db);
    const nMailboxes = 1 + draw() % 3;
    const roster: string[] = [];
    for (let m = 0; m < nMailboxes; m++) {
      const mb = await mailbox(db, id);
      const nLetters = 1 + draw() % 4;
      for (let l = 0; l < nLetters; l++) await letter(db, id, mb, "hello there");
      roster.push(mb);
    }
    accts.push({ id, roster });
  }
  return accts;
}

describe("an unchanged confirmation reads the floor twice and the trim stamp once", () => {
  it("confirms every mailbox with one trim read and two floor reads per account", async () => {
    reseed();
    resetStorageStatsAttempts();
    const db = await makeTestDb();
    const accts = await world(db);

    for (const a of accts) {
      const first = await storageStatsPass(db as unknown as Tx, { accountId: a.id, now: START });
      expect(first).toEqual({ taken: "no_row", mailboxes: a.roster.length, more: false });
    }

    for (const a of accts) {
      const spy = vi.spyOn(db, "select");
      let r;
      let trim = 0;
      let floors = 0;
      try {
        r = await storageStatsPass(db as unknown as Tx, { accountId: a.id, now: later(STORAGE_STATS_EVERY_MS + 1) });
        trim = readsOf(spy, accountStorage.lastHuskedAt);
        floors = readsOf(spy, accountSyncState.prunedThroughSeq);
      } finally {
        spy.mockRestore();
      }
      expect(r).toEqual({ taken: "stale", mailboxes: a.roster.length, more: false });
      expect(trim).toBe(1);
      expect(floors).toBe(2);
    }
  });

  it("touches no figure, moves the write date alone, and walks only the mailbox a new letter names", async () => {
    reseed();
    resetStorageStatsAttempts();
    const db = await makeTestDb();
    const accts = await world(db);

    for (const a of accts) {
      await storageStatsPass(db as unknown as Tx, { accountId: a.id, now: START });
    }
    const beforeFigures = new Map<string, Awaited<ReturnType<typeof rowsOf>>>();
    const beforeDates = new Map<string, Awaited<ReturnType<typeof datesOf>>>();
    for (const a of accts) {
      beforeFigures.set(a.id, await rowsOf(db, a.id));
      beforeDates.set(a.id, await datesOf(db, a.id));
    }

    // Nothing changed: every row is confirmed, so every figure stands and only the write date moves.
    for (const a of accts) {
      const r = await storageStatsPass(db as unknown as Tx, { accountId: a.id, now: later(STORAGE_STATS_EVERY_MS + 1) });
      expect(r).toEqual({ taken: "stale", mailboxes: a.roster.length, more: false });
      expect(await rowsOf(db, a.id)).toEqual(beforeFigures.get(a.id));
      const dates = await datesOf(db, a.id);
      for (const id of a.roster) {
        expect(dates.get(id)!.at).toEqual(later(STORAGE_STATS_EVERY_MS + 1));
        expect(dates.get(id)!.walkedAt).toEqual(beforeDates.get(a.id)!.get(id)!.walkedAt);
      }
    }

    // One more letter in one mailbox: at the next interval only that mailbox is read again, whole.
    const first = accts[0]!;
    const named = first.roster[0]!;
    await letter(db, first.id, named, "one more");
    const third = later(2 * (STORAGE_STATS_EVERY_MS + 1));
    for (const a of accts) {
      const r = await storageStatsPass(db as unknown as Tx, { accountId: a.id, now: third });
      expect(r).toEqual({ taken: "stale", mailboxes: a.roster.length, more: false });
    }
    const after = await rowsOf(db, first.id);
    const before = beforeFigures.get(first.id)!;
    for (const row of after) {
      const old = before.find((b) => b.mailboxId === row.mailboxId)!;
      if (row.mailboxId === named) {
        expect(row.letters).toBe(old.letters + 1);
        expect(row.textLetters).toBe(old.textLetters + 1);
        expect(row.instances).toBe(old.instances + 1);
      } else {
        expect(row).toEqual(old);
      }
    }
    const afterDates = await datesOf(db, first.id);
    for (const id of first.roster) {
      expect(afterDates.get(id)!.walkedAt).toEqual(id === named ? third : beforeDates.get(first.id)!.get(id)!.walkedAt);
    }
  });
});