import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { mailboxes, users, type Tx } from "@trafficflow/db";
import type { ServiceContext } from "./context.js";

/** The person's own name as a letter could carry it, or null: one the edit form refuses, or an address typed as a name. */
export async function profileNameOf(tx: Pick<Tx, "select">, ctx: ServiceContext): Promise<string | null> {
  if (ctx.userId === null) return null;
  const [user] = await tx.select({ name: users.displayName }).from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.accountId, ctx.accountId))).limit(1);
  const name = user?.name.replace(/\s+/g, " ").trim() ?? "";
  if (name === "" || name.includes("@") || /[\u0000-\u001f\u007f-\u009f]/.test(name) || Array.from(name).length > 100) return null;
  return name;
}

/** The name a new mailbox row starts with, and when a person decided it. */
export interface StartingName {
  readonly displayName: string | null;
  readonly senderNameDecidedAt: Date | null;
}

/**
 * WHAT A NEW ROW STARTS WITH WHERE ITS CONNECTION NAMED NOBODY (a provider's sign-in, an older client): the newest
 * decision a person made about this address, by its time, none included. Without one nobody has decided, so the mailbox
 * sends the bare address and a new letter asks. A name nobody was shown is never written.
 */
export async function lastDecisionOn(tx: Pick<Tx, "select">, ctx: ServiceContext, address: string): Promise<StartingName> {
  const [before] = await tx.select({
    displayName: mailboxes.displayName, senderNameDecidedAt: mailboxes.senderNameDecidedAt,
  }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, ctx.accountId), isNull(mailboxes.erasedAt), isNotNull(mailboxes.senderNameDecidedAt),
      sql`lower(${mailboxes.address}) = lower(${address})`))
    .orderBy(desc(mailboxes.senderNameDecidedAt), desc(mailboxes.createdAt)).limit(1);
  return before ?? { displayName: null, senderNameDecidedAt: null };
}
