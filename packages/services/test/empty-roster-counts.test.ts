import { describe, expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, messages } from "@trafficflow/db";
import { ctxFor, id, svc } from "./helpers/mailbox-facts-seed.js";

/**
 * Opening the mailbox list for an account that holds no mailboxes asks for a grouped message
 * count today. There is nothing to count: the roster read says "none", so the aggregate must be
 * skipped. With a roster the count is one grouped read over `messages`, exactly when it is asked
 * for. Counted at the store's own client, on PGlite.
 */

interface QueryClient { query: (...a: unknown[]) => Promise<unknown> }

/** Every SELECT the store is handed during `run`, with its statement text. */
async function selects<T>(db: unknown, run: () => Promise<T>): Promise<{ value: T; texts: string[] }> {
  const client = (db as { $client: QueryClient }).$client;
  const texts: string[] = [];
  const real = client.query;
  client.query = (...a: unknown[]) => {
    texts.push(String(a[0]));
    return real.apply(client, a);
  };
  try {
    return { value: await run(), texts: texts.filter((t) => /^\s*select/i.test(t)) };
  } finally {
    client.query = real;
  }
}

/** The statements that group message totals per mailbox, as opposed to the filing-fact reads. */
const groupsMessages = (texts: string[]): string[] =>
  texts.filter((t) => /group by "messages"\."mailbox_id"/i.test(t));

describe("an empty roster skips the mail aggregate; a real roster gets exactly one", () => {
  it("an account with no mailboxes reads its roster and no mail count", async () => {
    const db = await makeTestDb();
    const mine = id("e1");
    const other = id("e2");
    await db.insert(accounts).values([
      { id: mine, name: "no mailboxes here" },
      { id: other, name: "the account next door" },
    ]);
    await db.insert(mailboxes).values({
      id: id("e3"), accountId: other, provider: "imap", address: "there@example.test", createdAt: new Date(0),
    });
    const ctx = ctxFor(db, mine);
    for (const counts of [true, false] as const) {
      const read = await selects(db, () => svc.list(ctx, { counts }));
      expect(read.value).toEqual([]);
      expect(read.texts, "statements for an empty roster").toHaveLength(1);
      expect(groupsMessages(read.texts)).toHaveLength(0);
    }
  });

  it("a roster of one, two or four mailboxes counts its mail once when asked", async () => {
    const db = await makeTestDb();
    let s = 175;
    const roll = (): number => {
      s = (s * 16807) % 2147483647;
      return s % 5;
    };
    for (const n of [1, 2, 4]) {
      const acct = id(`c${n}`);
      await db.insert(accounts).values({ id: acct, name: `roster of ${n}` });
      const totals: number[] = Array.from({ length: n }, roll);
      // The first mailbox holds no mail: a mailbox with nothing gets its zero from the reader.
      totals[0] = 0;
      const expectedOf = new Map<string, number>();
      for (let i = 0; i < n; i++) {
        const [mb] = await db.insert(mailboxes).values({
          accountId: acct, provider: "imap", address: `r${n}-${i}@example.test`, createdAt: new Date(0),
        }).returning();
        expectedOf.set(mb!.id, totals[i]!);
        const rows = Array.from({ length: totals[i]! }, (_x, j) => ({
          accountId: acct, mailboxId: mb!.id,
          bodyHash: `h-${acct.slice(-3)}-${i}-${j}`, dedupKey: `k-${acct.slice(-3)}-${i}-${j}`,
        }));
        if (rows.length > 0) await db.insert(messages).values(rows);
      }
      const ctx = ctxFor(db, acct);
      const counted = await selects(db, () => svc.list(ctx, { counts: true }));
      const plain = await selects(db, () => svc.list(ctx));
      expect(plain.value).toHaveLength(n);
      expect(counted.value).toHaveLength(n);
      expect("messageCount" in plain.value[0]!, "an unasked-for count is absent, not zero").toBe(false);
      for (const [i, row] of plain.value.entries()) {
        expect(counted.value[i], `the row at place ${i + 1} of ${n}`).toEqual(
          { ...row, messageCount: expectedOf.get(row.id) },
        );
      }
      expect(groupsMessages(counted.texts), "one aggregate over messages when asked").toHaveLength(1);
      expect(groupsMessages(plain.texts), "no aggregate over messages when not asked").toHaveLength(0);
    }
  });
});