import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  accountPass, lockThreadStructure, mailboxes, messageBodies, messages, messageThreadCitations,
  threads, writePassProgress, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { safeAnchorGroup } from "@trafficflow/core/adapters/drizzle-repo";

// The same index and letters, with and without a known seek. No seek always runs the full guard.
export async function checkCitationWindow(db: Tx) {
  const d = dialect(db);
  let seed = 173;
  const pick = (n: number) => (seed = seed * 16807 % 2147483647) % n;
  for (const witness of [-1, 1, 4, 5]) {
    const accountId = randomUUID();
    const [box] = await db.insert(mailboxes).values({ accountId, address: randomUUID(), provider: "imap" }).returning();
    const parent = randomUUID();
    const [source, target, outside] = await db.insert(threads).values([parent, randomUUID(), randomUUID()]
      .map(rootMessageIdHeader => ({ accountId, rootMessageIdHeader, subject: "Reply" }))).returning();
    const group = [source!.id, target!.id];
    const stamp = new Date("2025-01-01");
    const startedAt = new Date("2025-02-01");
    const letters = Array.from({ length: 7 }, (_, i) => ({
      id: accountId.slice(0, -1) + i,
      accountId, mailboxId: box!.id, threadId: i === 0 ? target!.id : outside!.id,
      messageIdHeader: i === 0 ? parent : randomUUID(), bodyHash: randomUUID(), dedupKey: randomUUID(),
      fromAddress: i === witness ? "outside" : "sender", date: i < 5 ? stamp : null,
      createdAt: stamp, updatedAt: stamp,
    }));
    const refs = letters.map((_, i) => i === witness || (i && pick(2)) ? parent : randomUUID());
    await db.transaction(async raw => {
      const tx = raw as Tx;
      await lockThreadStructure(tx, accountId);
      await tx.insert(messages).values(letters);
      await tx.insert(messageBodies).values(letters.map(({ id }, i) => ({
        accountId, messageId: id, headers: { references: ["<" + refs[i] + ">", "<near>"] },
      })));
      if (d.name === "pg") await tx.execute(sql`update messages set date = date + interval '1 microsecond'
        where account_id = ${accountId} and id = ${letters[0]!.id}`);
      const order = await tx.select({ id: messages.id, date: sql<string | null>`cast(${messages.date} as text)` })
        .from(messages).where(eq(messages.accountId, accountId))
        .orderBy(sql`${messages.date} desc nulls last, ${messages.id} desc`);
      const check = async (cursor: object) => {
        await writePassProgress(tx, accountPass("thread_citations", accountId), { startedAt, cursor: JSON.stringify(cursor) });
        return safeAnchorGroup(tx, accountId, group);
      };
      for (const after of order) {
        const { id } = after;
        const i = letters.findIndex(m => m.id === id);
        await tx.insert(messageThreadCitations).values({ accountId, messageId: id, citedId: "near", priority: 0 });
        const full = await check({});
        expect(full).toBe(witness < 0);
        expect(await check({ after, pending: [{ id, offset: 1 }] })).toBe(full);
        expect(await check({ after, skipped: { count: 1, last: [id] } })).toBe(full);
        if (i === witness) {
          expect(await check({ after, pending: [{ id, unknown: true }] })).toBe(full);
          expect(await check({ after: { ...after, date: "invalid" } })).toBe(full);
          // A tombstone can be undone after the seek without reindexing the letter.
          // Its stamp may be older than the walk's: it was taken before the undo committed.
          for (const updatedAt of [startedAt, new Date(startedAt.getTime() - 1), new Date(startedAt.getTime() - 30 * 60_000)]) {
            await tx.update(messages).set({ updatedAt }).where(eq(messages.id, id));
            expect(await check({ after })).toBe(full);
          }
          await tx.update(messages).set({ updatedAt: stamp }).where(eq(messages.id, id));
        }
        await tx.insert(messageThreadCitations).values({ accountId, messageId: id, citedId: refs[i]!, priority: 1 });
        expect(await check({ after })).toBe(await check({}));
      }
      if (d.name === "sqlite") {
        // An unreadable stored block must never be opened once the walk passed it.
        await d.exec(tx, sql`update message_bodies set headers = 'invalid' where account_id = ${accountId}`);
        expect(await check({ after: order.at(-1) })).toBe(witness < 0);
      }
    });
  }
}
