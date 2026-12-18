/**
 * WHAT AN ASKING FEED PAGE COSTS ON A BUSY ACCOUNT, under the API's own login with forced row security.
 * One account holds 30,000 writes over 3,000 events (a week of settled changes is kept); a page of 50
 * events is built as the feed builds it, with and without the ask, and every statement that reads
 * `cal_writes` is explained as that login sent it, bound to the account as a request binds it.
 *
 * What is held here: the answer is right under the lock (the settlement of the very copy, nothing of
 * another account); a page reads `cal_writes` in one statement whether it asks or not; and asking costs
 * no more than a tenth over the read every page already pays, because the facts ride that read and the
 * two checks of a settlement are keyed probes of a few rows. That read itself grows with the account's
 * writes, today as before: no index of the table leads with the event. `TF_CAL_FACTS_PLANS=<dir>` writes
 * the plans as text.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { closePooledDbs, makePooledDb } from "@trafficflow/db/cloud";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarFeed } from "@trafficflow/services/calendar";
import {
  lockedQueryGroundAvailable, startLockedQueryGround, type LockedQueryGround,
} from "../../db/test/_locked-query-ground.js";
import { dbFor } from "../src/context.js";
import { statementSeam } from "./helpers/statement-seam.js";

const available = lockedQueryGroundAvailable("calendar-facts-locked.pg.test.ts");
const account = randomUUID();
const other = randomUUID();
/** This run's own name for its accounts: a ground that outlives the run keeps earlier runs' rows, which are only more of other accounts' writes. */
const run = `cf-${account.slice(0, 8)}`;
const EVENTS = 3_000;
const WRITES_PER_EVENT = 10;
const PAGE = 50;
/** The rest of the table: other accounts' writes, so this account's rows are found as they are in a shared table. */
const OTHERS = 300;
const OTHER_WRITES = 400;

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: PlanNode[];
}
interface Explained {
  readonly text: string;
  readonly ms: number;
  readonly buffers: number;
  readonly nodes: PlanNode[];
}

