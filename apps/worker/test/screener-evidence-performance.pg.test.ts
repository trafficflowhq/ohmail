import { PostgresJsSession } from "drizzle-orm/postgres-js";
import { vi, afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { ReadDeadlineError, bindDb, accounts, accountSettings, mailboxes, type Tx } from "@trafficflow/db";
import { dbFor, ScreenerService } from "@trafficflow/services";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, realPgAvailable, throwawayDb } from "@trafficflow/db/testing";
import { readScreeningEvidence } from "@trafficflow/core/adapters/drizzle-repo";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

type Plan = {
  "Shared Hit Blocks": number;
  "Shared Read Blocks": number;
  "Index Name"?: string;
  Plans?: Plan[];
};

function usesRecipientIndex(plan: Plan): boolean {
  return plan["Index Name"] === "messages_recipient_keys_column_idx" || !!plan.Plans?.some(usesRecipientIndex);
}

// A warm page took under sixteen milliseconds on the reference machine. On a busy
// host the same plans can take twice that just waiting to run. Count the actual
// page visits (hits as well as misses) and compilation on the worker's sessions.
// Replaying the Sent probe on another connection would lose its local JIT setting.
async function checkPageWork(read: () => Promise<unknown>) {
  const session = PostgresJsSession.prototype;
  const prepare = session.prepareQuery;
  const blocks: number[] = [];
  const probes: number[] = [];
  const observe = vi.spyOn(session, "prepareQuery").mockImplementation(function (this: typeof session, ...args) {
    const statement = prepare.apply(this, args);
    const [query] = args;
    if (!/^(select|with)\b/i.test(query.sql.trim())) return statement;
    const run = statement.execute.bind(statement);
    statement.execute = async (values) => {
      const rows = await this.query("explain (analyze, buffers, timing off, format json) " + query.sql, query.params);
      const [report] = rows[0]![0] as [{ Plan: Plan; JIT?: unknown }];
      expect(report.JIT).toBeUndefined();
      const plan = report.Plan;
      const visits = plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
      blocks.push(visits);
      if (usesRecipientIndex(plan)) {
        const settings = await this.query("show jit", []);
        expect(settings[0]![0]).toBe("off");
        probes.push(visits);
      }
      return run(values);
    };
    return statement;
  });
  try {
    await read();
  } finally {
    observe.mockRestore();
  }
  // About eight thousand visits for the two thousand recent copies, three
  // thousand for the held letters and under five hundred for the remaining reads.
  console.info("evidence page visits", blocks.join(", "));
  expect(blocks).toHaveLength(8);
  expect(blocks.reduce((sum, visits) => sum + visits, 0)).toBeLessThanOrEqual(12_000);
  // One batch of twenty-five indexed misses. A scan of the bulk load's pending
  // pages for each address alone took more than four hundred visits.
  expect(probes).toHaveLength(1);
  expect(probes[0]).toBeLessThanOrEqual(200);
}

