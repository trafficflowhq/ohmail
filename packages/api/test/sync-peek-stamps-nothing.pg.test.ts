import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { devices, recordChange, sessions } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { DEVICE_SYNC_STAMP_MIN_GAP_MS } from "../src/routes/sync.js";
import { makeDeps, seedDevice, seedSession, seedSessionFor, req, FIXED_NOW } from "./helpers.js";

/**
 * A PEEK NEVER MARKS A DEVICE CAUGHT UP, ON REAL POSTGRES — and nothing else changed. A returning copy
 * asks for its triage states alone with `peek=1` before it replays its backlog; that empty answer says
 * only that no state changed. Every read without the flag — the desktop's rules-only refresh at the
 * horizon, a states-only read from an older client, the mail drain, an unfiltered poll — stamps the
 * session and its device exactly as before. Watched RED with `!peek` removed from the route's stamp.
 */

const app = createApp(apiRoutes);
const pgUp = await realPgAvailable();
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });

describe.skipIf(!pgUp)("GET /sync?peek=1 on real Postgres", () => {
  let owned: OwnedDb;
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
  }, 60_000);
  afterAll(async () => { await owned?.close(); });

  it("a peek stamps neither the session nor the device; every read without it stamps both as before", async () => {
    const db = owned.db;
    const { deps, clock } = await makeDeps(FIXED_NOW, {}, { db });
    const owner = await seedSession(db, { now: FIXED_NOW });
    const deviceId = await seedDevice(db, { accountId: owner.accountId, userId: owner.userId });
    const s = await seedSessionFor(db, { accountId: owner.accountId, userId: owner.userId, now: FIXED_NOW, deviceId });
    await db.transaction((tx) => recordChange(tx as never, {
      accountId: owner.accountId, entityType: "rule", entityId: randomUUID(), op: "update",
    }));
    const first = await (await H(req("GET", "/sync?since=0", { bearer: s.token }), deps)).json() as { cursor: string; hasMore: boolean };
    expect(first.hasMore).toBe(false);
    const at = `/sync?since=${encodeURIComponent(first.cursor)}`;
    const stamps = async (): Promise<[Date | null, Date | null]> => [
      (await db.select({ at: sessions.lastSyncedAt }).from(sessions).where(eq(sessions.id, s.sessionId)))[0]!.at,
      (await db.select({ at: devices.lastSyncedAt }).from(devices).where(eq(devices.id, deviceId)))[0]!.at,
    ];

    for (const side of ["message_state", "rule", "message_state,rule"]) {
      const res = await H(req("GET", `${at}&types=${side}&peek=1`, { bearer: s.token }), deps);
      expect(res.status).toBe(200);
    }
    expect(await stamps(), "a peek marked the device caught up").toEqual([null, null]);

    for (const asked of ["&types=rule", "&types=message_state", "&types=message,thread,message_state,rule", ""]) {
      clock.advance(DEVICE_SYNC_STAMP_MIN_GAP_MS + 1);
      await H(req("GET", `${at}${asked}`, { bearer: s.token }), deps);
      expect(await stamps(), `"${asked}" no longer stamps as before`).toEqual([clock.now(), clock.now()]);
    }
  });
});
