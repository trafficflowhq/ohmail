import { expect, it, vi } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { bindDb } from "@trafficflow/db";
import { makeDeps, req, seedSession, seedScreenerHeld, FIXED_NOW } from "./helpers.js";

it("reads again after a decision even while the previous page is in flight", async () => {
  const { db, deps } = await makeDeps();
  const session = await seedSession(db, { now: FIXED_NOW });
  const held = await seedScreenerHeld(db, { accountId: session.accountId });
  const route = apiRoutes.find(r => r.method === "GET" && r.pattern === "/screener")!;
  const get = () => route.handler(req("GET", "/screener?limit=200&live=1"), {
    ...deps, db: bindDb(db, { account: session.accountId }), session: { ...session, lastTwofaAt: null, scope: "full", via: "bearer" },
  }, {});
  const service = deps.services!.screener!;
  const list = service.list.bind(service);
  let ready!: () => void;
  const picked = new Promise<void>(resolve => { ready = resolve; });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const reads = vi.spyOn(service, "list").mockImplementationOnce(async (...args) => {
    const page = await list(...args);
    ready();
    await wait;
    return page;
  });
  const first = get();
  await picked;
  const decision = await createApp(apiRoutes).handle(req("POST", "/screener/" + held.id, {
    bearer: session.token, body: JSON.stringify({ decision: "yes" }),
  }), { ...deps });
  expect(decision.status).toBe(200);
  const second = get();
  release();
  expect((await (await first).json()).items).toHaveLength(1);
  expect((await (await second).json()).items).toHaveLength(0);
  expect(reads).toHaveBeenCalledTimes(2);
});
