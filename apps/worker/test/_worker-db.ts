import { afterAll, beforeAll } from "vitest";
import { MIGRATED_DB_SETUP_BUDGET_MS, MIGRATOR_ROLE, PG_MAJORS, startLockGround, type LockGround } from "@trafficflow/db/testing";

/** Seed through the fixture login and run managed workers through their own restricted login. */
export function workerDatabase(name: string) {
  let ground: LockGround;
  beforeAll(async () => {
    ground = await startLockGround(PG_MAJORS[0]!, name, name);
    await ground.setup(name);
    await ground.makeRoles(name);
    await ground.setup(name, MIGRATOR_ROLE, { lock: "apply" });
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterAll(() => ground?.stop());
  return {
    get seed() { return ground.urlAs(name); },
    get worker() { return ground.urlAs(name, "ohmail_worker"); },
  };
}
