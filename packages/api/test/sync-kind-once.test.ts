import { describe, it, expect, afterEach, vi } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { makeDeps, seedSession, req, FIXED_NOW } from "./helpers.js";

const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });

describe("GET /sync sends each requested kind once", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a repeated kind reaches the service once, trimmed, in first order", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const spy = vi.spyOn(deps.services!.sync!, "getChanges");

    const res = await H(req("GET", "/sync?since=0&peek=1&types=message,%20tag,message,unknown,tag", { bearer: s.token }), deps);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]?.types).toEqual(["message", "tag"]);
  });

  it("the order the caller named is kept", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const spy = vi.spyOn(deps.services!.sync!, "getChanges");

    const res = await H(req("GET", "/sync?since=0&peek=1&types=tag,message", { bearer: s.token }), deps);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]?.types).toEqual(["tag", "message"]);
  });

  it("unknown-only and omitted types leave the option absent, one call per request", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const spy = vi.spyOn(deps.services!.sync!, "getChanges");

    const unknownOnly = await H(req("GET", "/sync?since=0&peek=1&types=bogus", { bearer: s.token }), deps);
    expect(unknownOnly.status).toBe(200);
    expect(spy.mock.calls[0][1]).not.toHaveProperty("types");

    const omitted = await H(req("GET", "/sync?since=0&peek=1", { bearer: s.token }), deps);
    expect(omitted.status).toBe(200);
    expect(spy.mock.calls[1][1]).not.toHaveProperty("types");

    expect(spy).toHaveBeenCalledTimes(2);
  });
});