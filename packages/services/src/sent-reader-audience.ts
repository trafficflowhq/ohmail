import { and, eq, isNull, sql } from "drizzle-orm";
import { inSentFolderSql, normalizeMessageId } from "@trafficflow/core/mail";
import { folderState, mailboxes, messages, recordChange, recordChanges, type LedgerTx } from "@trafficflow/db";

/** Both the provider copy and the folder presented to the reader must be Sent. */
export function ownSentReaderCopy() {
  const physicalFolder = sql`${messages.nativeLocator}->>'folder'`;
  const shownFolder = sql`coalesce(${folderState.desiredFolder}, ${physicalFolder})`;
  return and(
    isNull(mailboxes.erasedAt),
    inSentFolderSql(physicalFolder, mailboxes.sentFolder),
    inSentFolderSql(shownFolder, mailboxes.sentFolder),
    sql`lower(${messages.fromAddress}) = lower(${mailboxes.address})`,
  )!;
}

export async function publishSentReaderChanges(
  tx: LedgerTx, accountId: string, draftId: string, bccMailboxId: string | undefined, mintedMessageId: string,
): Promise<bigint> {
  const seq = await recordChange(tx, { accountId, entityType: "draft", entityId: draftId, op: "update", meta: null });
  const header = normalizeMessageId(mintedMessageId);
  if (!bccMailboxId || !header) return seq;

  // Read after acquiring the account change counter. An earlier ingest is now visible
  // here. A later ingest publishes its own create after settlement commits.
  const copies = await tx.select({ id: messages.id }).from(messages)
    .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, messages.accountId)))
    .leftJoin(folderState, and(eq(folderState.messageId, messages.id), eq(folderState.accountId, messages.accountId)))
    .where(and(
      eq(messages.accountId, accountId), eq(messages.mailboxId, bccMailboxId),
      eq(messages.messageIdHeader, header), isNull(messages.deletedAt),
      ownSentReaderCopy(),
    ));
  const updates = await recordChanges(tx, copies.map(({ id }) => ({
    accountId, entityType: "message", entityId: id, op: "update", meta: null,
  })));
  return updates.at(-1) ?? seq;
}
