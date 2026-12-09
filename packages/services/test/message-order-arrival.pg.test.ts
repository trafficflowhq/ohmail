import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { brandDialect } from "@trafficflow/db/dialect";
import { accountSettings, mailboxFolders, mailboxes } from "@trafficflow/db";
import { makeOwnedDb, schema } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { dbFor, messageService, searchService, syncService } from "@trafficflow/services";
import { statementSeam } from "./helpers/statement-seam.js";
import type { ServiceContext } from "@trafficflow/services";
import { pgTestUrl, realPgAvailable } from "@trafficflow/db/testing";

/**
 * THE ARRIVAL ORDER'S DEEP PAGE IS ONE INDEX RANGE, ON REAL POSTGRES (MSG-ORDER-CURSOR-IS-NOT-INDEX-
 * BOUNDED). The header-date keyset's `OR date IS NULL` arm walked a deep page from the top of the
 * account and threw everything above the cursor away as a filter. The arrival key is non-null, so
 * its keyset is a row comparison the btree takes as its start. Planned from the REAL builders —
 * `MessageService.list` (a view and History) and the snapshot walk — through drizzle's own
 * statements, captured by its logger and EXPLAINed with their own parameters, never a hand-spelled
 * copy: a query and a copy of it drift, and a pin on the copy measures the copy.
 */
const PG_URL = pgTestUrl(import.meta.url);
const PG_UP = await realPgAvailable(PG_URL);
const client = postgres(PG_URL, { max: 3, onnotice: () => {} });
const logged: Array<{ query: string; params: unknown[] }> = [];
const db = brandDialect(drizzle(client, {
  schema, logger: { logQuery: (query, params) => { logged.push({ query, params }); } },
}), "pg");

// The context's handle is the factory's: the binder takes a server handle only from the factory that
// registered its door.
const owned = makeOwnedDb(PG_URL);

const ACCOUNT = randomUUID();
const NEIGHBOR = randomUUID();
const largeAccount = process.env.OHMAIL_TEST_LARGE_ACCOUNT === "1";
if (largeAccount && !/^\/trafficflow_l_[a-f0-9]{12}$/.test(new URL(PG_URL).pathname)) {
  throw new Error("The million-letter profile requires a disposable lane database.");
}
const GROWN = largeAccount ? 1_000_000 : 20_000;
const SPARSE = "Receipts";
const folderId = randomUUID();
const NOW = new Date("2026-09-29T08:00:00.000Z");
/* The census rides the context's own handle: a seam at the drizzle builder of the account's handle
   sees each statement the service sends, text and parameters, as the logger saw them on the raw one. */
const ctx = (): ServiceContext => ({
  db: statementSeam(dbFor(owned.db, ACCOUNT), (query, params) => { logged.push({ query, params }); return null; }),
  accountId: ACCOUNT, userId: null, now: () => NOW, requestId: "arrival-plan",
});

/** The one statement a read issued that walks the arrival order — the page's own keyset select. */
function pageStatement(from: number): { query: string; params: unknown[] } {
  const hits = logged.slice(from).filter(({ query }) => {
    // Materializing the selected letters can also order and limit a subquery for an earlier invitation.
    const finalOrder = query.slice(query.toLowerCase().lastIndexOf("order by "));
    return /with folder_ids as materialized/i.test(query)
      || (/"messages"\."arrived_at"/.test(finalOrder) && / limit \$\d+$/i.test(finalOrder));
  });
  expect(hits, "the read must issue one arrival-ordered page statement").toHaveLength(1);
  return hits[0]!;
}

async function planOf(s: { query: string; params: unknown[] }): Promise<string> {
  const rows = await client.unsafe(`explain (analyze, costs off, timing off, summary off) ${s.query}`, s.params as never[]);
  return rows.map((r) => Object.values(r)[0] as string).join("\n");
}

/** The index node's own lines: its header and the detail lines under it, up to the next node. */
function indexNode(plan: string): string {
  const lines = plan.split("\n");
  const at = lines.findIndex((l) => l.includes("messages_account_arrival_key_idx"));
  expect(at, `the page did not walk the arrival index:\n${plan}`).toBeGreaterThanOrEqual(0);
  const depth = lines[at]!.search(/\S/);
  const out = [lines[at]!];
  for (const l of lines.slice(at + 1)) {
    if (l.includes("->") || l.search(/\S/) <= depth) break;
    out.push(l);
  }
  return out.join("\n");
}

