import { brandDialect } from "@trafficflow/db/dialect";
import { drizzle } from "drizzle-orm/postgres-js";
import { readScreeningEvidence } from "@trafficflow/core/adapters/drizzle-repo";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { ACCOUNT_VIEW_RELATIONS, closePooledDbs, makePooledDb } from "@trafficflow/db/cloud";
import { lockedQueryGroundAvailable, startLockedQueryGround, type LockedQueryGround } from "../../db/test/_locked-query-ground.js";
import { bridgeTx, dbFor, type ServiceContext } from "../src/context.js";
import { ScreenerReadService } from "../src/screener-service.js";
import { statementSeam } from "./helpers/statement-seam.js";

const available = lockedQueryGroundAvailable("screener-history.pg.test.ts");
const account = randomUUID();
const now = new Date(Date.UTC(2026, 10, 10));
const at = String.fromCharCode(64);

async function seed(db: postgres.Sql) {
  await db`insert into accounts (id) values (${account})`;
  const boxes = await db`insert into mailboxes (account_id, provider, address, organizer_role, created_at, sent_folder)
    select ${account}, 'imap', 'own' || i || ${at + "fixture.invalid"}, 'organizer', '2026-10-01', 'Sent'
    from generate_series(1,8) i returning id`;
  const boxIds = boxes.map(row => row.id);
  await db`insert into mailbox_folders (account_id, mailbox_id, folder)
    select account_id, id, 'Sent' from mailboxes where account_id = ${account}`;
  await db`insert into threads (account_id, subject)
    select ${account}, n::text from generate_series(1,200) n`;
  await db`insert into messages (account_id, mailbox_id, body_hash, dedup_key, from_address, date, created_at,
      subject, snippet, native_locator, to_addresses, unread, thread_id, message_id_header)
    select b.account_id, b.id, 'letter', i::text,
      case when i <= 8000 then 'Sender' || i%2500 || ${at} || 'shop' || i%2500 || '.invalid'
        when i <= 50000 then b.address
        when i = 50001 then 'sender301' || ${at + "shop301.invalid"}
        when i = 50002 then 'another' || ${at + "shop302.invalid"}
        when i between 50100 and 50300 then 'sender303' || ${at + "shop303.invalid"}
        when i between 50400 and 50599 then 'sender304' || ${at + "shop304.invalid"}
        when i between 50600 and 50664 then 'another' || ${at + "shop305.invalid"}
        when i between 51000 and 90999 then 'neighbor' || i%1000 || ${at + "shop310.invalid"}
        else 'past' || i%9000 || ${at + "history.invalid"} end,
      stamp, stamp, 'Question ' || i, repeat(md5(i::text), 4),
      jsonb_build_object('folder', case when i between 8001 and 50000 then 'Sent' else 'INBOX' end, 'ref', '1:' || i),
      jsonb_build_array(jsonb_build_object('address', case
        when i = 8001 then ${"sender306" + at + "shop306.invalid"}
        when i = 8002 then ${"Sender308" + at + "shop308.invalid"}
        when i = 49999 then ${"sender307+tag" + at + "shop307.invalid"}
        when i between 8001 and 50000 then 'past' || i%9000 || ${at + "history.invalid"} else b.address end)),
      i <= 8000 or i between 50100 and 50664 or i%3 = 0, t.id, '<note' || i || ${at + "fixture.invalid>"}
    from generate_series(1,100000) i
    join mailboxes b on b.id = (${db.array(boxIds)}::uuid[])[1 + i%8]
    left join threads t on t.account_id = b.account_id and t.subject = (i-7800)::text
    cross join lateral (select (case when i <= 8000 or i = 8002 then '2026-11-09' else '2025-01-01' end)::timestamptz
      + i * interval '1 second' as stamp) s`;
  await db`insert into folder_state (account_id, message_id, desired_folder, observed_folder, last_set_by, reconcile_status)
    select account_id, id, folder, folder, 'external', 'settled' from messages
    cross join lateral (select case when dedup_key::int <= 8000 then 'ohmail/Screener'
      when dedup_key::int between 50100 and 50664 then 'ohmail/News'
      else native_locator->>'folder' end as folder) f where account_id = ${account}`;
  await db`insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid)
    select account_id, mailbox_id, id, native_locator->>'folder', 1, dedup_key::int
    from messages where account_id = ${account}`;
  await db`insert into message_bodies (account_id, message_id, headers)
    select account_id, id, jsonb_build_object('auto-submitted', jsonb_build_array('no'))
    from messages where account_id = ${account}`;
  await db`insert into routing_decisions (account_id, message_id, input_provenance, destination, confidence, rationale, spam, status)
    select account_id, id, 'screener_suggestion', 'ohmail/News', 0.8, 'Newsletter', false, 'suggestion'
    from messages where account_id = ${account} and dedup_key::int between 7801 and 8000`;
  // Each group's copy zero is judged. The two just-over groups include a
  // deleted or unfiled copy, neither of which establishes a relationship.
  await db`update mailboxes set trash_folder = 'Discarded' where account_id = ${account}`;
  await db`with kinds(label, others) as (values
      ('sender-limit', 200), ('sender-over', 201), ('domain-limit', 64), ('domain-over', 65),
      ('deleted', 1), ('missing', 1), ('trash', 1), ('alone', 0), ('pair', 1),
      ('public', 1), ('empty', 0), ('malformed', 0), ('neighbor', 1),
      ('news-sorted', 1), ('news-opened', 1), ('news-placed', 1), ('receipts', 1)
    ), copies as (
      select label, n,
        case when label = 'empty' then '' when label = 'malformed' then 'broken'
          else (case when n > 0 and (label like 'domain-%' or label in ('public', 'neighbor')) then 'other' else 'judged' end)
            || ${at} || (case when label = 'public' then 'gmail.com' else label || '.invalid' end) end as sender
      from kinds cross join lateral generate_series(0, others) n
    )
    insert into messages (account_id, mailbox_id, body_hash, dedup_key, from_address, unread, deleted_at)
    select ${account}, ${boxIds[0]}, 'edge', 'edge:' || label || ':' || n, sender,
      label like 'sender-%' or label like 'domain-%' or (n = 0 and label not in ('alone', 'pair')),
      case when n = 1 and label in ('deleted', 'sender-over') then now() end from copies`;
  await db`insert into folder_state (account_id, message_id, desired_folder, observed_folder, last_set_by, reconcile_status)
    select account_id, id, folder, folder, 'external', 'settled' from messages
    cross join lateral (select case
      when dedup_key = 'edge:trash:1' then 'Discarded'
      when dedup_key = 'edge:neighbor:1' then 'Archive'
      when dedup_key = 'edge:receipts:1' then 'ohmail/Receipts'
      when dedup_key like 'edge:sender-%' or dedup_key like 'edge:domain-%' or dedup_key like 'edge:news-%:1' then 'ohmail/News'
      else 'INBOX' end as folder) f
    where account_id = ${account} and dedup_key like 'edge:%'
      and dedup_key not in ('edge:missing:1', 'edge:domain-over:1')`;
  await db`update messages set open_read_at = now() where account_id = ${account} and dedup_key = 'edge:news-opened:1'`;
  await db`update folder_state set decided_at = now() where message_id in (select id from messages
    where account_id = ${account} and dedup_key = 'edge:news-placed:1')`;
  const second = randomUUID();
  await db`insert into accounts (id) values (${second})`;
  const [other] = await db`insert into mailboxes (account_id, provider, address)
    values (${second}, 'imap', ${"other" + at + "fixture.invalid"}) returning id`;
  await db`with imported as (
    insert into messages (account_id, mailbox_id, body_hash, dedup_key, from_address, unread)
    select ${second}, ${other!.id}, 'second', dedup_key, from_address, false from messages
      where account_id = ${account} and dedup_key like 'edge:%:0' returning id
    ) insert into folder_state (account_id, message_id, desired_folder, observed_folder, last_set_by, reconcile_status)
    select ${second}, id, 'INBOX', 'INBOX', 'external', 'settled' from imported`;
  await db.unsafe("analyze messages; analyze message_instances; analyze message_bodies; analyze folder_state; analyze routing_decisions");
}

