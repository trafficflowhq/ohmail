import { eq, sql } from "drizzle-orm";
import { mailboxes, recordChanges } from "@trafficflow/db";
import { apiRoutes, createApp } from "@trafficflow/api";
import { expect, it } from "vitest";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { checkEvents, checkProjection } from "./display-cases.js";
import { seedMailbox, seedSession, req, makeDeps, FIXED_NOW } from "./helpers.js";

it.skipIf(!(await realPgAvailable()))(
  "commits the calendar projection and settings events on Postgres",
  async () => {
    await runMigrations(PG_TEST_URL);
    const pool = makeOwnedDb(PG_TEST_URL);
    try {
      for (const verify of [checkProjection, checkEvents])
        await verify(await makeDeps(FIXED_NOW, {}, { db: pool.db }));
    } finally {
      await pool.close();
    }
  },
  90000,
);

for (const [method, path, body] of [
  ["PATCH", "/account/screening", { ohboxBar: "People I know" }],
  ["PUT", "/away-responder", { enabled: true, body: "Back Monday." }],
] as const)
  it.skipIf(!(await realPgAvailable()))(
    "saves " + path + " during a sync of a mailbox organized elsewhere",
    async () => {
      await runMigrations(PG_TEST_URL);
      const pool = makeOwnedDb(PG_TEST_URL);
      try {
        const { db, deps } = await makeDeps(FIXED_NOW, {}, { db: pool.db });
        const { accountId, token } = await seedSession(db, { now: FIXED_NOW });
        const here = await seedMailbox(db, { accountId });
        const away = await seedMailbox(db, { accountId });
        await db.update(mailboxes).set({ organizerRole: "organizer" }).where(eq(mailboxes.id, here));
        await db
          .update(mailboxes)
          .set({
            organizerRole: "reader",
            organizerState: "held",
            organizedByCapabilities: "requests,profile",
            organizedByKind: "local",
            organizedByName: "laptop",
          })
          .where(eq(mailboxes.id, away));
        let release!: () => void;
        const locked = new Promise<void>((resolve) => {
          release = resolve;
        });
        const sync = pool.db.transaction(async (tx) => {
          await tx.execute(sql`select id from mailboxes where id=${away} for update`);
          const [connection] = await tx.execute(sql`select pg_backend_pid() as pid`);
          release();
          await expect
            .poll(
              async () =>
                (
                  await pool.db.execute(
                    sql`select 1 from pg_stat_activity where datname=current_database() and ${Number(connection!.pid)} = any(pg_blocking_pids(pid))`,
                  )
                ).length,
              { timeout: 4000 },
            )
            .toBeGreaterThan(0);
          await recordChanges(tx, [{ accountId, entityType: "settings", entityId: accountId, op: "update" }]);
        });
        const press = locked.then(() =>
          createApp(apiRoutes).handle(req(method, path, { bearer: token, body: JSON.stringify(body) }), {
            ...deps,
            session: null,
          }),
        );
        const [worker, result] = await Promise.allSettled([sync, press]);
        if (worker.status === "rejected") throw worker.reason;
        if (result.status === "rejected") throw result.reason;
        expect(result.value.status).toBe(200);
      } finally {
        await pool.close();
      }
    },
    90000,
  );
