import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { createPolicyStatement } from "@trafficflow/db/admin";
import {
  API_ROLE, LOCK_READERS, READER_SCHEMA, WORKER_ROLE, lockedTables, makeOwnedDb,
  policiesFor, policyList, readerStatement, type OwnedDb,
} from "@trafficflow/db/cloud";

/** Install the managed policies on a throwaway database and run requests as the restricted API role. */
export async function authRuntime(owner: OwnedDb, database: string): Promise<OwnedDb> {
  const ddl = (statement: string) => owner.db.execute(sql.raw(statement));
  // PostgreSQL roles are cluster-wide. Keep their credentials and attributes untouched.
  for (const role of [API_ROLE, WORKER_ROLE]) {
    await ddl(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
  }
  await ddl(`grant select, insert, update, delete on all tables in schema public to ${API_ROLE}`);
  await ddl(`create schema ${READER_SCHEMA}`);
  for (const reader of LOCK_READERS) await ddl(readerStatement(reader));
  for (const policy of policiesFor(policyList(), new Set([API_ROLE, WORKER_ROLE]))) {
    await ddl(createPolicyStatement(policy));
  }
  for (const table of lockedTables()) {
    await ddl(`alter table public."${table}" enable row level security`);
    await ddl(`alter table public."${table}" force row level security`);
  }
  const url = new URL(database);
  url.searchParams.set("options", `-c role=${API_ROLE}`);
  const runtime = makeOwnedDb(url.toString(), { role: "api" });
  const [role] = await runtime.db.execute(sql`
    select current_user = ${API_ROLE} and not rolsuper and not rolbypassrls as restricted
    from pg_roles where rolname = current_user
  `);
  expect(role?.restricted).toBe(true);
  return runtime;
}
