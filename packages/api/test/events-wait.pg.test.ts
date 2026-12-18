import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { apiRoutes, createApp } from "@trafficflow/api";
import { sessions } from "@trafficflow/db";
import { makeChangeWakeHub, makeOwnedDb } from "@trafficflow/db/cloud";
import { MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, throwawayDb } from "@trafficflow/db/testing";
import { makeDeps, perRequest, req, seedSession } from "./helpers.js";

const fixture = throwawayDb("event_wait");
beforeAll(async () => { await fixture.createFromTemplate(); }, MIGRATED_DB_SETUP_BUDGET_MS);
afterAll(async () => { await fixture.drop(); }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

it("shares the authenticated wait read and rechecks a gap before subscription", async () => {
  const owned = makeOwnedDb(fixture.url, { role: "api" });
  const hub = makeChangeWakeHub(fixture.url);
  try {
    const { db } = owned;
    const now = new Date();
    const { deps } = await makeDeps(now, {}, { db });
    const valid = await seedSession(db, { now });
    const unverified = await seedSession(db, { now, emailVerified: false });
    const app = createApp(apiRoutes);
    const read = (session = valid) => app.handle(req("GET", "/events", {
      bearer: session.token, headers: { "x-ohmail-wait": "start" },
    }), perRequest({
      ...deps, db, changeWake: hub, requireVerifiedForProduct: true,
      sse: { enabled: false, wait: true, lifetimeMs: 1_000, pollMs: 100, heartbeatMs: 100 },
    }));
    expect((await read()).status).toBe(200);
    const checkpoint = vi.spyOn(hub, "checkpoint");
    expect((await read()).status).toBe(200);
    expect(checkpoint).toHaveBeenCalledOnce();
    expect((await read(unverified)).status).toBe(403);
    // Lose the listener after the snapshot. Even a valid baseline cannot
    // be served when the session was revoked during that gap.
    checkpoint.mockReturnValueOnce(() => false);
    const ready = hub.ready!.bind(hub);
    vi.spyOn(hub, "ready").mockImplementationOnce(async () => {
      await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.accountId, valid.accountId));
      return ready();
    });
    expect((await read()).status).toBe(204);
    expect((await read()).status).toBe(401);
  } finally {
    await hub.end();
    await owned.close();
  }
});

it("bounds a real authenticated hold by the presented credential even after rotation", async () => {
  const owned = makeOwnedDb(fixture.url, { role: "api" });
  const hub = makeChangeWakeHub(fixture.url);
  try {
    const { db } = owned;
    const now = new Date();
    const { deps } = await makeDeps(now, {}, { db });
    const valid = await seedSession(db, { now });
    await db.update(sessions).set({ accessExpiresAt: new Date(now.getTime() + 500) }).where(eq(sessions.accountId, valid.accountId));
    const stop = new AbortController();
    const app = createApp(apiRoutes);
    const pending = app.handle(new Request(req("GET", "/events", {
      bearer: valid.token, headers: { "x-ohmail-wait": "0", "x-ohmail-wait-ms": "100000" },
    }), { signal: stop.signal }), perRequest({
      ...deps, db, changeWake: hub,
      sse: { enabled: false, wait: true, waitWebMaxMs: 100_000, lifetimeMs: 100_000, pollMs: 100, heartbeatMs: 100 },
    }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.update(sessions).set({ accessExpiresAt: new Date(now.getTime() + 120_000) }).where(eq(sessions.accountId, valid.accountId));
    const timeout = setTimeout(() => stop.abort(), 1500);
    const answer = await pending;
    clearTimeout(timeout);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ seq: "0" });
  } finally {
    await hub.end();
    await owned.close();
  }
});
