import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { authRoutes, createApp } from "@trafficflow/api";
import { sessions } from "@trafficflow/db";
import { FIXED_NOW, makeDeps, req, seedSession, seedSessionFor } from "./helpers.js";

/** The pane says when the other browsers were last active by the first of them, so the list begins with the last used. */
describe("the devices of an account", () => {
  it("are listed by their last use, not by their sign-in", async () => {
    const { db, deps } = await makeDeps(FIXED_NOW);
    const day = 86_400_000;
    const at = (days: number) => new Date(FIXED_NOW.getTime() - days * day);
    const here = await seedSession(db, { now: FIXED_NOW });
    const idle = await seedSessionFor(db, { ...here, now: FIXED_NOW });
    const used = await seedSessionFor(db, { ...here, now: FIXED_NOW });
    // The tablet signed in last and stood idle; the laptop signed in earlier and is still in use.
    await db.update(sessions).set({ createdAt: at(9), lastSeenAt: at(9) }).where(eq(sessions.id, idle.sessionId));
    await db.update(sessions).set({ createdAt: at(20), lastSeenAt: at(1) }).where(eq(sessions.id, used.sessionId));
    const res = await createApp(authRoutes).handle(req("GET", "/devices", { bearer: here.token }), {
      ...deps, session: null, idempotency: null,
    });
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: { id: string }[] };
    const others = items.map((d) => d.id).filter((id) => id === idle.sessionId || id === used.sessionId);
    expect(others).toEqual([used.sessionId, idle.sessionId]);
  });
});
