import { describe, it, expect } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { lockHealthLine, type LockReading } from "@trafficflow/db/cloud";
import type { HealthConfig } from "../src/deps.js";
import { makeDeps, req } from "./helpers.js";

/** The managed database must attest a locked role before this host is ready. */
const app = createApp(apiRoutes);
const detailSecret = crypto.randomUUID();
const H = (r: Request, d: ApiDeps): Promise<Response> => {
  r.headers.set("authorization", `Bearer ${detailSecret}`);
  return app.handle(r, { ...d, session: null, health: { version: "v", ...d.health, detailSecret } });
};

const reading = (over: Partial<LockReading> = {}): LockReading => ({
  verdict: "locked", why: [], listed: 101, on: 101, forced: 101, marker: null,
  role: { name: "ohmail_api", bypass: false, owns: 0, member: 0, policies: "equal" }, census: 0, views: 3, ...over,
});

/** The database package's line, typed as the health answer takes it: the two shapes are one. */
const reader = (r: LockReading): NonNullable<HealthConfig["lock"]> => async () => lockHealthLine(r, null);

describe("GET /health — the lock", () => {
  it("returns only readiness without the health credential", async () => {
    const { deps } = await makeDeps();
    const health = { version: "v", detailSecret, lock: reader(reading()) };
    const res = await app.handle(req("GET", "/health"), { ...deps, health });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("publishes the injected line on the healthy answer", async () => {
    const { deps } = await makeDeps();
    const res = await H(req("GET", "/health"), { ...deps, health: { version: "v", lock: reader(reading()) } });
    expect(res.status).toBe(200);
    expect((await res.json()).lock).toEqual({ verdict: "locked", role: "ohmail_api", listed: 101, forced: 101, census: "equal", policies: "equal", views: 3, reads: "unasked" });
  });

  it("the line says which relations this instance's search reads, beside the store's views: the views, the tables, or not asked yet", async () => {
    const { deps } = await makeDeps();
    const read = async (reads: "views" | "tables" | null): Promise<unknown> => (await (await H(req("GET", "/health"),
      { ...deps, health: { version: "v", lock: async () => lockHealthLine(reading(), reads) } })).json()).lock;
    expect([await read("views"), await read("tables"), await read(null)]).toMatchObject([
      { views: 3, reads: "views" }, { views: 3, reads: "tables" }, { views: 3, reads: "unasked" },
    ]);
  });

  it("a broken lock is published and refuses readiness", async () => {
    const { deps } = await makeDeps();
    const broken = reading({ verdict: "broken", why: ["connected as ohmail_migrator, not ohmail_api"], census: 3, views: 2, role: { name: "ohmail_migrator", bypass: true, owns: 9, member: 0, policies: "differ" } });
    const res = await H(req("GET", "/health"), { ...deps, health: { version: "v", lock: reader(broken) } });
    expect(res.status).toBe(503);
    expect((await res.json()).lock).toEqual({ verdict: "broken", role: "ohmail_migrator", listed: 101, forced: 101, census: "drift", policies: "differ", views: 2, reads: "unasked" });
  });

  it("the lock switched off says since when, by whom and why", async () => {
    const { deps } = await makeDeps();
    const off = reading({ verdict: "off", on: 0, forced: 0, marker: { since: "2026-11-15T10:00:00.000Z", by: "ohmail_migrator", why: "rehearsal" } });
    const body = await (await H(req("GET", "/health"), { ...deps, health: { version: "v", lock: reader(off) } })).json();
    expect(body.lock).toMatchObject({ verdict: "off", forced: 0, since: "2026-11-15T10:00:00.000Z", by: "ohmail_migrator", why: "rehearsal" });
  });

  it("no reader injected: no key", async () => {
    const { deps } = await makeDeps();
    const body = await (await H(req("GET", "/health"), { ...deps, health: { version: "v" } })).json();
    expect("lock" in body).toBe(false);
  });

  it("an unreadable lock refuses readiness without publishing details", async () => {
    const { deps } = await makeDeps();
    const res = await H(req("GET", "/health"), { ...deps, health: { version: "v", lock: async () => { throw new Error("catalog unreadable"); } } });
    expect(res.status).toBe(503);
    expect("lock" in (await res.json())).toBe(false);
  });
});
