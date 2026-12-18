import { beforeAll, afterAll, describe } from "vitest";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import type { Db } from "./_screener-same-answer.js";
import { decisionTable } from "../../../test/support/screener-table.js";

// Use the registered pool so the materialized queue runs inside its read-only transaction.
describe.skipIf(!(await realPgAvailable()))("Screener decisions on the server pool", () => {
  let pool: ReturnType<typeof makeOwnedDb>;
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    pool = makeOwnedDb(PG_TEST_URL);
  });
  afterAll(async () => { await pool?.close(); });
  decisionTable(() => pool.db as unknown as Db);
});
