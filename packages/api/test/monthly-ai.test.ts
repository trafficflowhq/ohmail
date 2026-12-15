import { expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { recordAiUse, UNMETERED, type Tx } from "@trafficflow/db";
import { makeDeps, req, seedSession } from "./helpers.js";

it("returns this account's unmetered counts without an allowance", async () => {
  const now = new Date();
  const { db, deps } = await makeDeps(now);
  const session = await seedSession(db, { now, lastTwofaAt: now });
  await recordAiUse(db as unknown as Tx, session.accountId, "action");
  await recordAiUse(db as unknown as Tx, session.accountId, "workflow");
  const read = (path: string) => createApp(apiRoutes).handle(req("GET", path, { bearer: session.token }), {
    ...deps, services: { ...deps.services, entitlementsPort: UNMETERED },
  });
  expect(await (await read("/account/access")).json()).not.toHaveProperty("aiUsage");
  const response = await read("/account/access?aiUsage=1");
  expect(response.status).toBe(200);
  const answer = await response.json();
  expect(answer.aiUsage).toEqual({ metered: false, amounts: { action: 1, workflow: 1 } });
  expect(answer.aiCredits).toBeUndefined();
});
