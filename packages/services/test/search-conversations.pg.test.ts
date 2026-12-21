import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { folderState, mailboxes, messages } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations, ensureSearchExtensions } from "@trafficflow/db/admin";
import { dialect } from "@trafficflow/db/dialect";
import { conversationKey } from "@trafficflow/core/conversation-fold";
import { reindexMessageSearch } from "@trafficflow/core/mail";
import { SearchService, conversationKeySql, dbFor, type SearchSort, type ServiceContext } from "@trafficflow/services";
import { MIGRATED_DB_SETUP_BUDGET_MS, pgTestUrl } from "@trafficflow/db/testing";
import { BASE_AT, WORD, keyOf, membersOf, newThread, seedLetter, seedScreenshotCase, type Letter, type Seeded } from "./_search-conversations-fixture.js";

/**
 * SEARCH DRAWS A CONVERSATION ONCE, ON REAL POSTGRES: the arms the server reads (pg_trgm, the account-keyed word
 * index, the bounded newest walk and its set read) all fold the same way, and the key the store writes in SQL is
 * core's. The newest walk reads at most the 2,000 newest letters after its cursor; a conversation with one member
 * inside that walk and one far past it stands once, at its newest.
 */
const URL = pgTestUrl(import.meta.url);
const owned = makeOwnedDb(URL);
const db = owned.db;
const svc = new SearchService();
const accounts: string[] = [];
const SORTS: readonly SearchSort[] = ["relevance", "date_desc", "date_asc", "sender", "mailbox"];

async function world(): Promise<{ ctx: ServiceContext; s: Seeded; accountId: string; mailboxId: string }> {
  const accountId = randomUUID();
  accounts.push(accountId);
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "mila@lichtgrat.example" }).returning();
  const s = await seedScreenshotCase(db, accountId, mb!.id);
  const ctx: ServiceContext = { db: dbFor(db, accountId), accountId, userId: null, now: () => new Date(BASE_AT + 40 * 3_600_000), requestId: "search-conversations" };
  return { ctx, s, accountId, mailboxId: mb!.id };
}

const byId = (s: Seeded, id: string): Letter => s.letters.find((l) => l.id === id)!;
const newest = (ls: readonly Letter[]): Letter => [...ls].sort((a, b) => b.at - a.at)[0]!;

