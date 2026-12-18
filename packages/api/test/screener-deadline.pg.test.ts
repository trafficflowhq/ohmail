import { afterAll, describe, expect, it } from "vitest";
import { createLogger } from "@trafficflow/core";
import { sql } from "drizzle-orm";
import { apiRoutes, createApp } from "@trafficflow/api";
import { ScreenerService, type ServiceContext } from "@trafficflow/services";
import { closePooledDbs, makePooledDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { FIXED_NOW, makeDeps, req, seedScreenerHeld, seedSession } from "./helpers.js";

describe.skipIf(!(await realPgAvailable()))("a slow Screener page on a one-connection pool", () => {
  afterAll(() => closePooledDbs());
  it("cancels a read after picking the page, refuses the whole reply and lets a waiting query through", async () => {
    await runMigrations(PG_TEST_URL);
    const pool = makePooledDb(PG_TEST_URL, { max: 1 });
    const { db, deps } = await makeDeps(FIXED_NOW, {}, { db: pool });
    const session = await seedSession(db, { now: FIXED_NOW });
    await seedScreenerHeld(db, { accountId: session.accountId });
    const app = createApp(apiRoutes);
    const open = () => req("GET", "/screener?live=1", { bearer: session.token });
    // Warm up the route so the short test deadline expires inside the delayed read.
    expect((await app.handle(open(), { ...deps })).status).toBe(200);
    let waiting: Promise<unknown> | undefined;
    class SlowAdvice extends ScreenerService {
      protected override async senderSuggestions(ctx: ServiceContext) {
        const delay = ctx.db.execute(sql`select pg_sleep(5)`);
        waiting = Promise.resolve(pool.execute(sql`select 7 as recovered`));
        await delay;
        return new Map();
      }
    }
    const screener = new SlowAdvice({ readBudgetMs: 650 });
    const lines: string[] = [];
    const faults: string[] = [];
    const start = performance.now();
    const response = await app.handle(open(), {
      ...deps, services: { ...deps.services!, screener },
      logger: createLogger({ service: "api", sink: line => lines.push(line) }),
      faultLog: { record: async row => { faults.push(row.errorClass); } },
    });
    expect(response.status).toBe(503);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    const body = await response.json();
    expect(body.error).toMatchObject({ code: "db_busy", retryable: true });
    expect(body.items).toBeUndefined();
    expect(await waiting).toMatchObject([{ recovered: 7 }]);
    expect(performance.now() - start).toBeLessThan(3500);
    const failure = lines.map(line => JSON.parse(line)).find(line => line.event === "request_failed");
    expect(failure?.errorClass).toBe("ScreenerPageDeadlineError");
    expect(failure?.causeClass).toBe("ReadDeadlineError");
    expect(faults).toEqual(["ScreenerPageDeadlineError"]);
  }, 20_000);
});
