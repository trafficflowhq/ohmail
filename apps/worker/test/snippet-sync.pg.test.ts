import { it } from "vitest";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { checkPreviewSync } from "./_snippet-sync.js";

it.skipIf(!(await realPgAvailable()))("commits each preview with its sync update and cursor", async () => {
  const owned = makeOwnedDb(PG_TEST_URL);
  try {
    await runMigrations(PG_TEST_URL);
    await checkPreviewSync(owned.db);
  } finally {
    await owned.close();
  }
}, 120_000);
