import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { folderState, mailboxes, messageBodies, messages, accountPass, writePassProgress } from "@trafficflow/db";
import { closePooledDbs, makePooledDb } from "@trafficflow/db/cloud";
import { runMigrations, ensureSearchExtensions } from "@trafficflow/db/admin";
import { pgTestUrl } from "@trafficflow/db/testing";
import { upsertMessageSearch } from "@trafficflow/core/mail";
import { SearchService, ServiceError } from "@trafficflow/services";
import type { ServiceContext } from "@trafficflow/services";

/**
 * A SEARCH CANNOT HOLD THE POOL (real Postgres, the hosted handle). Every statement here is made slow the same way:
 * a side session holds `message_search` in ACCESS EXCLUSIVE mode, so a search's read waits on the lock with its
 * connection held, as a slow read does. Then: a page past its time limit answers a normal page that says so and its
 * connection is back; a client that leaves is answered at once and its statement ends within the limit; one
 * account's new questions do not stack; and a plain read on the same pool gets a connection while searches wait.
 */
const PG_URL = pgTestUrl(import.meta.url);
const NOW = new Date("2026-12-21T11:18:00.000Z");
const ME = randomUUID();
const NEIGHBOURS = Array.from({ length: 8 }, () => randomUUID());
const svc = new SearchService();
/** What the route hands the service: a handle from the host's factory, the client's leave when it has one. */
const ctx = (accountId: string, signal?: AbortSignal): ServiceContext => ({
  db: makePooledDb(PG_URL) as never, accountId, userId: null, now: () => NOW, requestId: "search-limits",
  ...(signal ? { searchSignal: signal } : {}),
} as ServiceContext);

/** The page's time limit, read off the answer's own bound in the service (2.5 s), plus slack for a loaded host. */
const PAGE_LIMIT_MS = 2_500;
const SLACK_MS = 1_500;

async function seed(accountId: string, n: number): Promise<void> {
  const db = makePooledDb(PG_URL);
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: `${accountId.slice(0, 8)}@lim.example` }).returning();
  for (let i = 0; i < n; i++) {
    const [m] = await db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: "h", dedupKey: `lim:${randomUUID()}`,
      subject: `heron sighting ${i}`, fromAddress: `watcher${i % 3}@lim.example`,
      date: new Date(NOW.getTime() - i * 3_600_000), unread: false, hasAttachments: false,
      nativeLocator: { folder: "INBOX", ref: `1:${i}` },
    }).returning();
    await db.insert(messageBodies).values({ messageId: m!.id, accountId, text: `a heron by the lake, note ${i}` });
    await db.insert(folderState).values({ messageId: m!.id, accountId, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us" });
    await upsertMessageSearch(db as never, m!.id, {
      accountId, subject: `heron sighting ${i}`, from: { name: null, address: `watcher${i % 3}@lim.example` }, to: [], cc: [],
      attachmentNames: [], bodyText: `a heron by the lake, note ${i}`, source: "text",
    });
  }
  await writePassProgress(db, accountPass("search_index_backfill", accountId), { doneAt: NOW });
}

/** A side session holding the search documents: every search read waits on it until it lets go. */
async function holdDocuments(): Promise<() => Promise<void>> {
  const side = postgres(PG_URL, { max: 1, prepare: false, onnotice: () => undefined });
  const reserved = await side.reserve();
  await reserved.unsafe("begin");
  await reserved.unsafe("lock table message_search in access exclusive mode");
  return async () => {
    await reserved.unsafe("rollback");
    reserved.release();
    await side.end({ timeout: 5 });
  };
}

/** This database's statements that wait on the search documents' lock: the searches still running. */
async function waitingSearches(): Promise<number> {
  const probe = postgres(PG_URL, { max: 1, prepare: false, onnotice: () => undefined });
  try {
    const [row] = await probe.unsafe(`select count(*)::int as n from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and state = 'active' and wait_event_type = 'Lock'`);
    return Number(row?.n ?? 0);
  } finally {
    await probe.end({ timeout: 5 });
  }
}

async function until(test: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return test();
}

