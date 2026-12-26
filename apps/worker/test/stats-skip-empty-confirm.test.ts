import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@trafficflow/db";
import { resetStorageStatsAttempts, storageStatsPass } from "../src/storage-stats.js";

/** When every check changed, the walk reads the folder counts itself; the confirmation's read is wasted. */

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

const NOW = new Date(22_000_000);
const statRow = {
  mailboxId: "m0", imported: false, at: new Date(0), textLetters: 1,
  throughSeq: 1n, huskedAt: null, walkedAt: new Date(0),
};
const liveRow = { id: "m0", status: "active", importedAt: null };
const rowsByTable = new Map<unknown, unknown[]>();
rowsByTable.set(mocks.mailboxes, [liveRow]);
rowsByTable.set(mocks.mailboxStorageStats, [statRow]);
rowsByTable.set(mocks.accountSyncState, [{ nextSeq: 2n, pruned: 0n }]);
rowsByTable.set(mocks.accountStorage, []);

const returnsRow = (row: Record<string, unknown>) => ({ where: () => ({ returning: async () => [row] }) });
const takesRow = (row: Record<string, unknown>) => ({ onConflictDoUpdate: async () => undefined });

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
        return { where: async () => rowsByTable.get(table) ?? [] };
      },
    })),
    delete: mocks.remove,
    update: mocks.update,
    insert: mocks.insert,
    transaction: async (fn: (raw: unknown) => Promise<unknown>) => fn(db),
  };
  return db as unknown as Tx;
}

describe("a round with every check changed reads the folder counts once", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStorageStatsAttempts();
    mocks.remove.mockImplementation(() => ({ where: async () => [] }));
    mocks.update.mockImplementation(() => ({ set: mocks.set }));
    mocks.set.mockImplementation(returnsRow);
    mocks.insert.mockImplementation(() => ({ values: mocks.values }));
    mocks.values.mockImplementation(takesRow);
    mocks.groupBy.mockImplementation(async () => [{ mailboxId: "m0", server: 820, uncounted: 0 }]);
  });

  it("walks the changed mailbox and writes it once, with the folder counts read once", async () => {
    const db = fakeDb([[["m0", "2"]], [[35, "last", 35, 30, 0, "10000", 35]]]);
    expect(await storageStatsPass(db, { accountId: "a0", now: NOW })).toEqual({
      taken: "stale", mailboxes: 1, more: false,
    });
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);
    expect(mocks.values).toHaveBeenCalledTimes(1);
    expect(mocks.set).not.toHaveBeenCalled();
    expect(mocks.values.mock.calls[0]![0]).toEqual({
      accountId: "a0", mailboxId: "m0", letters: 35, textLetters: 30, emptied: 0, textBytes: 10_000,
      instances: 35, serverLetters: 820, counted: true, imported: false, at: NOW, throughSeq: 2n,
      huskedAt: null, walkedAt: NOW,
    });
  });

  it("confirms the unchanged mailbox with one update and one folder read", async () => {
    const db = fakeDb([[]]);
    expect(await storageStatsPass(db, { accountId: "a0", now: NOW })).toEqual({
      taken: "stale", mailboxes: 1, more: false,
    });
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledTimes(1);
    expect(mocks.values).not.toHaveBeenCalled();
    expect(mocks.set.mock.calls[0]![0]).toEqual({
      serverLetters: 820, counted: true, imported: false, at: NOW, throughSeq: 2n, huskedAt: null,
    });
  });
});