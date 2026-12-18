import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeWait, waitPolicy } from "@ohmail/app-logic/session/change-wait";
import { closePooledDbs, makePooledDb } from "@trafficflow/db/cloud";
import {
  MIGRATED_DB_SETUP_BUDGET_MS,
  MIGRATED_DB_TEARDOWN_BUDGET_MS,
  serviceUp,
  throwawayDb,
} from "@trafficflow/db/testing";
import { buildProgram } from "../apps/server/src/program.js";
import { loadSettings } from "../apps/server/src/settings.js";
import { MANAGED_ENV, PROCESS_DOOR, env, processInput, recordingLogger } from "../apps/server/test/_envs.js";
import { seedSession } from "../packages/api/test/helpers.js";
import { sseLiveCounts } from "../packages/api/src/routes/events.js";

describe.skipIf(!serviceUp("pg").up)("planned shutdown during a browser wait", () => {
  const fixture = throwawayDb("wait_shutdown");
  let session: Awaited<ReturnType<typeof seedSession>>;
  beforeAll(async () => {
    await fixture.createFromTemplate();
    session = await seedSession(makePooledDb(fixture.url), { now: new Date() });
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterAll(async () => {
    await closePooledDbs();
    await fixture.drop();
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  it.each([undefined, 100_000])("gives a normal timeout and another dial without a cut, hold %s", async (holdMs) => {
    const shutdown = new AbortController();
    const settings = loadSettings(env(MANAGED_ENV, {
      DATABASE_URL_POOLED: fixture.url, DATABASE_URL_SESSION: fixture.url,
      ENTITLEMENTS_URL: undefined, BILLING_PLANE_SECRET: undefined,
      TF_SYNC_WAIT: "1", TF_SYNC_WAIT_WEB_MAX_MS: holdMs?.toString(),
    }), PROCESS_DOOR);
    const program = buildProgram(settings, processInput(recordingLogger().logger), shutdown.signal);
    const policy = waitPolicy();
    const cut = vi.spyOn(policy, "cut");
    const statuses: number[] = [];
    const sends: (string | null)[] = [];
    const wake = changeWait(async (path, init) => {
      const headers = new Headers(init.headers);
      sends.push(headers.get("x-ohmail-wait-ms"));
      if (sends.length > 1) return new Promise<Response>(() => {});
      headers.set("authorization", "Bearer " + session.token);
      const answer = await program.dispatch(new Request("http://localhost" + path, { ...init, headers }));
      statuses.push(answer.status);
      return answer;
    }, undefined, false, "0", { holdMs, policy });
    try {
      await vi.waitFor(() => expect(sseLiveCounts().total, JSON.stringify(statuses)).toBe(1), { timeout: 3000 });
      const started = Date.now();
      shutdown.abort();
      await vi.waitFor(() => expect(sends).toHaveLength(2), { timeout: 4000 });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(statuses).toEqual([200]);
      expect(sends).toEqual([holdMs?.toString() ?? null, holdMs?.toString() ?? null]);
      expect(sseLiveCounts().total).toBe(0);
      expect(cut).not.toHaveBeenCalled();
    } finally {
      wake.close();
      await program.close();
    }
  });
});
