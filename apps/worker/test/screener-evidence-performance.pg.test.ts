import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { accounts, accountSettings, mailboxes, type Tx } from "@trafficflow/db";
import { makeDb, closeDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { readScreeningEvidence } from "@trafficflow/core/adapters/drizzle-repo";
import { screenerAutoSuggestPass } from "@ohmail/organizer/screener-auto-suggest";
import { fakeSpendPort } from "../../../packages/organizer/test/_spendport.js";

describe.skipIf(!(await realPgAvailable()))("Screener evidence for a large account", () => {
  let pool: ReturnType<typeof makeDb>;
  let db: Tx;
  beforeAll(async () => { await runMigrations(PG_TEST_URL); pool = makeDb(PG_TEST_URL); db = pool as unknown as Tx; });
  afterAll(async () => { if (pool) await closeDb(); });

  it("reads a page over 300,000 incoming and 30,000 Sent letters", async () => {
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
    // The original indexed read takes four to eight milliseconds. Use a warm run to exclude startup.
    console.info("evidence times in ms", times.map(t => t.toFixed(2)).join(", "));
    expect.soft(Math.min(...times), JSON.stringify(times)).toBeLessThanOrEqual(16);
    const gate = fakeSpendPort(); gate.exclusive();
    const classifier = { async classify() { return { destination: "ohmail/Quarantine" as const, confidence: 0.97, spam: true, rationale: "x", topic: "promotion" as const }; } };
    const res = await screenerAutoSuggestPass(db, { accountId, classifier, credits: gate });
    expect(res.bought).toBe(10);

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
