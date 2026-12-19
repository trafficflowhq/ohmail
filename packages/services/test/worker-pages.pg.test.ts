import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { acceptAccountErasure, resumeAccountErasure } from "@trafficflow/db/account-erasure";
import { schema } from "@trafficflow/db/cloud";
import { brandDialect } from "@trafficflow/db/dialect";
import { MIGRATED_DB_SETUP_BUDGET_MS, MIGRATOR_ROLE, ownServersAvailable, startLockGround, type LockGround } from "@trafficflow/db/testing";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { SENT_SHAPED_PATHS } from "@trafficflow/core/mail";

type Statement = { query: string; params: unknown[] };
type Plan = {
  "Relation Name"?: string;
  "Subplan Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Shared Hit Blocks": number;
  "Shared Read Blocks": number;
  Plans?: Plan[];
};

function visits(plan: Plan, table: string): number {
  if (plan["Relation Name"] === table) return plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
  return (plan.Plans ?? []).reduce((sum, child) => sum + visits(child, table), 0);
}

function bodyPage(plan: Plan): Plan | undefined {
  if (plan["Subplan Name"] === "CTE page") return plan;
  for (const child of plan.Plans ?? []) {
    const page = bodyPage(child);
    if (page) return page;
  }
}

function scanned(plan: Plan, table: string): number {
  const rows = plan["Relation Name"] === table
    ? (plan["Actual Rows"] + (plan["Rows Removed by Filter"] ?? 0)) * plan["Actual Loops"] : 0;
  return rows + (plan.Plans ?? []).reduce((sum, child) => sum + scanned(child, table), 0);
}

async function explain(tx: postgres.TransactionSql, statement: Statement, generic = false): Promise<Plan> {
  if (generic) {
    await tx`set local plan_cache_mode = force_generic_plan`;
    await tx.unsafe(`prepare worker_page as ${statement.query}`);
    // EXECUTE requires constants. Let Postgres quote the fixture values.
    const args = await tx`select quote_nullable(value) as arg from unnest(${tx.array(statement.params.map(String))}::text[]) as value`;
    const plan = await explain(tx, { query: `execute worker_page(${args.map((r) => r.arg).join(", ")})`, params: [] });
    await tx`deallocate worker_page`;
    await tx`set local plan_cache_mode = auto`;
    return plan;
  }
  const [row] = await tx.unsafe(`explain (analyze, buffers, format json) ${statement.query}`, statement.params as never[]);
  return row!["QUERY PLAN"][0].Plan;
}

