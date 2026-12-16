import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { brandDialect } from "@trafficflow/db/dialect";
import { drizzle } from "drizzle-orm/postgres-js";
import { readMigrationFiles, type MigrationMeta, type MigrationConfig } from "drizzle-orm/migrator";
import { it, expect, describe } from "vitest";
import { accountSettings, accounts, bindDb, type Tx } from "@trafficflow/db";
import { readJournalOf, ensureSearchExtensions, JOURNALS, MAIL_JOURNAL } from "@trafficflow/db/admin";
import { API_ROLE, WORKER_ROLE, makeOwnedDb } from "@trafficflow/db/cloud";
import { MIGRATOR_ROLE, startLockGround, ownServersAvailable } from "@trafficflow/db/testing";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { req } from "./helpers.js";

describe.skipIf(!ownServersAvailable("preferences-upgrade.pg.test.ts"))("preference readiness", () => {
  it.each(["fresh", "upgrade"])(
    "allows both runtime roles after a %s migration",
    async (from) => {
      const ground = await startLockGround(16, "preferences", "mail");
      try {
        const accountId = randomUUID();
        const health = async (role?: string) => {
          const handle = makeOwnedDb(ground.urlAs("mail", role), role ? { role: "api" } : {});
          try {
            return (
              await createApp(apiRoutes).handle(req("GET", "/health"), {
                db: bindDb(handle.db, { account: null }),
                session: null,
                requestId: randomUUID(),
                now: () => new Date(),
                health: { version: "test" },
              } as ApiDeps)
            ).status;
          } finally {
            await handle.close();
          }
        };
        if (from === "upgrade") {
          const client = ground.connectAs("mail");
          try {
            const db = brandDialect(drizzle(client), "pg");
            const runner = db as unknown as {
              dialect: {
                migrate(entries: MigrationMeta[], session: unknown, config: MigrationConfig): Promise<void>;
              };
              session: unknown;
            };
            for (const spec of JOURNALS) {
              const config = { migrationsFolder: spec.dir, migrationsSchema: spec.migrationsSchema };
              const entries = readMigrationFiles(config);
              if (spec === MAIL_JOURNAL) {
                const index = readJournalOf(spec).findIndex((e) => e.tag === "0253_account_preferences");
                expect(index).toBeGreaterThan(0);
                entries.splice(index);
              }
              await runner.dialect.migrate(entries, runner.session, config);
            }
            await ensureSearchExtensions(db);
            await db.insert(accounts).values({ id: accountId, name: "Upgrade" });
            await client`insert into account_settings(account_id,dormancy_days) values (${accountId},90)`;
            expect(await health()).toBe(503);
          } finally {
            await client.end();
          }
        } else await ground.setup("mail");
        await ground.makeRoles("mail");
        await ground.setup("mail", MIGRATOR_ROLE, { lock: "apply" });
        await ground.runRolesScript("mail");
        expect(await health(API_ROLE)).toBe(200);
        const admin = makeOwnedDb(ground.urlAs("mail", MIGRATOR_ROLE));
        const api = makeOwnedDb(ground.urlAs("mail", API_ROLE), { role: "api" });
        const worker = makeOwnedDb(ground.urlAs("mail", WORKER_ROLE), { role: "worker" });
        try {
          if (from === "fresh") {
            await admin.db.insert(accounts).values({ id: accountId, name: "Fresh" });
            await admin.db.insert(accountSettings).values({ accountId, dormancyDays: 90 });
          }
          const writer = bindDb(api.db, { account: accountId }) as unknown as Tx;
          const reader = bindDb(worker.db, { account: accountId }) as unknown as Tx;
          const where = eq(accountSettings.accountId, accountId);
          expect((await reader.select().from(accountSettings).where(where))[0]).toMatchObject({
            dormancyDays: 90,
            uiPreferences: null,
          });
          const document = { version: 1, entries: { tagsEnabled: { stamp: 1, value: false } } };
          await writer.update(accountSettings).set({ uiPreferences: document }).where(where);
          expect((await reader.select().from(accountSettings).where(where))[0]?.uiPreferences).toEqual(
            document,
          );
        } finally {
          await Promise.all([api.close(), worker.close(), admin.close()]);
        }
      } finally {
        ground.stop();
      }
    },
    120000,
  );
});
