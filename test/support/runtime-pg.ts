import { afterAll, beforeAll, expect } from "vitest";
import { makeOwnedDb, readLock, type OwnedDb } from "@trafficflow/db/cloud";
import { MIGRATOR_ROLE, startLockGround, type LockGround } from "@trafficflow/db/testing";

const database = "ground";

/** A whole cluster per file. Runtime roles are cluster-wide and must never be installed on a shared test box. */
export function runtimePg(enabled = true) {
  const file = expect.getState().testPath?.replaceAll("\\", "/") ?? "";
  const role = file.includes("/apps/worker/test/") ? "worker" : "api";
  const login = role === "worker" ? "ohmail_worker" : "ohmail_api";
  let ground: LockGround;
  const opened: OwnedDb[] = [];
  const pool = (name: string) => {
    const owned = makeOwnedDb(ground.urlAs(database, name), { role });
    opened.push(owned);
    return owned;
  };
  let runtime: OwnedDb;
  let seed: OwnedDb | undefined;

  beforeAll(async () => {
    if (!enabled) return;
    ground = await startLockGround(17, role + "_runtime", database);
    await ground.setup(database);
    await ground.makeRoles(database);
    await ground.setup(database, MIGRATOR_ROLE, { lock: "apply" });
    const connection = ground.connectAs(database, login);
    try {
      const lock = await readLock(connection, { role: login });
      expect(lock.verdict).toBe("locked");
      expect(lock.role.bypass).toBe(false);
    } finally {
      await connection.end();
    }
    runtime = pool(login);
  }, 120_000);

  afterAll(async () => {
    try {
      await Promise.all(opened.map((db) => db.close()));
    } finally {
      ground?.stop();
    }
  });

  return {
    get databaseUrl() { return ground.urlAs(database, login); },
    get db() { return runtime.db; },
    anotherConnection: () => pool(login).db,
    /** Explicit access for arranging fixtures and reading back state across accounts. */
    get fixtures() { return (seed ??= pool(MIGRATOR_ROLE)).db; },
    fixtureSql: () => ground.connectAs(database, MIGRATOR_ROLE),
  };
}
