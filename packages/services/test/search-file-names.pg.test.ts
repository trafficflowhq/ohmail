import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { attachments, folderState, mailboxes, messageBodies, messages, accountPass, writePassProgress } from "@trafficflow/db";
import { closePooledDbs, makePooledDb } from "@trafficflow/db/cloud";
import { runMigrations, ensureSearchExtensions } from "@trafficflow/db/admin";
import { pgTestUrl, recordPgWire } from "@trafficflow/db/testing";
import { upsertMessageSearch } from "@trafficflow/core/mail";
import { SearchService } from "@trafficflow/services";
import type { ServiceContext } from "@trafficflow/services";

/**
 * FILE NAMES ON REAL POSTGRES: the search setup builds the attachments' name key, the file name's read takes it (the
 * account, then the name's prefix: one range, never a scan of the account's attachments), and page one of a file name
 * that nothing matches exactly reads its typo tier as a statement of its own under that tier's own time limit, never
 * inside the page's one statement.
 */
const wire = recordPgWire();
const PG_URL = pgTestUrl(import.meta.url);
const NOW = new Date("2026-12-21T11:18:00.000Z");
const ME = randomUUID();
const OTHER = randomUUID();
const svc = new SearchService();
const ctx = (): ServiceContext => ({ db: makePooledDb(PG_URL) as never, accountId: ME, userId: null, now: () => NOW, requestId: "file-names" });
let invoice = "";

async function seed(accountId: string, n: number): Promise<string> {
  const db = makePooledDb(PG_URL);
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: `${accountId.slice(0, 8)}@fn.example` }).returning();
  let first = "";
  for (let i = 0; i < n; i++) {
    const [m] = await db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: "h", dedupKey: `fn:${randomUUID()}`, subject: `statement ${i}`,
      fromAddress: "billing@fn.example", date: new Date(NOW.getTime() - i * 3_600_000), unread: false, hasAttachments: true,
      nativeLocator: { folder: "INBOX", ref: `1:${i}` },
    }).returning();
    if (i === 0) first = m!.id;
    await db.insert(messageBodies).values({ messageId: m!.id, accountId, text: `your statement number ${i}` });
    await db.insert(folderState).values({ messageId: m!.id, accountId, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us" });
    await upsertMessageSearch(db as never, m!.id, {
      accountId, subject: `statement ${i}`, from: { name: null, address: "billing@fn.example" }, to: [], cc: [],
      attachmentNames: [], bodyText: `your statement number ${i}`, source: "text",
    });
  }
  await writePassProgress(db, accountPass("search_index_backfill", accountId), { doneAt: NOW });
  return first;
}

describe("file names on real Postgres", () => {
  beforeAll(async () => {
    await runMigrations(PG_URL);
    const db = makePooledDb(PG_URL);
    await ensureSearchExtensions(db as never, { concurrently: false });
    invoice = await seed(ME, 30);
    await seed(OTHER, 2);
    // Many names on both accounts, so the planner has a choice: the key's range, or the account's every attachment.
    for (const a of [ME, OTHER]) {
      await db.execute(sql`insert into attachments (id, account_id, message_id, filename, content_type, size_bytes)
        select gen_random_uuid(), ${a}::uuid, (select id from messages where account_id = ${a}::uuid order by date desc limit 1),
          'scan_' || g || '.pdf', 'application/pdf', 1000 from generate_series(1, 20000) g`);
    }
    await db.insert(attachments).values({ id: randomUUID(), accountId: ME, messageId: invoice, filename: "INV-209900123.pdf", contentType: "application/pdf", sizeBytes: 1 });
    await db.execute(sql`analyze attachments`);
    await svc.search(ctx(), { q: "statement", parts: "page", limit: 4 });
  }, 180_000);

  afterAll(async () => {
    const db = makePooledDb(PG_URL);
    for (const a of [ME, OTHER]) {
      await db.execute(sql`delete from attachments where account_id = ${a}`);
      await db.execute(sql`delete from message_search where account_id = ${a}`);
      await db.execute(sql`delete from folder_state where message_id in (select id from messages where account_id = ${a})`);
      await db.execute(sql`delete from message_bodies where message_id in (select id from messages where account_id = ${a})`);
      await db.execute(sql`delete from messages where account_id = ${a}`);
      await db.execute(sql`delete from mailboxes where account_id = ${a}`);
      await db.execute(sql`delete from account_settings where account_id = ${a}`);
    }
    await closePooledDbs();
  });

  it("the search setup builds the attachments' name key, valid", async () => {
    const rows = await makePooledDb(PG_URL).execute(sql`select i.indisvalid as valid, pg_get_indexdef(i.indexrelid) as def
      from pg_index i where i.indexrelid = to_regclass('public.attachments_account_filename_idx')`);
    const row = (rows as unknown as Array<{ valid: boolean; def: string }>)[0];
    expect(row?.valid).toBe(true);
    expect(row?.def).toMatch(/lower\(filename\) text_pattern_ops/);
  });

  it("a file name's letters are read off that key and found in the exact tier", async () => {
    const t0 = performance.now();
    const r = await svc.search(ctx(), { q: "inv-209900123.pdf", parts: "page", limit: 10 });
    const took = performance.now() - t0;
    expect(r.items.map((m) => m.id)).toEqual([invoice]);
    expect(r.tier).toBe("exact");
    console.log(`file-name hit page: ${Math.round(took)} ms (server ${r.ms} ms)`);
    const plan = await makePooledDb(PG_URL).execute(sql`explain select fa.message_id from attachments fa
      where fa.account_id = ${ME}::uuid and lower(fa.filename) like ${"inv-209900123.pdf%"} group by fa.message_id limit 2000`);
    const text = (plan as unknown as Array<Record<string, string>>).map((x) => Object.values(x)[0]).join("\n");
    expect(text).toContain("attachments_account_filename_idx");
  });

  it("an exact miss reads the typo tier on its own, under its own time limit", async () => {
    wire.start();
    const r = await svc.search(ctx(), { q: "inv-209900001.pdf", parts: "page", limit: 10 });
    const lines = wire.read().lines.flat().map(({ text }) => text);
    expect(r.items.filter((m) => m.id === invoice && r.tier === "exact")).toEqual([]);
    const limit = lines.findIndex((t) => /set_config\('statement_timeout', '1000', true\)/.test(t));
    expect(limit, "the typo tier's own limit is set").toBeGreaterThan(0);
    expect(lines.slice(0, limit).some((t) => /set_config\('statement_timeout', '2500', true\)/.test(t)), "after the page's own").toBe(true);
    expect(lines.length, "the typo tier's statement follows its limit").toBeGreaterThan(limit + 1);
  });
});
