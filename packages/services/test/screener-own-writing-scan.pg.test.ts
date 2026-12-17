import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { brandDialect } from "@trafficflow/db/dialect";
import { accounts, mailboxes } from "@trafficflow/db";
import { schema } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { recipientsOfOwnWriting } from "@trafficflow/core/adapters/drizzle-repo";

/**
 * THE OWN-WRITING SCAN READS ONLY THE COPIES AFTER THE CONSENT POINT (hotfix 2.1.29, 17 Dec).
 *
 * `GET /screener` reads the account's own writing (`readScreeningEvidence` → `recipientsOfOwnWriting`)
 * when an advised sender writes from a custom domain. The scope's automatic-reply test (a mailbox
 * subquery and three header reads) ran at the messages scan, for EVERY Sent copy the account ever
 * stored, before the join that brings the consent point, so a large Sent folder took the request
 * past the API's statement ceiling (500 `PostgresError` 57014). Real Postgres: the plan is the
 * defect, PGlite has none to show.
 *
 * Both tests seed one account whose Sent folder holds {@link BEFORE} copies from before the
 * consent point and three after it. Seen failing on v2.1.28: the subplan ran {@link BEFORE}+3 times,
 * and the read under the ceiling below was cancelled with 57014.
 */
const PG_UP = await realPgAvailable();
const BEFORE = 20_000;
const AFTER = ["ana@after.test", "ben@after.test", "cy@after.test"];

let client: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;
let accountId: string;
const seen: { q: string; p: unknown[] }[] = [];

describe.skipIf(!PG_UP)("the own-writing scan on Postgres", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    client = postgres(PG_TEST_URL, {
      max: 2, onnotice: () => {},
      debug: (_c, q, p) => { if (q.includes("away_replies")) seen.push({ q, p: p as unknown[] }); },
    });
    db = brandDialect(drizzle(client, { schema }), "pg");
    accountId = randomUUID();
    const own = `own-${accountId.slice(0, 8)}@example.test`;
    await db.insert(accounts).values({ id: accountId, name: `ows-${accountId.slice(0, 8)}` });
    // The mailbox was added now: every copy dated a year back is from before the consent point.
    const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: own }).returning();
    await client`insert into mailbox_folders (mailbox_id, account_id, folder) values (${mb!.id}, ${accountId}, 'Sent')`;
    await client.unsafe(`
      with copies as (
        insert into messages (account_id, mailbox_id, body_hash, dedup_key, subject, from_address, to_addresses, date, created_at, message_id_header, native_locator)
        select $1::uuid, $2::uuid, 'h' || g, 'ows:' || $1 || ':' || g, 'Note ' || g, $3::text,
          jsonb_build_array(jsonb_build_object('address', 'old' || g || '@before.test')),
          case when g <= $4::int then now() - interval '365 days' + (g || ' seconds')::interval else now() + (g || ' seconds')::interval end,
          now() - interval '365 days', '<ows-' || g || '@example.test>', jsonb_build_object('folder', 'Sent', 'ref', '1:' || g)
        from generate_series(1, $4::int + 3) g
        returning id, account_id, mailbox_id
      ), instances as (
        insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid)
        select account_id, mailbox_id, id, 'Sent', 1, row_number() over () from copies
      )
      insert into message_bodies (message_id, account_id, headers)
      select id, account_id, jsonb_build_object('auto-submitted', jsonb_build_array('no'), 'x-mailer', jsonb_build_array('ohmail'))
      from copies`, [accountId, mb!.id, own, BEFORE]);
    // The three copies after the consent point name the three recipients the scan must return.
    await client.unsafe(`
      update messages set to_addresses = jsonb_build_array(jsonb_build_object('address',
        (array['${AFTER.join("','")}'])[(regexp_match(dedup_key, ':(\\d+)$'))[1]::int - $2::int]))
      where account_id = $1 and (regexp_match(dedup_key, ':(\\d+)$'))[1]::int > $2::int`, [accountId, BEFORE]);
    await client.unsafe("analyze messages; analyze message_instances; analyze message_bodies;");
  }, 300_000);
  afterAll(async () => { await client?.end({ timeout: 5 }); });

  it("reads the automatic-reply facts of the copies after the consent point only", async () => {
    seen.length = 0;
    const written = await recipientsOfOwnWriting(db as never, accountId);
    expect([...written.keys()].sort()).toEqual([...AFTER].sort());
    const scan = seen.find((s) => s.q.includes("order by"));
    expect(scan).toBeDefined();
    const [row] = await client.unsafe(`explain (analyze, format json) ${scan!.q}`, scan!.p as never[]);
    const loops: number[] = [];
    const walk = (n: { "Relation Name"?: string; "Actual Loops": number; Plans?: unknown[] }) => {
      if (n["Relation Name"] === "message_bodies") loops.push(n["Actual Loops"]);
      (n.Plans ?? []).forEach((c) => walk(c as typeof n));
    };
    walk((row as unknown as { "QUERY PLAN": { Plan: Parameters<typeof walk>[0] }[] })["QUERY PLAN"][0]!.Plan);
    expect(loops.length).toBeGreaterThan(0);
    // v2.1.28: BEFORE + 3 header reads, one per Sent copy ever stored.
    expect(Math.max(...loops)).toBeLessThanOrEqual(AFTER.length);
  });

  it("answers under a statement ceiling a read of every Sent copy cannot meet", async () => {
    // The API's ceiling, scaled to the seeded folder: v2.1.28 spends ~370 ms here, the scoped read
    // ~20 ms (a workstation).
    const answer = await client.begin(async (tx) => {
      await tx.unsafe("set local statement_timeout = '150ms'");
      // drizzle reads its parsers from the client's options, which a transaction handle lacks.
      Object.assign(tx, { options: client.options });
      const scoped = brandDialect(drizzle(tx as unknown as typeof client, { schema }), "pg");
      return recipientsOfOwnWriting(scoped as never, accountId);
    });
    expect(answer.size).toBe(AFTER.length);
  });
});
