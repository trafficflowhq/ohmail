import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { mailboxes, messages } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makePooledDb, closePooledDbs } from "@trafficflow/db/cloud";
import { pgTestUrl } from "@trafficflow/db/testing";
import { dbFor } from "../src/context.js";
import { SearchService } from "../src/search-service.js";

const url = pgTestUrl(import.meta.url);
const account = randomUUID();
const other = randomUUID();
const now = new Date("2026-09-25T12:00:00.000Z");

beforeAll(async () => { await runMigrations(url); });
afterAll(async () => {
  const db = makePooledDb(url);
  try {
    for (const id of [account, other]) {
      await db.execute(sql`delete from messages where account_id = ${id}`);
      await db.execute(sql`delete from mailboxes where account_id = ${id}`);
    }
  } finally {
    await closePooledDbs();
  }
});

it("lists inbound senders across the account's mailboxes and excludes another account's mail", async () => {
  const db = makePooledDb(url);
  const sender = "noreply@forge.example";
  const future = new Date("2099-01-01T00:00:00.000Z");
  for (const [i, accountId] of [account, account, other].entries()) {
    const [box] = await db.insert(mailboxes).values({
      accountId, provider: "imap", address: `inbox-${i}@boxes.example`,
    }).returning();
    await db.insert(messages).values({
      accountId, mailboxId: box!.id, fromAddress: i === 0 ? sender : sender.toUpperCase(),
      fromName: accountId === account ? "Release Bulletin" : "Other account",
      date: now, bodyHash: "sender", dedupKey: randomUUID(),
    });
    if (i === 0) {
      await db.insert(messages).values({
        accountId, mailboxId: box!.id, fromAddress: sender, fromName: "A future claim",
        date: future, bodyHash: "future", dedupKey: randomUUID(),
      });
    }
  }
  const ctx = { db: dbFor(db, account), accountId: account, userId: null, now: () => now, requestId: "search-senders" };
  const result = await new SearchService().search(ctx, { q: "", parts: "senders" });
  expect(result.senders).toEqual([{ address: sender, name: "Release Bulletin", count: 3, lastAt: future.getTime() }]);
});
