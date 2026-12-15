import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PgInsertBuilder, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Tx } from "./change-log.js";
import { contacts } from "./schema-mail.js";

/**
 * A PERSON'S ACT OUTRANKS INFERENCE (`contacts.source`, mail 0148): the rows an automatic writer
 * made for these addresses become a person's. Asked by every person-side writer after its insert,
 * which conflicts silently on an existing row. Nothing downgrades a row, and a NULL row already
 * reads as a person's, so only automatic sources are touched.
 */
export async function upgradeContactsToPerson(
  tx: Tx, accountId: string, addresses: readonly string[],
): Promise<void> {
  if (addresses.length === 0) return;
  await tx.update(contacts).set({ source: "person" })
    .where(and(eq(contacts.accountId, accountId), inArray(contacts.address, [...addresses]),
      automaticSource()));
}

function automaticSource() {
  return sql`${contacts.source} in ('inferred', 'thread_admission')`;
}

/** Insert or upgrade each address in order, counting only newly inserted contacts. */
export async function upsertPersonContacts<Result extends PgQueryResultHKT>(
  insert: PgInsertBuilder<typeof contacts, Result>, accountId: string, addresses: readonly string[],
): Promise<number> {
  if (addresses.length === 0) return 0;
  // Inserting a batch and then upgrading existing rows would lock new and existing addresses out
  // of order. A single upsert visits each address once. The proposed ids distinguish inserts from
  // updates, which keep the existing contact's id, name and creation time.
  // The source is fixed for the entire statement. Only the three values that identify
  // each proposed contact need parameters, even when a conflict upgrades the source.
  const source = sql`'person'`;
  const rows = [...new Set(addresses)].sort().map((address) => ({ id: randomUUID(), accountId, address, source }));
  const proposedIds = new Set<string>(rows.map(({ id }) => id));
  const written = await insert.values(rows).onConflictDoUpdate({
    target: [contacts.accountId, contacts.address],
    set: { source },
    setWhere: automaticSource(),
  }).returning({ id: contacts.id });
  return written.filter(({ id }) => proposedIds.has(id)).length;
}
