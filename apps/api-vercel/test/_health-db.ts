import { MIGRATOR_ROLE, PG_MAJORS, startLockGround } from "@trafficflow/db/testing";

/** Readiness attests the serving login, so a migration connection cannot stand in for it. */
export async function startHealthDb() {
  const locked = await startLockGround(PG_MAJORS[0]!, "health_service", "service");
  try {
    await locked.setup("service");
    await locked.makeRoles("service");
    await locked.setup("service", MIGRATOR_ROLE, { lock: "apply" });
    await locked.runRolesScript("service", locked.server.superuser, { prepareApiReplacement: true });
    await locked.password("ohmail_api_next");
    await locked.setup("service", MIGRATOR_ROLE, { lock: "apply" });
    await locked.runRolesScript("service");
    return locked;
  } catch (error) {
    await locked.stop();
    throw error;
  }
}