describe("search groups by conversation (real Postgres)", () => {
  beforeAll(async () => {
    await runMigrations(URL);
    await ensureSearchExtensions(db, { concurrently: false });
  }, MIGRATED_DB_SETUP_BUDGET_MS);

  afterAll(async () => {
    for (const a of accounts) {
      await db.execute(sql`delete from message_search where account_id = ${a}`);
      await db.execute(sql`delete from folder_state where message_id in (select id from messages where account_id = ${a})`);
      await db.execute(sql`delete from messages where account_id = ${a}`);
      await db.execute(sql`delete from threads where account_id = ${a}`);
      await db.execute(sql`delete from mailboxes where account_id = ${a}`);
    }
    await owned.close();
  });

  it("one row per conversation in every order, a stable walk, counts in conversations; an older client's answer per letter", async () => {
    const { ctx, s } = await world();
    const plain = await svc.search(ctx, { q: WORD, sort: "date_desc" });
    expect(plain.items).toHaveLength(s.letters.filter((l) => l.matches).length);
    expect(plain).not.toHaveProperty("grouped");
    for (const sort of SORTS) {
      const r = await svc.search(ctx, { q: WORD, sort, group: "conversation" });
      const keys = r.items.map((m) => conversationKey(m));
      expect(new Set(keys).size, sort).toBe(keys.length);
      expect(keys, sort).toHaveLength(5);
      expect(r.conversations, sort).toBe(5);
      expect(r.items.every((m) => byId(s, m.id).matches && m.conversation?.key === conversationKey(m)), sort).toBe(true);
      const walk = async (): Promise<string[]> => {
        const ids: string[] = [];
        let cursor: string | undefined;
        for (let guard = 0; guard < 20; guard++) {
          const p = await svc.search(ctx, { q: WORD, sort, limit: 2, parts: "page", group: "conversation", ...(cursor ? { cursor } : {}) });
          ids.push(...p.items.map((m) => m.id));
          if (p.nextCursor === null) break;
          cursor = p.nextCursor;
        }
        return ids;
      };
      const first = await walk();
      const walked = first.map((id) => keyOf(s, byId(s, id)));
      expect(new Set(walked).size, `${sort}: no conversation twice across pages`).toBe(walked.length);
      if (sort !== "relevance") expect(walked, sort).toHaveLength(5);
      expect(await walk(), `${sort}: stable`).toEqual(first);
    }
    const unread = await svc.search(ctx, { q: WORD, sort: "date_desc", group: "conversation", filters: { unread: true } });
    expect(unread.items.map((m) => m.id)).toEqual([
      newest(membersOf(s, "R", (l) => l.unread)).id, newest(membersOf(s, "B", (l) => l.unread)).id, newest(membersOf(s, "A", (l) => l.unread)).id,
    ]);
    const sum = await svc.search(ctx, { q: WORD, parts: "summary", group: "conversation" });
    expect(sum.conversations).toBe(5);
    expect(sum.facets?.folder).toEqual({ INBOX: 5, "Sent Items": 2 });
  });

  it("a conversation with a member inside the newest walk and one past it stands once, at its newest", async () => {
    const { ctx, s, accountId, mailboxId } = await world();
    const t = await newThread(db, accountId, "Fernquell Jahresvertrag");
    const old = await seedLetter(db, accountId, mailboxId, { subject: "Fernquell Jahresvertrag", from: "nora@fernquell.example", at: BASE_AT - 400 * 3_600_000, threadId: t });
    // 2,100 letters newer than that member and older than the rest of the case, none of them a match.
    const filler = Array.from({ length: 2_100 }, (_, i) => ({
      accountId, mailboxId, messageIdHeader: `<fill-${i}-${randomUUID()}@fixture.example>`, bodyHash: randomUUID(), dedupKey: `fill:${randomUUID()}`,
      subject: `Lieferschein ${i}`, fromAddress: "lager@lichtgrat.example", date: new Date(BASE_AT - (399 - (i * 399) / 2_100) * 3_600_000),
      nativeLocator: { folder: "INBOX", ref: `9:${i}` }, snippet: "", unread: false,
    }));
    const rows = await db.insert(messages).values(filler).returning({ id: messages.id });
    await db.insert(folderState).values(rows.map((r) => ({
      messageId: r.id, accountId, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us" as const, reconcileStatus: "reconciled" as const, conflict: false,
    })));
    const recent = await seedLetter(db, accountId, mailboxId, { subject: "Re: Fernquell Jahresvertrag", from: "nora@fernquell.example", at: BASE_AT + 25 * 3_600_000, threadId: t });
    // As ingest writes each letter's document with it: the account's backfill ran with the case.
    for (const id of [old, recent]) await reindexMessageSearch(db as never, accountId, id);
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 30; guard++) {
      const p = await svc.search(ctx, { q: WORD, sort: "date_desc", limit: 2, parts: "page", group: "conversation", ...(cursor ? { cursor } : {}) });
      ids.push(...p.items.map((m) => m.id));
      if (p.nextCursor === null) break;
      cursor = p.nextCursor;
    }
    expect(ids[0]).toBe(recent);
    expect(ids).not.toContain(old);
    expect(ids).toHaveLength(6);
    expect(new Set(ids.map((id) => (id === recent ? t : keyOf(s, byId(s, id))))).size).toBe(6);
    // The file's time box holds the walk: a fold read again for every letter of the account took 30 s a page here.
  });

  it("the store writes the conversation key exactly as core does", async () => {
    const { ctx, s } = await world();
    const d = dialect(ctx.db);
    const rows = await d.exec(ctx.db, sql`select m.id, m.thread_id, ${conversationKeySql(d, sql`m.thread_id`, sql`m.id`)} as k
      from messages m where m.account_id = ${ctx.accountId}`);
    expect(rows.length).toBe(s.letters.length);
    for (const [id, threadId, k] of rows) {
      expect(k).toBe(conversationKey({ id: String(id), threadId: threadId === null ? null : String(threadId) }));
    }
  });
});