describe("a search cannot hold the pool (real Postgres, the hosted handle)", () => {
  beforeAll(async () => {
    await runMigrations(PG_URL);
    await ensureSearchExtensions(makePooledDb(PG_URL) as never, { concurrently: false });
    await seed(ME, 6);
    for (const n of NEIGHBOURS) await seed(n, 2);
    // Warm: each account's marker is read once, so a later search's first statement reads no search document.
    for (const a of [ME, ...NEIGHBOURS]) await svc.search(ctx(a), { q: "heron", parts: "page", limit: 4 });
  }, 180_000);

  afterAll(async () => {
    const db = makePooledDb(PG_URL);
    for (const a of [ME, ...NEIGHBOURS]) {
      await db.execute(sql`delete from message_search where account_id = ${a}`);
      await db.execute(sql`delete from folder_state where message_id in (select id from messages where account_id = ${a})`);
      await db.execute(sql`delete from message_bodies where message_id in (select id from messages where account_id = ${a})`);
      await db.execute(sql`delete from messages where account_id = ${a}`);
      await db.execute(sql`delete from mailboxes where account_id = ${a}`);
      await db.execute(sql`delete from account_settings where account_id = ${a}`);
    }
    await closePooledDbs();
  });

  it("CONTROL: unhindered, the page answers whole", async () => {
    const r = await svc.search(ctx(ME), { q: "heron", parts: "page", limit: 4 });
    expect(r.items).toHaveLength(4);
    expect((r as { partial?: unknown }).partial).toBeUndefined();
  });

  it("a page past its time limit answers a normal page that says so, and its connection is back at once", async () => {
    const release = await holdDocuments();
    let again: string | null = null;
    try {
      const t0 = Date.now();
      const r = await svc.search(ctx(ME), { q: "heron", parts: "page", limit: 4 });
      again = r.nextCursor;
      const took = Date.now() - t0;
      expect((r as { partial?: unknown }).partial).toBe("time");
      expect(r.items).toEqual([]);
      expect(r.totalExact).toBe(false);
      // Asked again, the page may find what this one could not: an older client follows an empty page's cursor.
      expect(r.nextCursor).toEqual(expect.any(String));
      expect(took).toBeGreaterThanOrEqual(PAGE_LIMIT_MS - 100);
      expect(took).toBeLessThan(PAGE_LIMIT_MS + SLACK_MS);
      expect(await waitingSearches(), "no statement of it still waits").toBe(0);
    } finally {
      await release();
    }
    // The page asked again with that cursor, the lock gone, answers whole: page one, read from the start.
    const whole = await svc.search(ctx(ME), { q: "heron", parts: "page", limit: 4, cursor: again! });
    expect(whole.items).toHaveLength(4);
    expect((whole as { partial?: unknown }).partial).toBeUndefined();
    expect(whole.items.map((m) => m.id)).toEqual((await svc.search(ctx(ME), { q: "heron", parts: "page", limit: 4 })).items.map((m) => m.id));
  }, 30_000);

  it("a count past its time limit is a lower bound that says so, with no facets", async () => {
    const release = await holdDocuments();
    try {
      for (const parts of ["estimate", "summary"] as const) {
        const r = await svc.search(ctx(ME), { q: "heron", parts, limit: 4 });
        expect((r as { partial?: unknown }).partial, parts).toBe("time");
        expect(r.totalExact, parts).toBe(false);
        expect(r.facets, parts).toBeNull();
      }
    } finally {
      await release();
    }
  }, 30_000);

  it("a client that leaves is answered at once, and its statement ends within the page's limit", async () => {
    const release = await holdDocuments();
    try {
      const left = new AbortController();
      const asked = svc.search(ctx(ME, left.signal), { q: "heron", parts: "page", limit: 4 });
      const outcome = asked.then(() => "answered", (err: unknown) => err);
      expect(await until(async () => (await waitingSearches()) === 1, 2_000), "the search reached its read").toBe(true);
      const t0 = Date.now();
      left.abort();
      const err = await outcome;
      expect(Date.now() - t0, "answered at once").toBeLessThan(300);
      expect(err).toBeInstanceOf(ServiceError);
      expect((err as ServiceError).code).toBe("search_superseded");
      expect(await until(async () => (await waitingSearches()) === 0, PAGE_LIMIT_MS + SLACK_MS), "the statement ended").toBe(true);
    } finally {
      await release();
    }
  }, 30_000);

  it("one account's new questions do not stack: the older are answered at once and one statement runs", async () => {
    const release = await holdDocuments();
    try {
      const said = ["he", "her", "hero", "heron"].map((q, i) => new Promise<unknown>((r) => setTimeout(r, i * 100))
        .then(() => svc.search(ctx(ME), { q, parts: "page", limit: 4 }))
        .then((x) => x, (err: unknown) => err));
      await new Promise((r) => setTimeout(r, 500));
      expect(await waitingSearches(), "one statement of this account at a time").toBe(1);
      const out = await Promise.all(said);
      for (const older of out.slice(0, 3)) expect((older as ServiceError).code).toBe("search_superseded");
      const newest = out[3] as { partial?: unknown; items: unknown[] };
      expect(newest.partial === "time" || newest.partial === "busy", "the newest answers, never a fault").toBe(true);
    } finally {
      await release();
    }
  }, 30_000);

  it("while searches wait on a slow read, a plain read on the same pool gets a connection at once", async () => {
    const release = await holdDocuments();
    const db = makePooledDb(PG_URL);
    try {
      const searches = NEIGHBOURS.map((a) => svc.search(ctx(a), { q: "heron", parts: "page", limit: 4 }).then((x) => x, (err: unknown) => err));
      await new Promise((r) => setTimeout(r, 300));
      expect(await waitingSearches(), "searches hold at most their share of the pool").toBeLessThanOrEqual(2);
      const t0 = Date.now();
      await db.execute(sql`select 1`);
      expect(Date.now() - t0, "the plain read did not wait for a search").toBeLessThan(500);
      const out = await Promise.all(searches);
      for (const r of out) {
        expect(r instanceof Error, String(r)).toBe(false);
        expect(["time", "busy"]).toContain((r as { partial?: unknown }).partial);
      }
    } finally {
      await release();
    }
  }, 60_000);
});
