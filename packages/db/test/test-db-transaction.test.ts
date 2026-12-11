// @services: none — uses an in-process PGlite store.
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { makeTestDb } from "../src/testing.js";

it("refuses a query through the PGlite store from inside its own transaction", async () => {
  const db = await makeTestDb();
  const other = await makeTestDb();
  let outcome: Promise<string | Error> | undefined;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      await other.execute(sql`select 1`);
      // Drain this promise after commit on stores that queue the query instead of rejecting it.
      outcome = db.execute(sql`select 1`).then(() => "ran", (err: Error) => err);
    });
    expect(await outcome).toMatchObject({ message: expect.stringContaining("pool from its own transaction") });
    await db.execute(sql`select 1`);
  } finally {
    await Promise.all([db.$client.close(), other.$client.close()]);
  }
});