describe.skipIf(!available)("an asking calendar feed page on an account with 30,000 writes, under the row lock", () => {
  let ground: LockedQueryGround;
  let owner: postgres.Sql;
  let api: postgres.Sql;
  let db: ReturnType<typeof makePooledDb>;
  let page: string[];

  beforeAll(async () => {
    ground = await startLockedQueryGround(import.meta.url, "locked_calendar_facts", "ohmail_api");
    owner = postgres(ground.ownerUrl, { max: 1, connect_timeout: 2, onnotice: () => {} });
    api = postgres(ground.runtimeUrl, { max: 1, connect_timeout: 2, onnotice: () => {} });
    db = makePooledDb(ground.runtimeUrl);
    const [lock] = await api<{ writes: boolean; events: boolean }[]>`
      select pg_catalog.row_security_active('public.cal_writes') as writes,
        pg_catalog.row_security_active('public.cal_events') as events`;
    expect(lock).toEqual({ writes: true, events: true });

    for (const [id, events] of [[account, EVENTS], [other, 300]] as const) {
      await owner`insert into accounts (id, name) values (${id}, ${run + "-own-" + id.slice(0, 8)})`;
      await owner`insert into cal_settings (account_id, enabled_at) values (${id}, now())`;
      const [conn] = await owner<{ id: string }[]>`insert into cal_connections (account_id, provider, label, status)
        values (${id}, 'google', '', 'active') returning id`;
      const [cal] = await owner<{ id: string }[]>`insert into cal_calendars (account_id, connection_id, provider_id, name, access)
        values (${id}, ${conn!.id}, 'cal-1', 'Studio', 'owner') returning id`;
      // Every event was stamped inside the last day, the worst case for the settlement's read: none is left out of it.
      await owner`insert into cal_events
          (account_id, calendar_id, provider_id, version_tag, uid, title, start_kind, start_local, end_kind, end_local,
           starts_at, ends_at, updated_at)
        select ${id}, ${cal!.id}, 'evt-' || n, '"v1"', 'uid-' || n, 'Kiln check ' || n, 'date', '20261118', 'date', '20261119',
          '2026-11-18'::timestamptz, '2026-11-19'::timestamptz, now() - n * interval '1 second'
        from generate_series(1, ${events}) n`;
      // Ten writes an event: eight the provider took earlier in the week, one it took last (its settlement stamped
      // the event), and one still owed after two tries.
      await owner`insert into cal_writes
          (account_id, calendar_id, event_id, op, payload, idempotency_key, state, attempts, next_attempt_at, created_at, updated_at)
        select e.account_id, e.calendar_id, e.id, 'update',
          case when k = ${WRITES_PER_EVENT} then '{"v":1,"act":{"kind":"calendar_event_update"}}'::jsonb
            else jsonb_build_object('fingerprint', md5(e.id::text || k)) end,
          'k-' || e.provider_id || '-' || k,
          case when k = ${WRITES_PER_EVENT} then 'pending' else 'applied' end,
          case when k = ${WRITES_PER_EVENT} then 2 else 1 end,
          case when k = ${WRITES_PER_EVENT} then now() + interval '5 minutes' end,
          e.updated_at - (${WRITES_PER_EVENT} - k) * interval '11 hours',
          case when k = ${WRITES_PER_EVENT - 1} then e.updated_at
            else e.updated_at - (${WRITES_PER_EVENT} - k) * interval '11 hours' end
        from cal_events e cross join generate_series(1, ${WRITES_PER_EVENT}) k
        where e.account_id = ${id}`;
    }
    // The other accounts: each one calendar and its writes, no event of theirs is ever on this page.
    const others = run + "-other-";
    await owner`insert into accounts (id, name) select gen_random_uuid(), ${others} || n from generate_series(1, ${OTHERS}) n`;
    await owner`insert into cal_connections (account_id, provider, label, status)
      select id, 'google', '', 'active' from accounts where starts_with(name, ${others})`;
    await owner`insert into cal_calendars (account_id, connection_id, provider_id, name, access)
      select account_id, id, 'cal-1', 'Studio', 'owner' from cal_connections
      where account_id in (select id from accounts where starts_with(name, ${others}))`;
    await owner`insert into cal_writes (account_id, calendar_id, event_id, op, payload, idempotency_key, state, attempts)
      select c.account_id, c.id, gen_random_uuid(), 'update', '{"fingerprint":"x"}'::jsonb, 'k-' || k,
        case when k % 50 = 0 then 'pending' else 'applied' end, 1
      from cal_calendars c cross join generate_series(1, ${OTHER_WRITES}) k
      where c.account_id in (select id from accounts where starts_with(name, ${others}))`;
    await owner`analyze cal_events`;
    await owner`analyze cal_writes`;
    const [count] = await owner<{ n: number }[]>`select count(*)::int as n from cal_writes where account_id = ${account}`;
    expect(count!.n).toBe(EVENTS * WRITES_PER_EVENT);
    page = (await owner<{ id: string }[]>`select id from cal_events where account_id = ${account}
      order by starts_at, id limit ${PAGE}`).map((r) => r.id);
  }, 240_000);

  afterAll(async () => {
    await closePooledDbs();
    await api?.end({ timeout: 2 });
    await owner?.end({ timeout: 2 });
    await ground?.close();
  });

  /** One page built as the feed builds it, and every statement it sent that reads the writes. */
  async function built(facts: boolean) {
    const sent: { text: string; params: unknown[] }[] = [];
    const handle = statementSeam(dbFor(db, account), (text, params) => {
      sent.push({ text, params });
      return null;
    });
    const records = await calendarFeed.build(handle, account, "calendar_event", page, facts ? { facts } : undefined);
    return { records: page.map((id) => records.get(id) as CalendarEventRecord), writes: sent.filter(({ text }) => text.includes('"cal_writes"')) };
  }

  /** The statement as the API's login runs it for this account: its plan, its time and the pages it touched. */
  async function explained(statement: { text: string; params: unknown[] }): Promise<Explained> {
    return api.begin("read only", async (tx) => {
      await tx`select set_config('ohmail.account', ${account}, true)`;
      const [role] = await tx<{ role: string; bypass: boolean }[]>`
        select current_user as role, (select rolbypassrls or rolsuper from pg_roles where rolname = current_user) as bypass`;
      expect(role!.bypass).toBe(false);
      const json = await tx.unsafe<{ "QUERY PLAN": [{ Plan: PlanNode; "Execution Time": number }] }[]>(
        "explain (analyze, buffers, format json) " + statement.text, statement.params as never[],
      );
      const lines = await tx.unsafe<{ "QUERY PLAN": string }[]>(
        "explain (analyze, buffers) " + statement.text, statement.params as never[],
      );
      const top = json[0]!["QUERY PLAN"][0];
      const nodes: PlanNode[] = [];
      const walk = (n: PlanNode): void => {
        nodes.push(n);
        for (const child of n.Plans ?? []) walk(child);
      };
      walk(top.Plan);
      return {
        text: lines.map((l) => l["QUERY PLAN"]).join("\n"),
        ms: top["Execution Time"],
        buffers: (top.Plan["Shared Hit Blocks"] ?? 0) + (top.Plan["Shared Read Blocks"] ?? 0),
        nodes,
      };
    }) as Promise<Explained>;
  }

  it("answers rightly under the lock, and asking is the read every page already pays plus keyed probes", async () => {
    const plain = await built(false);
    const asked = await built(true);
    // Right under the lock: each event's last settled change is the one whose settlement stamped it, and the owed one carries its clock.
    for (const record of asked.records) {
      expect(record.lastApplied).toEqual({ key: expect.stringMatching(/^k-evt-\d+-9$/), at: record.updatedAt });
      expect(record.writes).toHaveLength(1);
      expect(record.writes[0]).toMatchObject({ state: "pending", attempts: 2, nextAttemptAt: expect.any(String) });
    }
    for (const record of plain.records) {
      expect(record).not.toHaveProperty("lastApplied");
      expect(record.writes[0]).not.toHaveProperty("attempts");
    }
    // Another account's handle is told nothing of these events, asked or not.
    const stranger = await calendarFeed.build(dbFor(db, other), other, "calendar_event", page, { facts: true });
    expect(stranger.size).toBe(0);

    expect(plain.writes).toHaveLength(1);
    expect(asked.writes).toHaveLength(1);
    const today = await explained(plain.writes[0]!);
    const asking = await explained(asked.writes[0]!);
    const report = [
      `one account, ${EVENTS * WRITES_PER_EVENT} writes over ${EVENTS} events, among ${OTHERS * OTHER_WRITES} writes of ${OTHERS} other accounts; a page of ${PAGE} events; role ohmail_api, row security forced`,
      "", `## the marks' read of today (every page, asked or not): ${today.ms.toFixed(2)} ms, ${today.buffers} shared buffers`, today.text,
      "", `## the same read of an asking page (the marks with their clocks, and the settlements): ${asking.ms.toFixed(2)} ms, ${asking.buffers} shared buffers`, asking.text,
    ].join("\n");
    const dir = process.env.TF_CAL_FACTS_PLANS;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, "calendar-facts-plans.txt"), report + "\n");
    }
    // Asking is the same pass over the writes plus keyed probes for the candidate settlements (two writes an event
    // here were settled inside the window): never a second pass. Counted in rows of `cal_writes` the plan visited.
    const visited = (plan: Explained): number => plan.nodes
      .filter((n) => n["Relation Name"] === "cal_writes")
      .reduce((sum, n) => sum + ((n["Actual Rows"] ?? 0) + (n["Rows Removed by Filter"] ?? 0)) * (n["Actual Loops"] ?? 1), 0);
    expect(visited(today)).toBeGreaterThanOrEqual(PAGE * WRITES_PER_EVENT);
    expect(visited(asking)).toBeLessThanOrEqual(visited(today) + PAGE * 2);
    // Each probe is a few pages of an index and its row, already in memory beside the pass.
    expect(asking.buffers).toBeLessThanOrEqual(today.buffers + PAGE * 2 * 12);
  }, 120_000);
});
