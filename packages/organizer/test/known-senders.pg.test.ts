import { afterAll, describe } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { brandDialect } from "@trafficflow/db/dialect";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { schema } from "@trafficflow/db/cloud";
import type { Tx } from "@trafficflow/db";
import { defineKnownSenderSuite } from "./_known-sender-suite.js";
import { defineKnownSenderWalkSuite } from "./_known-sender-walk-suite.js";

/**
 * The same suite on REAL Postgres: the gate's commit, the retro's per-sender transaction and the walk's
 * fenced writes, on the store the Cloud and a server run. Every read is scoped to the suite's own random
 * accounts, so it is a safe co-tenant.
 */
const AVAILABLE = await realPgAvailable();
let sql: ReturnType<typeof postgres> | undefined;
afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

if (AVAILABLE) {
  let opened: Tx | undefined;
  const open = async (): Promise<Tx> => {
    if (opened) return opened;
    await runMigrations(PG_TEST_URL);
    sql = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
    opened = brandDialect(drizzle(sql, { schema }), "pg") as unknown as Tx;
    return opened;
  };
  defineKnownSenderSuite("real Postgres", open);
  defineKnownSenderWalkSuite("real Postgres", open);
} else {
  describe.skip("real Postgres — a conversation the person took part in (no lane database)", () => {});
}
