import { expect, it } from "vitest";
import { API_ROLE, WORKER_ROLE, STAFF_ROLE } from "../src/cloud.js";
import { MIGRATOR_ROLE, ownServersAvailable, startLockGround } from "../src/testing.js";

it.skipIf(!ownServersAvailable("client-reports.pg.test.ts"))(
  "grants the report writer and pruner but no staff access",
  async () => {
    const ground = await startLockGround(16, "report_roles", "mail");
    try {
      await ground.setup("mail");
      await ground.makeRoles("mail");
      await ground.setup("mail", MIGRATOR_ROLE, { lock: "apply" });
      const admin = ground.connectAs("mail", MIGRATOR_ROLE);
      const api = ground.connectAs("mail", API_ROLE);
      const worker = ground.connectAs("mail", WORKER_ROLE);
      const staff = ground.connectAs("mail", STAFF_ROLE);
      try {
        await admin`revoke all on client_reports from ohmail_api`;
        const add =
          () => api`insert into client_reports values (date_trunc('hour', now()),'ohmail','ios','ios','2.1.35','de','start','cold','other','',1)
        on conflict on constraint client_reports_pk do update set count=client_reports.count+1 returning count`;
        await expect(add()).rejects.toMatchObject({ code: "42501" });
        await ground.runRolesScript("mail");
        expect((await add())[0]?.count).toBe(1);
        expect((await add())[0]?.count).toBe(2);
        expect((await worker`delete from client_reports where count=2`).count).toBe(1);
        await expect(staff`select count from client_reports`).rejects.toMatchObject({ code: "42501" });
      } finally {
        await Promise.all([admin.end(), api.end(), worker.end(), staff.end()]);
      }
    } finally {
      ground.stop();
    }
  },
  120000,
);
