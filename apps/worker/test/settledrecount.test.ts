import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@trafficflow/db";
import { resetStorageStatsAttempts, storageStatsPass } from "../src/storage-stats.js";

/** The second sync-state read runs only when a check could still need a confirmation. */

const mocks = vi.hoisted(() => ({
  mailboxes: {}, mailboxFolders: {}, accountSyncState: {}, accountStorage: {}, mailboxStorageStats: {},
  exec: vi.fn(), groupBy: vi.fn(), set: vi.fn(), values: vi.fn(),
  update: vi.fn(), insert: vi.fn(), remove: vi.fn(), syncReads: 0,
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
const rowsByTable = new Map<unknown, unknown[]>();
const countPage = [[350, "last", 350, 300, 0, "1000000", 350]];
const taken = { taken: "stale", mailboxes: 1, more: false };
const writtenRow = {
  accountId: "a0", mailboxId: "m0", letters: 350, textLetters: 300, emptied: 0, textBytes: 1_000_000,
  instances: 350, serverLetters: 350, counted: true, imported: true, at: NOW, throughSeq: 2n,
  huskedAt: null, walkedAt: NOW,
};
const confirmedRow = { serverLetters: 350, counted: true, imported: true, at: NOW, throughSeq: 2n, huskedAt: null };
let prunedFloor: (read: number) => bigint = () => 0n;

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
        if (table === mocks.accountSyncState) mocks.syncReads += 1;
        return {
          where: async () => (table === mocks.accountSyncState
            ? [{ nextSeq: 2n, pruned: prunedFloor(mocks.syncReads) }] : rowsByTable.get(table) ?? []),
        };
      },
    })),
    delete: mocks.remove,
    update: mocks.update,
    insert: mocks.insert,
    transaction: async (fn: (raw: unknown) => Promise<unknown>) => fn(db),
  };
  return db as unknown as Tx;
}

describe("one imported mailbox that gained mail needs at most two sync-state reads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStorageStatsAttempts();
    mocks.syncReads = 0;
    prunedFloor = () => 0n;
    rowsByTable.set(mocks.mailboxes, [{ id: "m0", status: "active", importedAt: new Date(1) }]);
    rowsByTable.set(mocks.mailboxStorageStats, [{
      mailboxId: "m0", imported: true, at: new Date(0), textLetters: 1,
      throughSeq: 1n, huskedAt: null, walkedAt: new Date(0),
    }]);
    rowsByTable.set(mocks.accountStorage, []);
    mocks.remove.mockImplementation(() => ({ where: async () => [] }));
    mocks.update.mockImplementation(() => ({ set: mocks.set }));
    mocks.set.mockImplementation((row: Record<string, unknown>) => ({ where: () => ({ returning: async () => [row] }) }));
    mocks.insert.mockImplementation(() => ({ values: mocks.values }));
    mocks.values.mockImplementation(() => ({ onConflictDoUpdate: async () => undefined }));
    mocks.groupBy.mockImplementation(async () => [{ mailboxId: "m0", server: 350, uncounted: 0 }]);
  });

  it.each([
    { label: "the change log names the mailbox", answers: [[["m0", "2"]], countPage], reads: 2, whole: true, rising: false },
    { label: "the floor rises past the mark", answers: [[], countPage], reads: 3, whole: true, rising: true },
    { label: "nothing changed", answers: [[]], reads: 2, whole: false, rising: false },
  ])("$label: $reads sync-state reads", async ({ answers, reads, whole, rising }) => {
    if (rising) prunedFloor = (read) => (read >= 2 ? 2n : 0n);
    const db = fakeDb(answers);
    expect(await storageStatsPass(db, { accountId: "a0", now: NOW })).toEqual(taken);
    expect(mocks.syncReads).toBe(reads);
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);
    if (whole) {
      expect(mocks.set).not.toHaveBeenCalled();
      expect(mocks.values).toHaveBeenCalledTimes(1);
      expect(mocks.values.mock.calls[0]![0]).toEqual(writtenRow);
    } else {
      expect(mocks.values).not.toHaveBeenCalled();
      expect(mocks.set).toHaveBeenCalledTimes(1);
      expect(mocks.set.mock.calls[0]![0]).toEqual(confirmedRow);
    }
  });
});