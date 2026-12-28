import { dialect } from "@trafficflow/db/dialect";
import { and, eq, sql } from "drizzle-orm";
import { DrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import {
  folderOps, folderState, flagState, junkRescues, mailboxes, organizerRequests, messageFailures, passMark, type Tx,
} from "@trafficflow/db";
import type { AccountHandles } from "./bind.js";

// A single projection for both paths. Qualify the outer id in correlated subqueries.
export function visitPredicates(accountId: string, mailboxId: string | ReturnType<typeof sql>) {
  return {
      noImportAsk: sql<boolean>`${mailboxes.profileImportAskFingerprint} is null`,
      // Both queues have partial indexes starting with the account. A hit in
      // a sibling mailbox only costs the ordinary mailbox-specific queries.
      pending: sql<boolean>`exists (select 1 from ${folderState}
        where ${folderState.accountId} = ${accountId} and ${folderState.reconcileStatus} = 'pending')
        or exists (select 1 from ${flagState}
        where ${flagState.accountId} = ${accountId} and ${flagState.reconcileStatus} = 'pending')`,
      imported: sql<boolean>`${mailboxes.initialImportCompletedAt} is not null`,
      repaired: passMark("sensitive_fp_backfill", "doneAt", accountId, mailboxId),
      sweep: sql<boolean>`${mailboxes.junkSweepRequestedAt} is not null or
        ${passMark("junk_sweep", "requestedAt", accountId, mailboxId)} is not null`,
      operations: sql<boolean>`exists (select 1 from ${folderOps}
        where ${folderOps.mailboxId} = ${mailboxId} and ${folderOps.status} = 'pending')`,
      rescues: sql<boolean>`exists (select 1 from ${junkRescues}
        where ${junkRescues.mailboxId} = ${mailboxId} and ${junkRescues.status} = 'pending')`,
      requests: sql<boolean>`exists (select 1 from ${organizerRequests}
        where ${organizerRequests.mailboxId} = ${mailboxId} and ${organizerRequests.state} in ('pending', 'sent'))`,
    sync: sql<boolean>`${mailboxes.syncRequestedAt} is not null`,
    failed: sql<boolean>`exists (select 1 from ${messageFailures}
      where ${messageFailures.mailboxId} = ${mailboxId} and ${messageFailures.resolvedAt} is null)`,
  };
}

export interface PendingRead {
  accountId: string;
  at: number;
  mailboxes: Map<string, boolean>;
}

export async function readPending(db: AccountHandles["db"], accountId: string, expected: readonly string[]): Promise<PendingRead | undefined> {
  const at = Date.now();
  try {
    const rows = await db.select({ id: mailboxes.id, ...visitPredicates(accountId, sql`"mailboxes"."id"`) })
      .from(mailboxes).where(eq(mailboxes.accountId, accountId));
    if (Date.now() - at > 1000) return;
    const answers = new Map(rows.map(row => [row.id, !row.noImportAsk || !row.imported || !row.repaired ||
      row.pending || row.sweep || row.operations || row.rescues || row.requests || row.sync || row.failed]));
    if (expected.every(id => answers.has(id))) return { accountId, at, mailboxes: answers };
  } catch {
    // A hint can only save work. The ordinary read owns error handling.
  }
  return undefined;
}

/**
 * One account binding for the reads that precede provider work. Nothing here
 * authorizes a write. Positive queue hints go through the normal live claim,
 * and an action racing a negative hint still has its own wake. Never retain a
 * hint across visits or hold a pool connection while waiting for the server.
 */
export function readVisit(db: AccountHandles["db"], accountId: string, mailboxId: string, quiet = false) {
  // The ordinary visit already reads all failures and handles pulls separately.
  const {sync, failed, ...common} = visitPredicates(accountId, mailboxId);
  return db.transaction(async (tx) => {
    const [box] = await tx.select({
      junkFolder: mailboxes.junkFolder, trashFolder: mailboxes.trashFolder, sentFolder: mailboxes.sentFolder,
      ...common, ...(quiet && {sync,failed}),
    }).from(mailboxes).where(and(eq(mailboxes.accountId, accountId), eq(mailboxes.id, mailboxId)));
    if (!box) return undefined;
    const repo = new DrizzleRepo(tx as unknown as Tx, dialect(db));
    const failures = quiet && box.failed === false ? [] : await repo.listMessageFailures(mailboxId);
    // A rename or delete changes the stored cursors before the walk.
    const folders = box.operations ? undefined : await repo.getMailboxFolders(mailboxId);
    return { ...box, failures, folders };
  });
}

// Shared by rotations. A driver that has not released its connection keeps its
// slot, even when the visit has already fallen back to the ordinary walk.
export function pendingSlots() {
  let active = 0;
  const waiting = new Set<() => void>();
  return (read: () => Promise<PendingRead | undefined>) =>
    new Promise<PendingRead | undefined>(resolve => {
      const at = Date.now();
      const begin = () => {
        waiting.delete(begin);
        active++;
        void read().then(
          result => resolve(Date.now() - at <= 1000 ? result : undefined),
          () => resolve(undefined),
        ).finally(() => {
          active--;
          clearTimeout(timeout);
          waiting.values().next().value?.();
        });
      };
      const timeout = setTimeout(() => {
        waiting.delete(begin);
        resolve(undefined);
      },1000);
      if (active < 2) begin();
      else waiting.add(begin);
    });
}