describe.skipIf(!PG_UP)("the arrival order's deep page is one range of its index", () => {
  beforeAll(async () => {
    await runMigrations(PG_URL);
    const [mb] = await db.insert(mailboxes).values({ accountId: ACCOUNT, provider: "imap", address: "arrival@example.test" }).returning();
    await client.unsafe(`
      insert into messages (account_id, mailbox_id, message_id_header, body_hash, dedup_key, subject, from_address, date, arrived_at, native_locator, snippet, unread)
      select $1::uuid, $2::uuid, 'mid:' || g, md5(g::text), 'arrival:' || g, 's', 'x@example.test',
        case when g % 97 = 0 then null when g % 13 = 0 then timestamptz '2020-01-01' + (g || ' minutes')::interval
             else timestamptz '2026-09-01' - (g || ' minutes')::interval end,
        case when g % 3 = 0 then null else timestamptz '2026-09-01' - (g || ' minutes')::interval end,
        jsonb_build_object('folder', 'INBOX', 'ref', '1:' || g), 'hi', true
      from generate_series(1, ${GROWN}) g`, [ACCOUNT, mb!.id]);
    await client.unsafe(`
      insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by, reconcile_status, conflict)
      select id, account_id, 'INBOX', 'INBOX', 'us', 'reconciled', false from messages where account_id = $1::uuid`, [ACCOUNT]);
    await db.insert(accountSettings).values({ accountId: ACCOUNT, foldersEnabledAt: NOW });
    await db.insert(mailboxFolders).values({ id: folderId, accountId: ACCOUNT, mailboxId: mb!.id, folder: SPARSE });
    await client.unsafe(`
      update folder_state f set desired_folder = $3, observed_folder = $3
      from messages m
      where m.id = f.message_id and m.account_id = $1::uuid
        and m.native_locator->>'ref' = any($2::text[])`,
    [ACCOUNT, [0, 1, 2].map((offset) => `1:${GROWN - offset}`), SPARSE]);
    const [neighbor] = await db.insert(mailboxes).values({
      accountId: NEIGHBOR, provider: "imap", address: "neighbor@example.test",
    }).returning();
    await client.unsafe(`
      with letters as (
        insert into messages (account_id, mailbox_id, message_id_header, body_hash, dedup_key,
          subject, from_address, arrived_at, native_locator, snippet, unread)
        select $1::uuid, $2::uuid, 'mid:neighbor-' || n, md5(n::text), 'neighbor:' || n,
          's', 'another@example.test', now(), jsonb_build_object('folder', $3::text, 'ref', '1:' || n), 'hi', true
        from generate_series(1, 4000) n returning id, account_id
      )
      insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by, reconcile_status, conflict)
      select id, account_id, $3, $3, 'us', 'reconciled', false from letters`,
    [NEIGHBOR, neighbor!.id, SPARSE]);
    await client.unsafe("analyze messages");
    await client.unsafe("analyze folder_state");
  }, 120_000);
  afterAll(async () => {
    // The profiling command drops its isolated database as a unit.
    if (!largeAccount) {
      await client.unsafe("delete from folder_state where account_id in ($1::uuid, $2::uuid)", [ACCOUNT, NEIGHBOR]);
      await client.unsafe("delete from messages where account_id in ($1::uuid, $2::uuid)", [ACCOUNT, NEIGHBOR]);
      await client.unsafe("delete from mailbox_folders where account_id = $1::uuid", [ACCOUNT]);
      await client.unsafe("delete from account_settings where account_id = $1::uuid", [ACCOUNT]);
      await client.unsafe("delete from mailboxes where account_id in ($1::uuid, $2::uuid)", [ACCOUNT, NEIGHBOR]);
    }
    await owned.close();
    await client.end({ timeout: 5 });
  });

  /** Walk `pages` pages of `limit`, then plan the NEXT page's statement from its real cursor. */
  async function deepPlan(view: "all" | "imbox", pages: number, limit: number): Promise<string> {
    let cursor: string | undefined;
    for (let i = 0; i < pages; i++) {
      const p = await messageService.list(ctx(), { view, limit, ...(cursor ? { cursor } : {}) });
      cursor = p.nextCursor!;
    }
    const from = logged.length;
    await messageService.list(ctx(), { view, limit, cursor });
    return planOf(pageStatement(from));
  }

  it("History (view=all) at depth 10 000: the cursor is the Index Cond, nothing filtered away", async () => {
    const node = indexNode(await deepPlan("all", 100, 100));
    expect(node).toMatch(/Index Cond: .*ROW\(/);
    expect(node, "the deep page threw rows away instead of starting at the cursor").not.toMatch(/Rows Removed by Filter/);
  });

  it("a view list (imbox) at depth 10 000: the same range under the folder join", async () => {
    const node = indexNode(await deepPlan("imbox", 100, 100));
    expect(node).toMatch(/Index Cond: .*ROW\(/);
    expect(node).not.toMatch(/Rows Removed by Filter/);
  });

  it("keeps a sparse folder seek when another mailbox has a large same-named folder", async () => {
    const [peer] = await db.insert(mailboxes).values({
      accountId: ACCOUNT, provider: "imap", address: "peer@example.test",
    }).returning();
    try {
      await client.unsafe(`
        insert into messages (account_id, mailbox_id, message_id_header, body_hash, dedup_key,
          subject, from_address, arrived_at, native_locator, snippet, unread)
        select $1::uuid, $2::uuid, 'mid:peer-' || n, md5(n::text), 'peer:' || n,
          's', 'peer@example.test', now(), jsonb_build_object('folder', $3::text, 'ref', '1:' || n), 'hi', true
        from generate_series(1, 520) n`, [ACCOUNT, peer!.id, SPARSE]);
      await client.unsafe(`
        insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by, reconcile_status, conflict)
        select id, account_id, $2, $2, 'us', 'reconciled', false from messages where mailbox_id = $1::uuid`,
      [peer!.id, SPARSE]);
      const from = logged.length;
      const first = await messageService.list(ctx(), { view: "folder", folderId, limit: 2 });
      const statement = pageStatement(from);
      const second = await messageService.list(ctx(), { view: "folder", folderId, limit: 2, cursor: first.nextCursor! });
      expect([...first.items, ...second.items]).toHaveLength(3);
      expect(second.nextCursor).toBeNull();
      const plan = await planOf(statement);
      const candidates = plan.split("\n").findIndex((line) => line.includes("CTE folder_ids"));
      expect(plan.split("\n")[candidates + 1]).toContain("actual rows=3 loops=1");
      expect(plan.split("\n").filter((line) => line.includes("Rows Removed by Filter: 520"))).toEqual([]);
    } finally {
      await client.unsafe("delete from folder_state where message_id in (select id from messages where mailbox_id = $1::uuid)", [peer!.id]);
      await client.unsafe("delete from messages where mailbox_id = $1::uuid", [peer!.id]);
      await client.unsafe("delete from mailboxes where id = $1::uuid", [peer!.id]);
    }
  });

  it("uses the account-leading sparse folder index and preserves the scoped pages and counts", async () => {
    const from = logged.length;
    const first = await messageService.list(ctx(), { view: "folder", folderId, limit: 2 });
    const listStatement = pageStatement(from);
    const next = await messageService.list(ctx(), { view: "folder", folderId, limit: 2, cursor: first.nextCursor! });
    const letters = [...first.items, ...next.items];
    const oracle = await client.unsafe(`
      select id, extract(epoch from date)::float8 as sent, extract(epoch from arrived_at)::float8 as received
      from messages where account_id = $1::uuid and native_locator->>'ref' = any($2::text[])`,
    [ACCOUNT, [0, 1, 2].map((offset) => `1:${GROWN - offset}`)]);
    const arrival = (row: (typeof oracle)[number]): number => {
      const sent = row.sent as number | null;
      const received = row.received as number | null;
      if (received === null) return sent ?? 0;
      return sent !== null && sent <= received && received - sent <= 48 * 60 * 60 ? sent : received;
    };
    expect(first.items).toHaveLength(2);
    expect(next.nextCursor).toBeNull();
    expect(letters.map((m) => m.id)).toEqual(oracle.sort((a, b) => arrival(b) - arrival(a) || String(b.id).localeCompare(String(a.id))).map((m) => m.id));

    const countStart = performance.now();
    expect((await searchService.places(ctx())).places).toEqual([
      { folder: "INBOX", count: GROWN - 3 }, { folder: SPARSE, count: 3 },
    ]);
    const placesMs = Math.round(performance.now() - countStart);
    const timelineStart = performance.now();
    expect((await messageService.timeline(ctx())).total).toBe(GROWN);
    const timelineMs = Math.round(performance.now() - timelineStart);
    const plan = await planOf(listStatement);
    console.info(`Account size ${GROWN}. Places ${placesMs} ms. History ${timelineMs} ms.
${plan}`);
    expect(listStatement.query).toMatch(/"folder_state"\."account_id" = \$\d+/);
    expect(plan).toContain("folder_state_search_folder_idx");
    const condition = plan.split("\n").find((line) => line.includes("Index Cond:") && line.includes("desired_folder"));
    expect(condition).toContain("account_id");
    const liveArrivalWalk = plan.split("\n").find((line) =>
      line.includes("messages_account_arrival_key_idx") && !line.includes("never executed"));
    expect(liveArrivalWalk).toBeUndefined();
    if (largeAccount) {
      const dateRead = logged.length;
      const page = await searchService.search(ctx(), { limit: 15, parts: "page", filters: {
        dateFrom: new Date(Date.UTC(2025, 0, 31)).toISOString(),
        dateTo: new Date(Date.UTC(2025, 1, 1)).toISOString(),
      } });
      expect(page.items).toHaveLength(15);
      const query = logged.slice(dateRead).find((entry) => entry.query.includes("0 as pick") && entry.query.includes("m.arrived_at"));
      expect(query, "the ranged Search page must issue a recorded statement").toBeDefined();
      const datePlan = await planOf(query!);
      const scannedPast = [...datePlan.matchAll(/Rows Removed by Filter: (\d+)/g)]
        .reduce((total, match) => total + Number(match[1]), 0);
      expect(scannedPast, "the historical date range must seek instead of discarding newer mail").toBeLessThan(10_000);
    }
    if (GROWN < 1_000_000) {
      // A folder over the candidate limit still pages its complete keyset.
      await client.unsafe(`
        update folder_state set desired_folder = $2
        where message_id in (
          select message_id from folder_state where account_id = $1::uuid and desired_folder = 'INBOX'
          limit 520
        )`, [ACCOUNT, SPARSE]);
      const dense = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await messageService.list(ctx(), { view: "folder", folderId, limit: 100, cursor });
        for (const letter of page.items) {
          expect(dense.has(letter.id)).toBe(false);
          dense.add(letter.id);
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined && dense.size <= 523);
      expect(cursor).toBeUndefined();
      expect(dense.size).toBe(523);
    }
  });

  it("the snapshot window's deep page: the same range", async () => {
    let cursor: string | undefined;
    for (let i = 0; i < 30; i++) {
      const p = await syncService.getSnapshot(ctx(), { limit: 200, ...(cursor ? { cursor } : {}) });
      cursor = p.nextCursor!;
    }
    const from = logged.length;
    await syncService.getSnapshot(ctx(), { limit: 200, cursor });
    const node = indexNode(await planOf(pageStatement(from)));
    expect(node).toMatch(/Index Cond: .*ROW\(/);
    expect(node).not.toMatch(/Rows Removed by Filter/);
  });

  /* THE HISTORY RAIL: its per-month probes compare on
     the INDEXED key, so each is a range of the arrival index — in UTC and in the reader's zone. A
     `case` around the key matches no index and scanned the account per month. */
  it.each([["UTC", undefined], ["Europe/Zurich", "Europe/Zurich"]] as const)(
    "the History rail in %s probes each month through the arrival index",
    async (_zone, zone) => {
      const from = logged.length;
      await messageService.timeline(ctx(), zone ? { zone } : {});
      const stmts = logged.slice(from).filter((l) => /from messages n/.test(l.query));
      expect(stmts.length, "the rail issued no per-month probe").toBeGreaterThan(0);
      for (const st of stmts) {
        const plan = await planOf(st);
        expect(plan, `a rail probe does not use the arrival index:\n${plan}`).toContain("messages_account_arrival_key_idx");
      }
    },
  );

  it("CONTROL: without the index the same statement is a sort — the pin can go red", async () => {
    let cursor: string | undefined;
    for (let i = 0; i < 100; i++) cursor = (await messageService.list(ctx(), { view: "all", limit: 100, ...(cursor ? { cursor } : {}) })).nextCursor!;
    const from = logged.length;
    await messageService.list(ctx(), { view: "all", limit: 100, cursor });
    const stmt = pageStatement(from);
    // Dropped inside a transaction that is always rolled back: the plan leaves by the thrown value.
    class RolledBack extends Error { constructor(readonly plan: string) { super("rolled back on purpose"); } }
    const plan = await client.begin(async (tx) => {
      await tx.unsafe('drop index "messages_account_arrival_key_idx"');
      const rows = await tx.unsafe(`explain (costs off) ${stmt.query}`, stmt.params as never[]);
      throw new RolledBack(rows.map((r) => Object.values(r)[0] as string).join("\n"));
    }).then(() => "", (e: unknown) => { if (e instanceof RolledBack) return e.plan; throw e; });
    expect(plan, "the control read no plan").not.toBe("");
    expect(plan).not.toContain("messages_account_arrival_key_idx");
    expect(plan, "without the index the page is not a sort").toMatch(/Sort Key/);
  });
});