describe.skipIf(!(await realPgAvailable()))("Screener evidence for a large account", () => {
  // Earlier bulk loads deepen the indexes even when their accounts differ.
  // Start from the migrated schema every time, including on a reused server.
  const fixture = throwawayDb("screener_evidence");
  let pool: OwnedDb;
  let db: Tx;
  beforeAll(async () => {
    await fixture.createFromTemplate();
    pool = makeOwnedDb(fixture.url);
    db = pool.db as unknown as Tx;
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterAll(async () => {
    try {
      await pool?.close();
    } finally {
      await fixture.drop();
    }
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  it("reads a page over 300,000 incoming and 30,000 Sent letters", async () => {
    const [database] = await db.execute(sql`select current_database() as name`);
    expect(database?.name).toBe(fixture.name);
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "large" });
    const [box] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "me@big.example" }).returning();
    await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date(Date.UTC(2026, 11, 1)), screenerAutoActAt: new Date(Date.UTC(2026, 11, 1)) });
    const mb = box!.id;
    // Each of the busy domains has thousands of letters outside the Ohbox.
    const count = 300_000;
    for (let start = 1; start <= count; start += 10000) await db.transaction(async (tx) => { await tx.execute(sql`set local statement_timeout = 0`); await tx.execute(sql`with ins as (insert into messages (account_id, mailbox_id, body_hash, dedup_key, subject, snippet, from_address, date, created_at, arrived_at, unread, to_addresses, cc_addresses, native_locator, message_id_header)
      select ${accountId}, ${mb}, 'h', 'bulk:' || g, 'subject ' || g, 'snippet', case when g % 2 = 0 then 'sender' || (g % 500) || '@dom' || (g % 30) || '.example' else 'person' || (g % 3000) || '@ibx' || (g % 400) || '.example' end,
        now() - interval '200 days', now() - interval '200 days', now() - interval '200 days', false, '[]'::jsonb, '[]'::jsonb, '{"folder":"News","ref":"1:1"}'::jsonb, 'mid' || g || '@dom.example'
      from generate_series(${start}::int, ${start + 9999}::int) g returning id, account_id, from_address)
      insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by)
      select id, account_id, case when from_address like '%@ibx%' then 'INBOX' when random() < 0.5 then 'ohmail/News' else 'Archive' end, 'ohmail/News', 'us' from ins`); });
    await db.execute(sql`insert into messages (account_id, mailbox_id, body_hash, dedup_key, subject, snippet, from_address, date, created_at, arrived_at, unread, to_addresses, cc_addresses, native_locator, auth_verdict)
      select ${accountId}, ${mb}, 'h', 'held:' || g, 'Re: hello ' || g, 'snippet', 'new' || g || '@dom' || (g % 30) || '.example',
        now() - interval '1 day', now() - interval '1 day', now() - interval '1 day', true, '[]'::jsonb, '[]'::jsonb, '{"folder":"ohmail/Screener","ref":"1:1"}'::jsonb, 'pass'
      from generate_series(1, 50) g`);
    await db.execute(sql`insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by)
      select id, account_id, 'ohmail/Screener', 'ohmail/Screener', 'us' from messages where account_id = ${accountId} and dedup_key like 'held:%'`);
    await db.execute(sql`insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid, is_primary)
      select account_id, mailbox_id, id, 'ohmail/Screener', 1, row_number() over (), true from messages where account_id = ${accountId} and dedup_key like 'held:%'`);
    await db.execute(sql`insert into message_bodies (account_id, message_id, text, headers)
      select account_id, id, 'body', jsonb_build_object('in-reply-to', jsonb_build_array('<x' || id || '@dom.example>'), 'references', jsonb_build_array('<a@x.example> <b@x.example> <c@x.example>'))
      from messages where account_id = ${accountId} and dedup_key like 'held:%'`);
    // Sent history predates the mailbox. Include both To and Cc recipients for the index.
    await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = 0`);
      await tx.execute(sql`with ins as (insert into messages (account_id, mailbox_id, body_hash, dedup_key, subject, snippet, from_address, date, created_at, arrived_at, unread, to_addresses, cc_addresses, native_locator)
        select ${accountId}, ${mb}, 'h', 'sent:' || g, 'out ' || g, 's', 'me@big.example', now() - interval '300 days', now() - interval '300 days', now() - interval '300 days', false,
          jsonb_build_array(jsonb_build_object('address', 'person' || (g % 3000) || '@ibx' || (g % 400) || '.example'), jsonb_build_object('address', 'x' || g || '@dom' || (g % 30) || '.example')),
          jsonb_build_array(jsonb_build_object('address', 'cc' || g || '@cc.example')), '{"folder":"Sent","ref":"1:1"}'::jsonb
        from generate_series(1, ${30_000}::int) g returning id, account_id, mailbox_id)
        , fs as (insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by) select id, account_id, 'Sent', 'Sent', 'us' from ins)
        insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid, is_primary)
        select account_id, mailbox_id, id, 'Sent', 2, row_number() over (), true from ins`);
    });
    // Finish indexing the bulk load before timing the warm read. Otherwise each
    // recipient probe scans the same pending pages until autovacuum catches up.
    await db.execute(sql`select gin_clean_pending_list('messages_recipient_keys_column_idx')`);
    await db.execute(sql`analyze messages; analyze folder_state; analyze message_bodies; analyze routing_decisions; analyze message_instances`);
    const result = await db.execute(sql`select id from messages where account_id = ${accountId} and dedup_key like 'held:%'`);
    const ids = Array.from(result as unknown as { id: string }[], row => row.id);
    expect(ids).toHaveLength(50);
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      const evidence = await readScreeningEvidence(db, accountId, ids, { includeWriting: true });
      times.push(performance.now() - start);
      expect(evidence.size).toBe(50);
    }
    // Keep the ten end-to-end samples for comparison with the sixteen millisecond reference.
    console.info("evidence times in ms", times.map(t => t.toFixed(2)).join(", "));
    await checkPageWork(() => readScreeningEvidence(db, accountId, ids, { includeWriting: true }));
    // A self-hosted worker and API both name the account on the pool.
    const bound = bindDb(pool.db, { account: accountId }) as unknown as Tx;
    const [policy] = await bound.execute(sql`select pg_catalog.row_security_active('public.messages') as active`);
    expect(policy?.active).toBe(false);
    const read = () => readScreeningEvidence(bound, accountId, ids, { includeWriting: true });
    expect(await read()).toStrictEqual(await readScreeningEvidence(db, accountId, ids, { includeWriting: true }));
    await checkPageWork(read);
    const gate = fakeSpendPort(); gate.exclusive();
    const classifier = { async classify() { return { destination: "ohmail/Quarantine" as const, confidence: 0.97, spam: true, rationale: "x", topic: "promotion" as const }; } };
    const res = await screenerAutoSuggestPass(db, { accountId, classifier, credits: gate });
    expect(res.bought).toBe(10);

    // A server without policies still has the whole-page deadline.
    const ctx = {
      db: dbFor(pool.db, accountId), accountId, userId: null,
      now: () => new Date(), requestId: "self-hosted",
    };
    const options = { live: true, limit: 200 };
    await expect(new ScreenerService({ readBudgetMs: 0 }).list(ctx, options)).rejects.toBeInstanceOf(ReadDeadlineError);
    const start = performance.now();
    const page = await new ScreenerService({}).list(ctx, options);
    const elapsed = performance.now() - start;
    console.info("self-hosted Screener page in ms", elapsed.toFixed(2), page.items.length);
    expect(page.items.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(3000);

    // The oldest Cc must still match exactly. Only the tagged variant needs the recent window.
    for (const [uid, peer, recipient] of [
      [1, "staff@history.example", "Staff@History.example"],
      [30_000, "news@updates.example", "news+orders@updates.example"],
    ] as const) {
      await db.execute(sql`update messages set cc_addresses = jsonb_build_array(jsonb_build_object('address', ${recipient}::text))
        where account_id = ${accountId} and id in (select message_id from message_instances
        where mailbox_id = ${mb} and folder = 'Sent' and uid = ${uid})`);
      await db.execute(sql`update messages set from_address = ${peer} where account_id = ${accountId} and id = ${ids[0]!}`);
      const single = await readScreeningEvidence(db, accountId, [ids[0]!], { includeWriting: true });
      expect(single.get(ids[0]!)?.senderHistory).toBe(true);
    }
  }, 600_000);
});
