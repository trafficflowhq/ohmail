import { and, desc, eq, exists, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { changeLog, folderState, messageBodies, messageInstances, messages, rules } from "./schema-mail.js";
import type { Tx } from "./change-log.js";
import type { Dialect } from "./dialect/index.js";
import { ruleNamesSenderSql } from "./rule-match-sql.js";

/** The letters one run may bring out of the provider's Junk. */
export const JUNK_LIFT_MAX = 200;

/** Which letters of a mailbox's Junk a run looks at: `junkFolder` as the letters' place is stored. */
export interface JunkLetterScope { accountId: string; mailboxId: string; junkFolder: string; since: Date }

/**
 * THE LETTERS IN THE PROVIDER'S JUNK THAT A PERSON'S RULE MAY SPEAK FOR, newest first: first met there,
 * the sender confirmed (`pass`, locked for the move) or not spoken for (`unavailable`, read only), arrived since `since`, never moved, not read in another mail program before
 * ohmail met them, nothing the person did hangs on them, and a rule naming the sender stood when they
 * arrived. Whether that rule decides, and where to, is the router's answer (`core/rules.ts#personRulePlace`).
 */
export async function junkLettersOfNamedSenders(
  db: Tx, d: Dialect, scope: JunkLetterScope, verdict: "pass" | "unavailable",
) {
  const page = db.select({
    messageId: messages.id, nativeLocator: messages.nativeLocator, fromAddress: messages.fromAddress, fromName: messages.fromName, subject: messages.subject,
    senderCheck: messages.senderCheck, senderCheckBrand: messages.senderCheckBrand,
    observedFolder: folderState.observedFolder, headers: messageBodies.headers, bodyText: messageBodies.text,
  }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId))
    .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(
      eq(folderState.desiredFolder, "ohmail/Quarantine"),
      eq(folderState.observedFolder, scope.junkFolder),
      eq(folderState.lastSetBy, "external"),
      // For the index alone: a placement is never older than the letter's arrival, clocks aside.
      gte(folderState.updatedAt, new Date(scope.since.getTime() - 24 * 60 * 60 * 1000)),
      eq(messages.accountId, scope.accountId),
      eq(messages.mailboxId, scope.mailboxId),
      isNull(messages.deletedAt),
      eq(messages.authVerdict, verdict),
      gte(messages.arrivedAt, scope.since),
      sql`not (not ${messages.unread} and ${messages.lastReadAt} is null)`,
      exists(db.select({ one: sql`1` }).from(rules).where(and(
        eq(rules.accountId, scope.accountId), eq(rules.enabled, true), lte(rules.createdAt, messages.arrivedAt),
        ruleNamesSenderSql(
          d, { kind: rules.kind, match: rules.match, destination: rules.destination }, sql`lower(${messages.fromAddress})`,
        ),
      ))),
      sql`not exists (select 1 from message_states ms where ms.message_id = ${messages.id} and ms.state <> 'none')`,
      sql`not exists (select 1 from drafts dr where dr.in_reply_to_message_id = ${messages.id})`,
      sql`not exists (select 1 from approvals ap where ap.message_id = ${messages.id} and ap.status <> 'pending')`,
    ))
    .orderBy(desc(messages.arrivedAt), messages.id)
    .limit(JUNK_LIFT_MAX);
  const rows = verdict === "pass" ? await d.forUpdate(page, { of: folderState }) : await page;
  if (rows.length === 0) return [];
  // One read of the log for the whole page, and none where nothing waits: it has no index by letter.
  const moved = new Set((await db.selectDistinct({ id: changeLog.entityId }).from(changeLog).where(and(
    eq(changeLog.accountId, scope.accountId), eq(changeLog.entityType, "message"), eq(changeLog.op, "move"),
    inArray(changeLog.entityId, rows.map((r) => r.messageId)),
  ))).map((r) => r.id));
  return rows.filter((r) => !moved.has(r.messageId));
}

/** One letter of the provider's Junk by its coordinate there, `uidValidity` as a decimal string. */
export interface JunkCoordinate { accountId: string; mailboxId: string; folder: string; uidValidity: string; uid: number }

/** The letter ohmail holds for a coordinate in Junk: by its place on record, or by where a spam verdict parked it. */
export async function letterAtJunk(db: Tx, at: JunkCoordinate): Promise<string | null> {
  const [held] = await db.select({ id: messageInstances.messageId }).from(messageInstances).where(and(
    eq(messageInstances.mailboxId, at.mailboxId), eq(messageInstances.folder, at.folder),
    eq(messageInstances.uidvalidity, BigInt(at.uidValidity)), eq(messageInstances.uid, at.uid),
  )).limit(1);
  if (held !== undefined) return held.id;
  const [parked] = await db.select({ id: messages.id }).from(messages).where(and(
    eq(messages.accountId, at.accountId), eq(messages.mailboxId, at.mailboxId),
    sql`${messages.nativeLocator} ->> 'folder' = ${at.folder}`, sql`${messages.nativeLocator} ->> 'ref' = ${`${at.uidValidity}:${at.uid}`}`,
  )).limit(1);
  return parked?.id ?? null;
}

/** What the router reads of these letters. */
export async function lettersToPlace(db: Tx, accountId: string, messageIds: readonly string[]) {
  if (messageIds.length === 0) return [];
  return db.select({
    messageId: messages.id, fromAddress: messages.fromAddress, fromName: messages.fromName, subject: messages.subject,
    senderCheck: messages.senderCheck, senderCheckBrand: messages.senderCheckBrand,
    observedFolder: sql<string>`coalesce(${messages.nativeLocator} ->> 'folder', '')`,
    headers: messageBodies.headers, bodyText: messageBodies.text,
  }).from(messages).leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(eq(messages.accountId, accountId), inArray(messages.id, [...messageIds])));
}

/** The sender's own signature confirmed a letter its provider had said nothing about. */
export async function confirmLetterSender(db: Tx, accountId: string, messageId: string): Promise<void> {
  await db.update(messages).set({ authVerdict: "pass" }).where(and(
    eq(messages.id, messageId), eq(messages.accountId, accountId), eq(messages.authVerdict, "unavailable"),
  ));
}
