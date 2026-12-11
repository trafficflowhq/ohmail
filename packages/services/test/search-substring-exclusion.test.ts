import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gin } from "@electric-sql/pglite/contrib/btree_gin";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { mailboxes } from "@trafficflow/db";
import { ensureSearchExtensions } from "@trafficflow/db/admin";
import { brandDialect } from "@trafficflow/db/dialect";
import { schema } from "@trafficflow/db/cloud";
import { searchIndexBackfillPass } from "@trafficflow/core/mail";
import { SearchService, dbFor } from "../src/index.js";
import { migrateFresh } from "../../db/src/testing-template.js";
import { recording, textOf, type PlanNode } from "./_search-budget-fixture.js";

const rows = 6_000;
const cases = [
  {
    name: "sparse matches use the trigram index",
    match: sql`g % 40 = 0`,
    excluded: 40,
    positions: Array.from({ length: 10 }, (_, i) => (i + 2) * 40),
    forceHash: true,
    usesIndex: true,
    historyBudget: 550,
    documentBudget: 550,
  },
  {
    name: "regular quarter matches stream to the page cut",
    match: sql`g % 4 = 0`,
    excluded: 4,
    positions: Array.from({ length: 10 }, (_, i) => (i + 2) * 4),
    forceHash: false,
    usesIndex: false,
    historyBudget: 260,
    documentBudget: 260,
  },
  {
    name: "clustered matches keep the History read bounded even with nested loops disabled",
    match: sql`g <= 6 or (g > 4000 and g % 40 = 0)`,
    excluded: 1,
    positions: [2, 3, 4, 5, 6, 4040, 4080, 4120, 4160, 4200],
    forceHash: true,
    usesIndex: true,
    historyBudget: 400,
    documentBudget: 400,
  },
];

it.each(cases)("$name beside an excluded word", async (cell) => {
  const client = new PGlite({ extensions: { btree_gin, pg_trgm } });
  try {
    await migrateFresh(client);
    const db = brandDialect(drizzle(client, { schema }), "pg");
    const accountId = randomUUID();
    const now = new Date(Date.UTC(2026, 8, 23, 12));
    const [mailbox] = await db
      .insert(mailboxes)
      .values({
        accountId,
        provider: "imap",
        address: ["inbox", "search.test"].join("@"),
      })
      .returning();
    await db.execute(sql`
      insert into messages (account_id, mailbox_id, body_hash, dedup_key, subject, from_address, date, native_locator)
      select ${accountId}, ${mailbox!.id}, 'body', 'letter-' || g,
        case when ${cell.match} then 'westharbour' else 'weekly notes' end,
        ${["sender", "search.test"].join("@")}, ${now.toISOString()}::timestamptz - make_interval(mins => g),
        jsonb_build_object('folder', 'INBOX')
      from generate_series(1, ${rows}) g
    `);
    await db.execute(sql`
      insert into message_bodies (message_id, account_id, text)
      select id, account_id, 'cancelled' from messages where dedup_key = ${`letter-${cell.excluded}`}
    `);
    expect((await searchIndexBackfillPass({ db, accountId, batch: 1_000, rounds: 7 })).marked).toBe(true);
    await ensureSearchExtensions(db, { concurrently: false });
    await db.execute(sql`analyze messages`);
    await db.execute(sql`analyze message_search`);

    const seen: SQL[] = [];
    const ctx = {
      db: dbFor(recording(db, seen), accountId),
      accountId,
      now: () => now,
      userId: null,
      requestId: "search",
    };
    const result = await new SearchService().search(ctx, {
      q: "harbour -cancelled",
      parts: "page",
      limit: 10,
    });
    expect(result.tier).toBe("exact");
    expect(result.items.map((item) => item.date)).toEqual(
      cell.positions.map((position) => new Date(now.getTime() - position * 60_000).toISOString()),
    );
    const page = seen.find((statement) => textOf(statement).includes("fused as"));
    expect(page, "the page statement").toBeDefined();
    const explained = await db.transaction(async (tx) => {
      for (const statement of seen.filter((s) => textOf(s).includes("set_config")))
        await tx.execute(statement);
      // Exercise the planner choice that used to hash History before cutting the candidates.
      if (cell.forceHash) await tx.execute(sql`set local enable_nestloop = off`);
      return tx.execute<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(
        sql`explain (analyze, format json) ${page!}`,
      );
    });
    const nodes = (node: PlanNode): PlanNode[] => [
      node,
      ...((node.Plans as PlanNode[] | undefined) ?? []).flatMap(nodes),
    ];
    const plan = nodes(explained.rows[0]!["QUERY PLAN"][0]!.Plan);
    const substring = plan.find(
      (node) =>
        String(node["Subplan Name"]).startsWith("CTE a") &&
        nodes(node).some((child) => child["Index Name"] === "message_search_head_terms_trgm_idx"),
    );
    expect(substring, "the exact substring arm can use its trigram index").toBeDefined();
    const arm = nodes(substring!);
    const rowsRead = (relation: string): number =>
      arm
        .filter((node) => node["Relation Name"] === relation)
        .reduce(
          (sum, node) =>
            sum +
            (Number(node["Actual Rows"] ?? 0) + Number(node["Rows Removed by Filter"] ?? 0)) *
              Number(node["Actual Loops"] ?? 0),
          0,
        );
    expect(rowsRead("messages"), "total History rows").toBeGreaterThan(0);
    expect(rowsRead("messages"), "total History rows").toBeLessThanOrEqual(cell.historyBudget);
    expect(rowsRead("message_search"), "total document rows").toBeLessThanOrEqual(cell.documentBudget);
    expect(
      arm.some(
        (node) =>
          node["Index Name"] === "message_search_head_terms_trgm_idx" && Number(node["Actual Loops"]) > 0,
      ),
    ).toBe(cell.usesIndex);
  } finally {
    await client.close();
  }
});
