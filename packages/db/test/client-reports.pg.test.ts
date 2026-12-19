import { expect, it } from "vitest";
import { API_ROLE, PLANE_ROLE, STAFF_ROLE, WORKER_ROLE } from "../src/cloud.js";
import { API_REPLACEMENT_ROLE } from "../src/row-security/logins.js";
import { MIGRATOR_ROLE, PG_MAJORS, ownServersAvailable, startLockGround } from "../src/testing.js";

it.skipIf(!ownServersAvailable("client-reports.pg.test.ts")).each(PG_MAJORS)(
  "limits report writes to the API and expiry to the worker on Postgres %i",
  async (major) => {
    const ground = await startLockGround(major, "report_roles", "mail");
    try {
      await ground.setup("mail");
      await ground.makeRoles("mail");
      await ground.runRolesScript("mail", ground.server.superuser, { prepareApiReplacement: true });
      await ground.password(API_REPLACEMENT_ROLE);
      await ground.setup("mail", MIGRATOR_ROLE, { lock: "apply" });
      const admin = ground.connectAs("mail", MIGRATOR_ROLE);
      const api = ground.connectAs("mail", API_ROLE);
      const replacement = ground.connectAs("mail", API_REPLACEMENT_ROLE);
      const worker = ground.connectAs("mail", WORKER_ROLE);
      const staff = ground.connectAs("mail", STAFF_ROLE);
      const plane = ground.connectAs("mail", PLANE_ROLE);
      try {
        await admin`revoke all on client_reports from ohmail_api`;
        const add = (db: typeof api) => db`insert into client_reports values
          ('2026-01-01 00:00Z','ohmail','ios','ios','2.1.35','de','start','cold','other','',1)
          on conflict on constraint client_reports_pk do update set count=client_reports.count+excluded.count returning count`;
        const denied = { code: "42501" };
        await expect(add(api)).rejects.toMatchObject(denied);
        // Repair missing grants and remove the excess grants from the old wildcard.
        await admin`grant delete on client_reports to ohmail_api, ohmail_api_next`;
        await admin`grant insert, update on client_reports to ohmail_worker`;
        const notices = await ground.runRolesScript("mail");
        expect(notices.some((line) => line.includes("ROLES_OK"))).toBe(true);
        for (const writer of [api, replacement]) {
          expect((await add(writer))[0]?.count).toBe(1);
          expect((await add(writer))[0]?.count).toBe(2);
          expect(await writer`select count from client_reports`).toMatchObject([{ count: 2 }]);
          expect((await admin`select sum(count)::int as total from client_reports`)[0]?.total).toBe(2);
          await expect(writer`delete from client_reports`).rejects.toMatchObject(denied);
          expect(await worker`select count from client_reports`).toMatchObject([{ count: 2 }]);
          expect((await worker`delete from client_reports where bucket < '2026-02-06 00:00Z' and count=2`).count).toBe(1);
        }
        for (const db of [worker, staff, plane]) {
          await expect(db`insert into client_reports values
            (now(),'ohmail','ios','ios','2.1.35','de','start','cold','other','',1)`).rejects.toMatchObject(denied);
          await expect(db`update client_reports set count=1`).rejects.toMatchObject(denied);
        }
        for (const db of [staff, plane]) {
          await expect(db`select count from client_reports`).rejects.toMatchObject(denied);
          await expect(db`delete from client_reports`).rejects.toMatchObject(denied);
          expect((await db`select has_any_column_privilege('client_reports',
            'SELECT, INSERT, UPDATE, REFERENCES') as allowed`)[0]?.allowed).toBe(false);
        }
      } finally {
        await Promise.all([admin, api, replacement, worker, staff, plane].map((db) => db.end()));
      }
    } finally {
      ground.stop();
    }
  },
  120000,
);
