import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { mailboxes, messages } from "@trafficflow/db";
import { SearchService } from "../src/index.js";
import { makeCtx, otherAccount, seedMessage } from "./helpers.js";

/**
 * AN ADDRESS THAT MATCHES NOTHING GETS THE EMPTY PAGE WITHOUT A PAGE READ. The count statement
 * already knows there is nothing, so the answer is the count's: no id page follows. The positive
 * control does not move: a hit still costs exactly one id page, and an exact result carries no
 * `totalExact`.
 */

type Query = (text: unknown, params?: unknown, ...rest: unknown[]) => Promise<unknown>;

/** Standalone id pages the store receives during a search. */
const ID_PAGE = /^\s*select\s+[ma]\.id\s+from/i;

/** Forward every query, and note the id pages among them. */
async function withIdPages<T>(db: unknown, run: () => Promise<T>): Promise<{ value: T; pages: string[] }> {
  const client = (db as { $client: { query: Query } }).$client;
  const original = client.query;
  const pages: string[] = [];
  client.query = (text, params, ...rest) => {
    if (ID_PAGE.test(String(text))) pages.push(String(text));
    return original.call(client, text, params, ...rest);
  };
  try {
    return { value: await run(), pages };
  } finally {
    client.query = original;
  }
}

/** A world with one seeded letter of another account, and this account's import open or done. */
async function world(open: boolean) {
  const w = await makeCtx();
  const now = w.ctx.now();
  await w.db.update(mailboxes).set(open
    ? { syncProgressAt: now }
    : { initialImportCompletedAt: now }).where(eq(mailboxes.id, w.mailboxId));
  const b = await otherAccount(w.db);
  const theirs = await seedMessage(w.db, b.accountId, b.mailboxId, { from: "keeper@elsewhere.test" });
  await w.db.update(messages).set({ toAddresses: [{ name: null, address: "keeper@elsewhere.test" }] })
    .where(eq(messages.id, theirs));
  return { ...w, b };
}

/** Twelve addresses no letter bears: a small LCG from seed seventeen, digits as the tail. */
function absentAddresses(count: number): string[] {
  let s = 17;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    s = (s * 16807) % 2147483647;
    out.push(`stranger-${s % 100000}@nowhere.test`);
  }
  return out;
}

const svc = () => new SearchService();

describe("an address with nothing answers the empty page from the count alone", () => {
  it("twelve absent addresses and another account's keeper answer empty, with no id page, mid-import and once done", async () => {
    const worlds: Array<[Awaited<ReturnType<typeof world>>, boolean]> = [[await world(true), true], [await world(false), false]];
    const addresses = [...absentAddresses(12), "keeper@elsewhere.test"];
    const directions = ["from", "to", "any"] as const;
    for (const [w, importing] of worlds) {
      for (const address of addresses) {
        for (const direction of directions) {
          const { value, pages } = await withIdPages(w.db, () =>
            svc().searchByAddress(w.ctx, { address, direction }));
          expect(pages, `${direction} ${address}`).toEqual([]);
          expect(value, `${direction} ${address}`).toEqual(importing
            ? { items: [], total: 0, importing: true, direction }
            : { items: [], total: 0, direction });
        }
      }
    }
  });

  it("the control: a sender hit, a recipient hit and the any of both each take one id page", async () => {
    const w = await world(false);
    const sender = await seedMessage(w.db, w.accountId, w.mailboxId, { from: "keeper@homeward.test" });
    const recipient = await seedMessage(w.db, w.accountId, w.mailboxId, {
      from: "other@homeward.test", date: new Date("2026-07-28T10:00:00Z"),
    });
    await w.db.update(messages).set({ toAddresses: [{ name: null, address: "keeper@homeward.test" }] })
      .where(eq(messages.id, recipient));
    const ask = (direction: "from" | "to" | "any") =>
      withIdPages(w.db, () => svc().searchByAddress(w.ctx, { address: "keeper@homeward.test", direction }));

    const from = await ask("from");
    expect(from.pages, "one id page for the sender hit").toHaveLength(1);
    expect(from.value.total).toBe(1);
    expect(from.value.items.map((m) => m.id)).toEqual([sender]);
    expect("totalExact" in from.value).toBe(false);

    const to = await ask("to");
    expect(to.pages, "one id page for the recipient hit").toHaveLength(1);
    expect(to.value.total).toBe(1);
    expect(to.value.items.map((m) => m.id)).toEqual([recipient]);
    expect("totalExact" in to.value).toBe(false);

    const any = await ask("any");
    expect(any.pages, "one id page for the union").toHaveLength(1);
    expect(any.value.total).toBe(2);
    expect(any.value.items.map((m) => m.id)).toEqual([recipient, sender]);
    expect("totalExact" in any.value).toBe(false);
  });
});