interface Node {
  "Index Name"?: string;
  "Relation Name"?: string;
  "Actual Loops": number;
  "Actual Rows": number;
  "Rows Removed by Filter"?: number;
  Plans?: Node[];
}

function nodes(plan: Node): Node[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

describe.skipIf(!available)("Screener history under the API's row policies", () => {
  let ground: LockedQueryGround;
  let owner: postgres.Sql;
  let api: postgres.Sql;
  let ctx: ServiceContext;
  const service = new ScreenerReadService({});
  const opts = { live: true, limit: 200 };

  beforeAll(async () => {
    ground = await startLockedQueryGround(import.meta.url, "screener_history", "ohmail_api");
    owner = postgres(ground.ownerUrl, { max: 1, onnotice: () => {} });
    api = postgres(ground.runtimeUrl, { max: 1, onnotice: () => {} });
    // Replay the already encoded parameters with the same serializers as the service.
    brandDialect(drizzle(api), "pg");
    const [policy] = await api`select row_security_active('public.messages') as active`;
    expect(policy?.active).toBe(true);
    await seed(owner);
    ctx = { db: dbFor(makePooledDb(ground.runtimeUrl), account), accountId: account, userId: null,
      now: () => now, requestId: "fixture" };
  }, 180_000);

  afterAll(async () => {
    await closePooledDbs();
    await api?.end();
    await owner?.end();
    await ground?.close();
  });

  it("matches every field of the indexed reference page and its evidence under row security", async () => {
    // The unbound reference login uses the original indexed probes without row policies.
    const reference = makePooledDb(ground.ownerUrl) as unknown as ServiceContext["db"];
    const baseline = await service.list({ ...ctx, db: reference }, opts);
    const page = await service.list(ctx, opts);
    expect(page).toStrictEqual(baseline);
    const ids = page.items.map(row => row.messageId);
    expect(ids.length).toEqual(200);
    for (const includeWriting of [false, true]) {
      const old = await readScreeningEvidence(bridgeTx(reference), account, ids, { includeWriting });
      const current = await readScreeningEvidence(bridgeTx(ctx.db), account, ids, { includeWriting });
      expect(old.size).toBe(ids.length);
      expect(current).toStrictEqual(old);
    }
  }, 60_000);

  it("counts other letters across the exact history limits and excludes the judged copy", async () => {
    const cases = await owner`select id, split_part(dedup_key, ':', 2) as label from messages
      where account_id = ${account} and dedup_key like 'edge:%:0'`;
    const ids = new Map(cases.map(row => [String(row.label), String(row.id)]));
    expect(ids.size).toBe(17);
    const reference = makePooledDb(ground.ownerUrl) as unknown as ServiceContext["db"];
    for (const includeWriting of [false, true]) {
      const selected = [...ids.values()];
      const old = await readScreeningEvidence(bridgeTx(reference), account, selected, { includeWriting });
      const current = await readScreeningEvidence(bridgeTx(ctx.db), account, selected, { includeWriting });
      expect(current.size).toBe(ids.size);
      expect(current).toStrictEqual(old);
      const facts = (label: string) => current.get(ids.get(label)!)!;
      expect(facts("sender-limit").senderHistory).toBe(false);
      expect(facts("sender-over").senderHistory).toBe(false);
      expect(facts("domain-limit").domainInOhbox).toBe(false);
      expect(facts("domain-over").domainInOhbox).toBe(false);
      for (const label of ["deleted", "missing", "trash", "alone", "empty", "malformed"]) {
        expect(facts(label), label).toMatchObject({
          senderHistory: false, domainInOhbox: false, previouslyRead: false, readFromDomain: false,
        });
      }
      expect(facts("public").domainInOhbox).toBe(false);
      expect(facts("pair")).toMatchObject({ previouslyRead: true, senderHistory: true, domainInOhbox: true });
      expect(facts("neighbor").readFromDomain).toBe(true);
      // Mail ohmail sorted into News by itself says nothing yet; a bill in Receipts does.
      expect(facts("news-sorted").senderHistory).toBe(false);
      for (const label of ["news-opened", "news-placed", "receipts"]) expect(facts(label).senderHistory, label).toBe(true);
    }
  }, 60_000);

  it("uses the account view for domain and Sent history without changing the page", async () => {
    // The isolated role has the policies and account reader but no views.
    if (!ground.docker) {
      const [role] = await api`select current_user as name`;
      await owner`create view ohmail.messages as select * from public.messages
        where account_id = ohmail.current_account()`;
      await owner`grant select on ohmail.messages to ${owner(role!.name)}`;
    }
    const statements: { query: string; params: unknown[] }[] = [];
    const db = statementSeam(ctx.db, (query, params) => {
      if (/page_history|screening_recipient|co_to/.test(query)) statements.push({ query, params });
      return null;
    });
    const indexed = new ScreenerReadService({ accountRelations: async () => ACCOUNT_VIEW_RELATIONS });
    const page = await indexed.list({ ...ctx, db }, opts);
    expect(page).toStrictEqual(await service.list(ctx, opts));
    expect(page.items.filter(row => row.aiSuggestion)).toHaveLength(200);
    expect(page.items.find(row => row.sender.address.startsWith("Sender308" + at))?.aiSuggestion)
      .toMatchObject({ reasonCode: "correspondent" });
    expect(statements).toHaveLength(3);
    for (const { query, params } of statements) {
      const scans = await api.begin("read only", async tx => {
        await tx`select set_config('ohmail.account', ${account}, true)`;
        await tx`set local jit = off`;
        const [row] = await tx.unsafe("explain (analyze, buffers, format json) " + query, params as never[]);
        return nodes(row!["QUERY PLAN"][0].Plan);
      });
      const index = query.includes("page_history") ? "messages_account_from_domain_idx" : "messages_recipient_keys_column_idx";
      expect(scans.map(n => n["Index Name"])).toContain(index);
    }
  }, 60_000);

  it("avoids scanning the account history for each advised letter", async () => {
    const statements: { query: string; params: unknown[] }[] = [];
    const db = statementSeam(ctx.db, (query, params) => {
      if (/^\s*(select|with)/i.test(query)) statements.push({ query, params });
      return null;
    });
    const page = await service.list({ ...ctx, db }, opts);
    expect(page.items).toHaveLength(200);
    expect(page.items.filter(r => r.aiSuggestion)).toHaveLength(200);
    expect(page.total).toEqual(2500);
    expect(statements.filter(s => s.query.includes("row_security_active"))).toHaveLength(1);
    expect(statements.some(s => s.query.includes("page_history"))).toBe(true);
    expect(statements.some(s => s.query.includes("unnest(recipient_keys)"))).toBe(true);
    const history: Node[] = [];
    for (const { query, params } of statements) {
      const plan = await api.begin("read only", async tx => {
        await tx`select set_config('ohmail.account', ${account}, true)`;
        await tx`set local jit = off`;
        await tx`set local work_mem = '5MB'`;
        const [row] = await tx.unsafe("explain (analyze, buffers, format json) " + query, params as never[]);
        return row!["QUERY PLAN"][0] as { Plan: Node; "Execution Time": number };
      });
      if (/screening_delivered|campaign_history|screening_recipient|recent_sent/.test(query)) {
        history.push(...nodes(plan.Plan));
      }
    }
    // Even at a domain with forty thousand letters, two qualifying copies
    // establish a read for every sender. Do not visit every copy's folder.
    const folders = history.filter(n => n["Relation Name"] === "folder_state");
    expect(folders.length).toBeGreaterThan(0);
    for (const scan of folders) {
      const rows = scan["Actual Rows"] + (scan["Rows Removed by Filter"] ?? 0);
      expect(rows * scan["Actual Loops"]).toBeLessThan(10_000);
    }
    const scans = history.filter(n => n["Relation Name"] === "messages");
    expect(scans.length).toBeGreaterThan(0);
    // One parallel scan can have several loops. A per-letter scan visited millions
    // of rows even on a warm cache. Include misses discarded by the filter.
    for (const scan of scans) {
      const rows = scan["Actual Rows"] + (scan["Rows Removed by Filter"] ?? 0);
      expect(rows * scan["Actual Loops"]).toBeLessThan(200_000);
    }
  }, 90_000);
});
