import { afterAll, describe } from "vitest";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { sendRecovery } from "./send-recovery.js";

describe.runIf(await realPgAvailable())("real Postgres", () => {
  const pool = makeOwnedDb(PG_TEST_URL);
  afterAll(() => pool.close());
  sendRecovery(async () => {
    await runMigrations(PG_TEST_URL);
    return pool.db;
  });
});
