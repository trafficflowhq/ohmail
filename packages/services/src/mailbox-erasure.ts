import { and, asc, eq, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { mailboxes, type Tx } from "@trafficflow/db";
import type { Dialect } from "@trafficflow/db/dialect";
import { mailboxAddressKey } from "@trafficflow/core/mailbox-address";
import { accountMailboxesProbe, refuseOverAccountMailboxes } from "./read-bounds.js";

/**
 * The per-mailbox erasure lives in `@trafficflow/db` (`mailbox-erasure.ts`): the request stamps
 * from here and the worker's pass sweeps from there, and the worker may import db alone. One
 * table walk, re-exported so a services caller names it where it always did.
 */
export {
  stampMailboxErasure, sweepMailboxData, erasureRemaining,
  type MailboxErasureStamp,
} from "@trafficflow/db";

/** Find copies in the same Settings group, then lock and recheck only those rows. */
export async function lockRetainedMailboxCopies(
  tx: Tx, d: Dialect,
  input: { accountId: string; mailboxId: string; address: string; pendingOnly: boolean },
): Promise<{ id: string }[]> {
  // Keep the cutoff in SQL so Postgres retains its timestamp precision.
  const connection = tx.select({ createdAt: mailboxes.createdAt }).from(mailboxes)
    .where(and(eq(mailboxes.id, input.mailboxId), eq(mailboxes.accountId, input.accountId)));
  const scope = and(
    eq(mailboxes.accountId, input.accountId),
    ne(mailboxes.id, input.mailboxId),
    eq(mailboxes.status, "disabled"),
    lt(mailboxes.createdAt, connection),
    isNull(mailboxes.erasureDoneAt),
    input.pendingOnly ? isNotNull(mailboxes.erasedAt) : undefined,
  );
  const key = mailboxAddressKey(input.address);
  const matchesAddress = (row: { address: string }) => mailboxAddressKey(row.address) === key;
  const fields = { id: mailboxes.id, address: mailboxes.address };
  // scoped-by: scope above requires mailboxes.accountId to match the requesting account.
  const candidates = await tx.select(fields).from(mailboxes).where(scope).limit(accountMailboxesProbe());
  refuseOverAccountMailboxes(candidates, "Erasing this mailbox's earlier connections");
  const ids = candidates.filter(matchesAddress).map((row) => row.id);
  if (ids.length === 0) return [];

  // Both reads apply the eligibility conditions. Compare the addresses again under the lock.
  const locked = await d.forUpdate(tx.select(fields).from(mailboxes)
    .where(and(scope, inArray(mailboxes.id, ids)))
    .orderBy(asc(mailboxes.id)));
  return locked.filter(matchesAddress);
}
