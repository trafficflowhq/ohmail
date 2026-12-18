import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { bindDb, type Tx } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { MIGRATOR_ROLE, ownServersAvailable, startLockGround } from "@trafficflow/db/testing";
import { repairThreadAnchors } from "@trafficflow/core/adapters/drizzle-repo";

const available = ownServersAvailable("apps/worker/test/thread-anchor-pages.pg.test.ts");

it.skipIf(!available)(
  "resumes a sparse anchor walk in bounded worker transactions and joins the last reply",
  async () => {
    const ground = await startLockGround(17, "anchor_pages", "mail");
    const seed = ground.connectAs("mail");
    try {
      await ground.setup("mail");
      await ground.makeRoles("mail");
      const setup = await ground.setup("mail", MIGRATOR_ROLE, { lock: "apply" });
      const placements = "folder_state_account_admission_thread_idx";
      expect(setup.hotPathIndexes).toEqual(expect.arrayContaining([placements, "drafts_account_thread_idx"]));
      const [index] = await seed`select pg_get_expr(indpred, indrelid) as predicate from pg_index
        where indexrelid = ${placements}::regclass and indisvalid`;
      expect(index?.predicate).toBe("(admission_thread_id IS NOT NULL)");
      const account = randomUUID();
      const box = randomUUID();
      const target = randomUUID();
      const source = randomUUID();
      await seed`insert into accounts (id,name) values (${account},'History')`;
      await seed`insert into mailboxes (id,account_id,address,provider,organizer_role,status)
      values (${box},${account},${randomUUID()},'imap','organizer','connected')`;
      await seed`insert into threads (account_id,root_message_id_header)
      select ${account}, 'delivery-' || n from generate_series(1,49998) n`;
      await seed`insert into threads (account_id,id,root_message_id_header)
      values (${account},${target},'opening'),(${account},${source},'z-parent')`;
      await seed`insert into messages(account_id,mailbox_id,thread_id,message_id_header,from_address,body_hash,dedup_key,date)
      select account_id,${box},id,case id when ${target} then 'z-parent' when ${source} then 'reply'
        else root_message_id_header end, 'sender-' || (row_number() over () % 3000), id::text,id::text,now()
      from threads where account_id=${account}`;
      await seed`insert into message_bodies(account_id,message_id,headers)
      select account_id,id,case when thread_id=${source} then jsonb_build_object('references',jsonb_build_array('<z-parent>'))
        when message_id_header like '%00' then jsonb_build_object('references',
          (select jsonb_agg('<earlier-' || id || '-' || n || '>') from generate_series(1,80) n))
        else '{}'::jsonb end from messages where account_id=${account}`;
      await seed`analyze threads`;
      await seed`analyze messages`;
      await seed`analyze message_bodies`;
      // Resume a worker that still used thread id order.
      await seed`insert into pass_progress(account_id,subject_id,job,cursor)
      values (${account},${account},'thread_anchors',${JSON.stringify({ after: "00000000-0000-0000-0000-000000000000" })})`;
      const worker = makeOwnedDb(ground.urlAs("mail", "ohmail_worker"), { role: "worker" });
      try {
        const db = bindDb(worker.db, { account }) as unknown as Tx;
        await db.transaction(async (tx) => {
          // This fixture has no placements. Check the paths available under the worker policy.
          await tx.execute(sql`set local enable_seqscan = off`);
          const tenant = sql`(select ${account}::uuid)`;
          const batch = sql`account_id = ${tenant} and admission_thread_id in (${source}, ${target})`;
          for (const query of [
            sql`select exists (select 1 from folder_state where ${batch})`,
            sql`update folder_state set admission_thread_id = ${target} where ${batch}`,
            sql`delete from threads where account_id = ${tenant} and id = ${source} and not exists
              (select 1 from folder_state where account_id = ${tenant} and admission_thread_id = ${source})`,
          ]) {
            const plan = await tx.execute(sql`explain (costs off, format json) ${query}`);
            expect(JSON.stringify(plan)).toContain(placements);
          }
        });
        const elapsed: number[] = [];
        const passes: number[] = [];
        let turns = 0;
        let more;
        do {
          const start = performance.now();
          more = await repairThreadAnchors(
            db,
            account,
            async (tx) => {
              const [row] = await tx.execute(
                sql`select current_setting('statement_timeout')::interval = interval '2 seconds' as limited`,
              );
              expect(row!.limited).toBe(true);
              return true;
            },
            (counts) => {
              expect(Object.keys(counts).sort()).toEqual(["changed", "examined", "scanned"]);
              passes.push(counts.scanned);
            },
          );
          elapsed.push(performance.now() - start);
          turns++;
          if (turns === 1) {
            const [progress] = await seed`select done_at is null and cursor is not null as advancing
            from pass_progress where account_id=${account} and job='thread_anchors'`;
            expect(progress!.advancing).toBe(true);
          }
        } while (more && turns < 800);
        console.info("Anchor walk", { turns, max: Math.max(...elapsed) });
        expect(more).toBe(false);
        expect(passes).toHaveLength(turns);
        expect(Math.max(...passes)).toBeLessThanOrEqual(256);
        expect(passes.reduce((sum, n) => sum + n, 0)).toBe(50000);
        expect(Math.max(...elapsed)).toBeLessThan(500);
        const [result] =
          await seed`select count(*) as joined from messages where account_id=${account} and thread_id=${target}`;
        expect(Number(result!.joined)).toBe(2);
        const [done] = await seed`select count(*) as finished from pass_progress
        where account_id=${account} and job in ('thread_anchors','thread_citations') and done_at is not null`;
        expect(Number(done!.finished)).toBe(2);
      } finally {
        await worker.close();
      }
    } finally {
      await seed.end();
      ground.stop();
    }
  },
  180000,
);