const file = "packages/services/test/worker-pages.pg.test.ts";
describe.skipIf(!ownServersAvailable(file))("worker pages with account policies", () => {
  let ground: LockGround;
  let worker: postgres.Sql;
  const live = randomUUID();
  const closing = randomUUID();
  const box = randomUUID();
  const other = randomUUID();

  beforeAll(async () => {
    ground = await startLockGround(17, "worker_pages", "pages");
    await ground.setup("pages");
    await ground.makeRoles("pages");
    await ground.setup("pages", MIGRATOR_ROLE, { lock: "apply" });
    const seed = ground.connectAs("pages", MIGRATOR_ROLE);
    try {
      for (const account of [live, closing]) {
        const mailbox = account === live ? box : randomUUID();
        await seed`insert into accounts (id, name) values (${account}, 'pages')`;
        await seed`insert into mailboxes (id, account_id, provider, address, sent_folder)
          values (${mailbox}, ${account}, 'imap', ${mailbox}, 'Posted')`;
        await seed`insert into messages (account_id, mailbox_id, body_hash, dedup_key, unread, message_id_header, native_locator)
          select ${account}, ${mailbox}, n::text, n::text, n % 3 = 0,
            case when n % 5 <> 0 then repeat('m',case when n % 7 = 0 then 1025 else 12 end) end,
            case when n % 4 <> 0 then jsonb_build_object('folder', case n % 4 when 1 then 'sEnT' when 2 then 'Posted' else 'INBOX' end) end
          from generate_series(1, 36000) n`;
      }
      await seed`insert into message_bodies (message_id, account_id, text)
        select id, account_id, repeat('x', 512) from messages`;
      await seed`insert into message_instances (message_id, account_id, mailbox_id, folder, uidvalidity, uid, is_primary)
        select id, account_id, mailbox_id, case when dedup_key::int > 6000 then 'Archive' else 'INBOX' end,
          41, dedup_key::int, dedup_key::int % 3 <> 0 from messages where account_id = ${live}`;
      await seed`insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by)
        select id, account_id, case dedup_key::int % 5 when 1 then 'sEnT' when 2 then 'Posted' else 'INBOX' end,
          'INBOX', 'us' from messages where account_id = ${live} and dedup_key::int % 5 <> 0`;
      await seed`insert into flag_state (message_id, account_id, observed_seen, desired_seen, last_set_by)
        select id, account_id, dedup_key::int % 4 = 0, true, 'us' from messages where account_id = ${live} and dedup_key::int % 2 = 0`;
      await seed`insert into mailboxes (id, account_id, provider, address, sent_folder)
        values (${other}, ${live}, 'imap', ${other}, null)`;
      await seed`insert into messages (account_id, mailbox_id, body_hash, dedup_key, native_locator)
        select ${live}, ${other}, n::text, 'other-' || n, jsonb_build_object('folder', 'Posted')
        from generate_series(1, 30) n`;
      await seed`insert into message_instances (message_id, account_id, mailbox_id, folder, uidvalidity, uid, is_primary)
        select id, account_id, mailbox_id, 'INBOX', epoch, split_part(dedup_key, '-', 2)::int, false
        from messages cross join generate_series(41, 42) epoch where mailbox_id = ${other}`;
      await seed`insert into message_instances (message_id, account_id, mailbox_id, folder, uidvalidity, uid, is_primary)
        select id, account_id, mailbox_id, 'INBOX', 42, row_number() over (order by id), false
        from messages where mailbox_id = ${box} order by id limit 30`;
      await seed`analyze`;
    } finally {
      await seed.end();
    }
    worker = ground.connectAs("pages", "ohmail_worker");
  }, MIGRATED_DB_SETUP_BUDGET_MS);

  afterAll(async () => {
    await worker?.end();
    ground?.stop();
  });

  const statements: Statement[] = [];
  function logged(client: postgres.Sql) {
    return brandDialect(drizzle(client, {
      schema, logger: { logQuery: (query, params) => statements.push({ query, params }) },
    }), "pg");
  }

  it("keeps the exact whole-mailbox statement on Postgres", async () => {
    await logged(worker).transaction(async (tx) => {
      await tx.execute(sql`select set_config('ohmail.account', ${live}, true)`);
      const repo = makeDrizzleRepo(tx);
      statements.length = 0;
      const empty = randomUUID();
      await repo.listKnownLocators(empty);
      await repo.listKnownLocators(empty, 100);
      const pages = statements.filter(({ query }) => query.includes('from "message_instances"'));
      expect(pages).toHaveLength(2);
      // Pin the text and ordered bindings, normalizing only the random mailbox id.
      expect(createHash("sha256").update(JSON.stringify(pages, (_, value) => {
        if (typeof value === "bigint") return { bigint: String(value) };
        return value === empty ? "mailbox" : value;
      })).digest("hex"))
        .toBe("7a92818ad2d89bc38396e4659e5e5b0694ec0d9996dc5a300a877408f6301c9c");
    });
  });

  it("erases exactly the next message keys without reading parent messages", async () => {
    await logged(worker).transaction(async (tx) => {
      const ctx = { accountId: closing, db: tx, now: () => new Date() };
      await tx.execute(sql`select set_config('ohmail.account', ${closing}, true)`);
      await acceptAccountErasure(ctx, {});
      for (let page = 0; page < 3; page++) {
        const before = await tx.execute(sql`select message_id from message_bodies where message_id in
          (select id from messages where account_id = ${closing}) order by message_id limit 1001`);
        expect(before).toHaveLength(1001);
        statements.length = 0;
        await resumeAccountErasure(ctx);
        const [next] = await tx.execute(sql`select message_id, count(*) over ()::int as remaining
          from message_bodies order by message_id limit 1`);
        expect.soft(next).toEqual({ message_id: before[1000]!.message_id, remaining: 36000 - (page + 1) * 1000 });
      }
    });
    const deletion = statements.find((s) => s.query.startsWith('delete from "message_bodies"'))!;
    await worker.begin(async (tx) => {
      await tx`select set_config('ohmail.account', ${closing}, true)`;
      for (const generic of [false, true]) {
        const plan = await explain(tx, deletion, generic);
        expect.soft(visits(plan, "messages")).toBe(0);
        // With an unknown limit Postgres can hash the page and scan the outer delete target.
        // The page itself must still stop after the first thousand index entries.
        const page = bodyPage(plan)!;
        expect(page["Actual Rows"]).toBe(1000);
        expect(scanned(page, "message_bodies")).toBe(1000);
        expect(JSON.stringify(page)).toContain("message_bodies_account_idx");
        // Allow one pass over the remaining fixture after four deletes, plus the page read.
        if (generic) expect(scanned(plan, "message_bodies")).toBeLessThanOrEqual(68000 + 1000);
        else expect.soft(scanned(plan, "message_bodies")).toBeLessThanOrEqual(2000);
      }
    });
  });

  // The previous worker's body statement is copied from the version here.
  // https://github.com/trafficflowhq/ohmail/blob/7ae7f369cc/packages/db/src/account-deletion-service.ts#L678
  // The progress record counts deleted rows and marks finished tables. It never stores a last-seen id.
  async function previousBodyPage({ db, accountId }: Parameters<typeof resumeAccountErasure>[0]) {
    const [row] = await db.select({ progress: schema.accounts.erasureProgress }).from(schema.accounts)
      .where(sql`${schema.accounts.id} = ${accountId}`).for("update");
    const state = row!.progress!;
    if (state.finished.includes("message_bodies")) return;
    const result = await db.execute(sql`delete from message_bodies where message_id in
      (select id from messages where account_id = ${accountId}) and id in (with page as materialized (
        select id from message_bodies where message_id in (select id from messages where account_id = ${accountId})
        order by id limit 1000
      ) select id from page) returning id`);
    state.deleted.message_bodies = (state.deleted.message_bodies ?? 0) + result.length;
    if (result.length < 1000) state.finished.push("message_bodies");
    await db.update(schema.accounts).set({ erasureProgress: state }).where(sql`${schema.accounts.id} = ${accountId}`);
  }

  it.each(["upgrade", "rollback"])("finishes body pages across a worker %s", async (direction) => {
    const accountId = randomUUID();
    const mailbox = randomUUID();
    const seed = ground.connectAs("pages", MIGRATOR_ROLE);
    try {
      await seed`insert into accounts (id, name) values (${accountId}, 'restart')`;
      await seed`insert into mailboxes (id, account_id, provider, address) values (${mailbox}, ${accountId}, 'imap', ${mailbox})`;
      await seed`insert into messages (account_id, mailbox_id, body_hash, dedup_key)
        select ${accountId}, ${mailbox}, n::text, n::text from generate_series(1, 2507) n`;
      // Reverse the two orders so a cursor carried across the switch would miss rows.
      await seed`insert into message_bodies (id, message_id, account_id)
        select translate(id::text, '0123456789abcdef', 'fedcba9876543210')::uuid, id, account_id
        from messages where account_id = ${accountId}`;
    } finally {
      await seed.end();
    }
    const db = logged(worker);
    for (let page = 0; page < 3; page++) {
      const previous = direction === "upgrade" ? page === 0 : page > 0;
      await db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('ohmail.account', ${accountId}, true)`);
        const ctx = { accountId, db: tx, now: () => new Date() };
        if (!page) await acceptAccountErasure(ctx, {});
        const order = previous ? sql`id` : sql`message_id`;
        const expected = await tx.execute(sql`select id from message_bodies order by ${order} offset 1000`);
        if (previous) await previousBodyPage(ctx);
        else await resumeAccountErasure(ctx);
        const remaining = await tx.execute(sql`select id from message_bodies order by ${order}`);
        expect(remaining.map((r) => r.id)).toEqual(expected.map((r) => r.id));
        expect(remaining).toHaveLength(Math.max(0, 2507 - (page + 1) * 1000));
        const [row] = await tx.select({ progress: schema.accounts.erasureProgress }).from(schema.accounts);
        expect(row!.progress!.deleted.message_bodies).toBe(2507 - remaining.length);
        expect(row!.progress!.finished.includes("message_bodies")).toBe(page === 2);
      });
    }
  });

  it("matches the prior left joins across mailboxes, epochs, boundaries and limits", async () => {
    const samples: { statement: Statement; inbox: boolean; limit: number }[] = [];
    await logged(worker).transaction(async (tx) => {
      await tx.execute(sql`select set_config('ohmail.account', ${live}, true)`);
      const repo = makeDrizzleRepo(tx);
      const sent = sql.join(SENT_SHAPED_PATHS.map((name) => sql`${name}`), sql`, `);
      async function compare(mailbox: string, epoch: number, folder: string, start: number, end: number, limit: number) {
        const expected = await tx.execute(sql`select i.folder, i.uid::int, i.uidvalidity::text as "uidValidity",
            case when length(m.message_id_header) <= 1024 then m.message_id_header end as "messageId",
            coalesce(f.observed_seen, not m.unread) as seen
          from message_instances i join messages m on m.id = i.message_id
          join mailboxes b on b.id = i.mailbox_id
          left join flag_state f on f.message_id = i.message_id
          left join folder_state s on s.message_id = i.message_id
          where i.mailbox_id = ${mailbox} and i.folder = ${folder} and i.uidvalidity = ${epoch} and i.uid between ${start} and ${end}
            and not (i.folder = 'INBOX' and not i.is_primary
              and (coalesce(lower(m.native_locator->>'folder'), '') in (${sent}) or coalesce(m.native_locator->>'folder' = b.sent_folder, false))
              and (s.desired_folder is null or lower(s.desired_folder) in (${sent}) or coalesce(s.desired_folder = b.sent_folder, false)))
          order by i.uid limit ${limit}`);
        statements.length = 0;
        const rows = await repo.listKnownLocatorRange(mailbox, folder, String(epoch), start, end, limit);
        expect(rows).toEqual([...expected]);
        expect(statements).toHaveLength(end < start ? 0 : 1);
        return statements[0]!;
      }
      for (const folder of ["INBOX", "Archive"]) {
        for (const start of [1, 179, 6031, 35991]) {
          const statement = await compare(box, 41, folder, start, start + 600, 512);
          if ((folder === "Archive" && start === 6031) || (folder === "INBOX" && start === 1)) {
            samples.push({ statement, inbox: folder === "INBOX", limit: 512 });
          }
        }
      }
      samples.push({ statement: await compare(box, 41, "Archive", 1, 36000, 1), inbox: false, limit: 1 });
      for (const mailbox of [box, other]) {
        for (const epoch of [41, 42]) {
          for (const [start, end, limit] of [[1, 30, 30], [1, 30, 60], [5, 4, 1], [36001, 36002, 2]] as const) {
            await compare(mailbox, epoch, "INBOX", start, end, limit);
          }
        }
      }
    });
    await worker.begin(async (tx) => {
      await tx`select set_config('ohmail.account', ${live}, true)`;
      for (const { statement, inbox, limit } of samples) {
        for (const generic of [false, true]) {
          const plan = await explain(tx, statement, generic);
          expect(JSON.stringify(plan)).toContain("message_instances_locator_uq");
          expect.soft(plan["Actual Rows"]).toBe(limit);
          expect.soft(scanned(plan, "messages")).toBeLessThanOrEqual(limit === 1 ? 1 : 601);
          expect.soft(scanned(plan, "flag_state")).toBeLessThanOrEqual(limit);
          if (inbox) {
            expect.soft(visits(plan, "folder_state")).toBeGreaterThan(0);
            // At most one in six seeded candidates is a secondary Sent copy.
            expect.soft(visits(plan, "folder_state")).toBeLessThanOrEqual(601);
            expect.soft(scanned(plan, "folder_state")).toBeLessThanOrEqual(101);
          } else expect.soft(visits(plan, "folder_state")).toBe(0);
        }
      }
    });
  });
});
