import { expect, it } from "vitest";
import { mailboxes, messageFailures, mailboxFolders } from "@trafficflow/db";
import { brandDialect } from "@trafficflow/db/dialect";
import { readVisit } from "../src/start/visit-reads.js";

const boxRow = {
  junkFolder: null, trashFolder: null, sentFolder: null, noImportAsk: true, pending: false,
  imported: true, repaired: true, sweep: false, operations: false, rescues: false, requests: false,
  sync: false, failed: false,
};
const storedFailure = {folder: "INBOX", uid: 7, uidvalidity: 2, code: "parse", attempts: 1};
const readFailure = {folder: "INBOX", uid: 7, uidValidity: "2", code: "parse", attempts: 1};

function fakeDb(failures: readonly Record<string, unknown>[]) {
  const counts = {mailboxes: 0, messageFailures: 0, mailboxFolders: 0};
  const tx = {
    select: (fields: Record<string, unknown> = {}) => ({
      from: (table: unknown) => ({
        where: async () => {
          if (table === mailboxes) {
            counts.mailboxes += 1;
            // A real mailbox read reports failures exactly when the ledger holds some.
            const row = {...boxRow, failed: failures.length > 0};
            return [Object.fromEntries(Object.entries(row).filter(([key]) => key in fields))];
          }
          if (table === messageFailures) {
            counts.messageFailures += 1;
            return failures.map(row => ({...row}));
          }
          counts.mailboxFolders += 1;
          return [];
        },
      }),
    }),
  };
  const db = brandDialect({
    transaction: (run: (handle: unknown) => unknown) => run(tx),
  }, "sqlite");
  return {db, counts};
}

it("a quiet visit skips the ledger query when the mailbox read already says none stands", async () => {
  const {db, counts} = fakeDb([]);
  const visit = await readVisit(db as never, "account", "box", true);
  expect(visit).toEqual({...boxRow, failures: [], folders: []});
  expect(counts).toEqual({mailboxes: 1, messageFailures: 0, mailboxFolders: 1});
});

it("every other combination still reads the ledger and the folders", async () => {
  for (const quiet of [true, false]) {
    for (const failures of [[], [storedFailure]]) {
      if (quiet && failures.length === 0) continue;
      const {db, counts} = fakeDb(failures);
      const visit = await readVisit(db as never, "account", "box", quiet);
      const expectedFailures = failures.length === 0 ? [] : [readFailure];
      const {sync, failed, ...withoutHints} = boxRow;
      const hints = {sync: false, failed: failures.length > 0};
      expect(visit).toEqual({
        ...(quiet ? {...withoutHints, ...hints} : withoutHints), failures: expectedFailures, folders: [],
      });
      if (!quiet) expect(visit).not.toHaveProperty("failed");
      if (!quiet) expect(visit).not.toHaveProperty("sync");
      expect(counts).toEqual({mailboxes: 1, messageFailures: 1, mailboxFolders: 1});
    }
  }
});