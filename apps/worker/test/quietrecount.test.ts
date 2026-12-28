import { describe, expect, it, vi } from "vitest";
import type { Tx } from "@trafficflow/db";
import { resetStorageStatsAttempts, storageStatsPass } from "../src/storage-stats.js";

/** During the retry interval a pass whose stored rows are all imported reads the stats table only. */

const mocks = vi.hoisted(() => ({
  mailboxes: {}, mailboxStorageStats: {}, accountSyncState: {}, accountStorage: {}, mailboxFolders: {},
  fence: async (db: unknown, _scope: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(db),
}));

vi.mock("@trafficflow/db", () => ({
  mailboxes: mocks.mailboxes, mailboxFolders: mocks.mailboxFolders,
  accountSyncState: mocks.accountSyncState, accountStorage: mocks.accountStorage,
  MailboxErasedError: class MailboxErased extends Error {},
  fencedAccountWrite: mocks.fence,
}));
vi.mock("@trafficflow/db/cloud", () => ({ mailboxStorageStats: mocks.mailboxStorageStats }));
vi.mock("@trafficflow/db/dialect", () => ({ pgOnly: (s: unknown) => s, dialect: () => ({ exec: vi.fn() }) }));

const T = new Date(Date.UTC(2026, 11, 20));
const MINUTE = 60_000;
const accountId = "acct";
const reads: unknown[] = [];
const rowsByTable = new Map<unknown, unknown[]>();
const remove = vi.fn();

function fakeDb(): Tx {
  const db = {
    select: () => ({
      from: (table: unknown) => {
        reads.push(table);
        return { where: async () => rowsByTable.get(table) ?? [] };
      },
    }),
    delete: remove,
    transaction: async (fn: (raw: unknown) => Promise<unknown>) => fn(db),
  };
  return db as unknown as Tx;
}

function setFixture(live: unknown[], stats: unknown[]): void {
  rowsByTable.clear();
  rowsByTable.set(mocks.mailboxes, live);
  rowsByTable.set(mocks.mailboxStorageStats, stats);
}

const liveMailbox = (id: string) => ({ id, status: "active", importedAt: T });
const statRow = (mailboxId: string, imported: boolean) => ({
  mailboxId, imported, at: T, textLetters: 0, throughSeq: 1n, huskedAt: null, walkedAt: null,
});

/** A finished pass at T leaves the account inside its retry interval for the next minute. */
async function primeWaiting(): Promise<void> {
  resetStorageStatsAttempts();
  setFixture([], [statRow("gone", false)]);
  remove.mockImplementation(() => ({ where: async () => [] }));
  expect(await storageStatsPass(fakeDb(), { accountId, now: T })).toEqual({
    taken: "stale", mailboxes: 0, more: false,
  });
  reads.length = 0;
}

describe("a waiting pass that can only wait skips the live mailbox read", () => {
  it("takes nothing when every stored row is imported, reading only the stats table", async () => {
    await primeWaiting();
    setFixture(["m1", "m2", "m3"].map(liveMailbox), ["m1", "m2", "m3"].map((id) => statRow(id, true)));
    expect(await storageStatsPass(fakeDb(), { accountId, now: new Date(T.getTime() + MINUTE) })).toEqual({
      taken: null, mailboxes: 0, more: false,
    });
    expect(reads).toEqual([mocks.mailboxStorageStats]);
  });

  it("takes nothing when no row is stored yet, reading only the stats table", async () => {
    await primeWaiting();
    setFixture(["m1", "m2", "m3"].map(liveMailbox), []);
    expect(await storageStatsPass(fakeDb(), { accountId, now: new Date(T.getTime() + MINUTE) })).toEqual({
      taken: null, mailboxes: 0, more: false,
    });
    expect(reads).toEqual([mocks.mailboxStorageStats]);
  });

  it("still reads both tables once when a stored row awaits an import, and faults in the round", async () => {
    await primeWaiting();
    setFixture(
      ["m1", "m2", "m3"].map(liveMailbox),
      [statRow("m1", true), statRow("m2", false), statRow("m3", true)],
    );
    const sentinel = new Error("a unique fault at the round start");
    remove.mockImplementation(() => ({ where: () => Promise.reject(sentinel) }));
    await expect(storageStatsPass(fakeDb(), { accountId, now: new Date(T.getTime() + MINUTE) }))
      .rejects.toBe(sentinel);
    expect(reads).toHaveLength(2);
    expect(new Set(reads)).toEqual(new Set([mocks.mailboxes, mocks.mailboxStorageStats]));
    resetStorageStatsAttempts();
  });
});