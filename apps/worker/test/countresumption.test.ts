import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@trafficflow/db";
import { resetStorageStatsAttempts, storageStatsPass, STORAGE_STATS_RETRY_MS } from "../src/storage-stats.js";

/** A rejected first sync-state read must not lose the mailbox: the walk starts again after the wait. */

const mocks = vi.hoisted(() => ({
  mailboxes: {}, mailboxFolders: {}, accountSyncState: {}, accountStorage: {}, mailboxStorageStats: {},
  exec: vi.fn(), groupBy: vi.fn(), set: vi.fn(), values: vi.fn(),
  update: vi.fn(), insert: vi.fn(), remove: vi.fn(),
  fence: async (db: unknown, _scope: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(db),
}));

vi.mock("@trafficflow/db", () => ({
  mailboxes: mocks.mailboxes, mailboxFolders: mocks.mailboxFolders,
  accountSyncState: mocks.accountSyncState, accountStorage: mocks.accountStorage,
  MailboxErasedError: class MailboxErased extends Error {},
  fencedAccountWrite: mocks.fence,
}));
vi.mock("@trafficflow/db/cloud", () => ({ mailboxStorageStats: mocks.mailboxStorageStats }));
vi.mock("@trafficflow/db/dialect", () => ({ pgOnly: (s: unknown) => s, dialect: () => ({ exec: mocks.exec }) }));

const T = 1_770_000_000_000;
const liveRow = { id: "m0", status: "active", importedAt: null };
const rowsByTable = new Map<unknown, unknown[]>();
rowsByTable.set(mocks.mailboxes, [liveRow]);
rowsByTable.set(mocks.mailboxStorageStats, []);
rowsByTable.set(mocks.accountSyncState, [{ nextSeq: 2n, pruned: 0n }]);
rowsByTable.set(mocks.accountStorage, []);

let failSyncState = false;

function fakeDb(caseAnswers: unknown[][][]): Tx {
  const answers: unknown[][][] = [];
  for (const answer of caseAnswers) answers.push([], answer);
  mocks.exec.mockImplementation(async () => answers.shift() ?? []);
  const db = {
    select: vi.fn(() => ({
      from: (table: unknown) => {
        if (table === mocks.mailboxFolders) {
          return { innerJoin: () => ({ where: () => ({ groupBy: mocks.groupBy }) }) };
        }
        return {
          where: async () => {
            if (table === mocks.accountSyncState && failSyncState) {
              failSyncState = false;
              throw new Error("offline");
            }
            return rowsByTable.get(table) ?? [];
          },
        };
      },
    })),
    delete: mocks.remove, update: mocks.update, insert: mocks.insert,
    transaction: async (fn: (raw: unknown) => Promise<unknown>) => fn(db),
  };
  return db as unknown as Tx;
}

const expectCountedOnce = (): void => {
  expect(mocks.values).toHaveBeenCalledTimes(1);
  expect(mocks.values.mock.calls[0]![0]).toMatchObject({
    accountId: "a0", mailboxId: "m0", letters: 35, textLetters: 30,
  });
};

describe("a mailbox whose first sync-state read failed keeps its count", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    failSyncState = false;
    resetStorageStatsAttempts();
    mocks.remove.mockImplementation(() => ({ where: async () => [] }));
    mocks.insert.mockImplementation(() => ({ values: mocks.values }));
    mocks.values.mockImplementation(() => ({ onConflictDoUpdate: async () => undefined }));
    mocks.groupBy.mockImplementation(async () => []);
  });

  it("resumes the walk after the wait and counts the mailbox whole", async () => {
    failSyncState = true;
    const db = fakeDb([[[35, "last", 35, 30, 0, "10000", 35]]]);
    await expect(storageStatsPass(db, { accountId: "a0", now: new Date(T) })).rejects.toThrow("offline");
    expect(await storageStatsPass(db, { accountId: "a0", now: new Date(T + STORAGE_STATS_RETRY_MS - 1) })).toEqual({
      taken: null, mailboxes: 0, more: true,
    });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(await storageStatsPass(db, { accountId: "a0", now: new Date(T + STORAGE_STATS_RETRY_MS) })).toEqual({
      taken: "no_row", mailboxes: 1, more: false,
    });
    expectCountedOnce();
  });

  it("counts the mailbox whole on a clean first call", async () => {
    const db = fakeDb([[[35, "last", 35, 30, 0, "10000", 35]]]);
    expect(await storageStatsPass(db, { accountId: "a0", now: new Date(T) })).toEqual({
      taken: "no_row", mailboxes: 1, more: false,
    });
    expectCountedOnce();
  });
});