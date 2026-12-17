import { dialect } from "@trafficflow/db/dialect";
import { and, eq, sql } from "drizzle-orm";
import { DrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import {
  folderOps, folderState, flagState, junkRescues, mailboxes, organizerRequests, passMark, type Tx,
} from "@trafficflow/db";
import type { AccountHandles } from "./bind.js";

/**
 * One account binding for the reads that precede provider work. Nothing here
 * authorizes a write. Positive queue hints go through the normal live claim,
 * and an action racing a negative hint still has its own wake. Never retain a
 * hint across visits or hold a pool connection while waiting for the server.
 */
export function readVisit(db: AccountHandles["db"], accountId: string, mailboxId: string) {
  return db.transaction(async (tx) => {
    const [box] = await tx.select({
      junkFolder: mailboxes.junkFolder, trashFolder: mailboxes.trashFolder, sentFolder: mailboxes.sentFolder,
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
    }).from(mailboxes).where(and(eq(mailboxes.accountId, accountId), eq(mailboxes.id, mailboxId)));
    if (!box) return undefined;
    const repo = new DrizzleRepo(tx as unknown as Tx, dialect(db));
    const failures = await repo.listMessageFailures(mailboxId);
    // A rename or delete changes the stored cursors before the walk.
    const folders = box.operations ? undefined : await repo.getMailboxFolders(mailboxId);
    return { ...box, failures, folders };
  });
}
