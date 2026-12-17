import { expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { apiRoutes, createApp } from "@trafficflow/api";
import { sessions } from "@trafficflow/db";
import { makeChangeWakeHub, makeOwnedDb } from "@trafficflow/db/cloud";
import { throwawayDb } from "@trafficflow/db/testing";
import { makeDeps, perRequest, req, seedSession } from "./helpers.js";

it("shares the authenticated wait read and rechecks a gap before subscription", async () => {
  const fixture = throwawayDb("event_wait");
  await fixture.createFromTemplate();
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
    await fixture.drop();
  }
});
