import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { devices, sessions } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import {
  MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, realPgAvailable, throwawayDb,
} from "@trafficflow/db/testing";
import { hashToken, type Db } from "@trafficflow/services";
import { authRuntime } from "./auth-runtime.js";
import { FIXED_NOW, makeDeps, req, seedSession } from "./helpers.js";

const app = createApp(apiRoutes);
const path = "/auth/desktop-approval";
const ground = throwawayDb("approval_proof");
const available = await realPgAvailable();

describe.skipIf(!available)("managed approval under forced row security", () => {
  let admin: OwnedDb;
  let runtime: OwnedDb;
  let address = 0;

  beforeAll(async () => {
    await ground.createFromTemplate();
    admin = makeOwnedDb(ground.url);
    runtime = await authRuntime(admin, ground.url);
  }, MIGRATED_DB_SETUP_BUDGET_MS);

  afterAll(async () => {
    await Promise.all([runtime?.close(), admin?.close()]);
    await ground.drop();
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  // c confirms, d declines, e advances to expiry, a and b claim.
  // Spaces separate completed rounds. Operations in one round are submitted together.
  // A claim can carry the returned proof only once the browser has received it.
  async function play(order: string) {
    const db = admin.db as unknown as Db;
    const me = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
    const { deps, clock } = await makeDeps(FIXED_NOW, {}, { db: runtime.db as unknown as Db });
    const ip = `198.18.${Math.floor(address / 250)}.${address++ % 250 + 1}`;
    const post = (url: string, data: object, bearer?: string) => app.handle(req("POST", url, {
      bearer, headers: { "x-forwarded-for": ip }, body: JSON.stringify(data),
    }), { ...deps, hello: { ...deps.hello!, flavor: "managed" }, session: null, idempotency: null });
    const verifier = randomBytes(32).toString("base64url");
    const kind = "desktop-linux";
    const start = await post(path, { challenge: hashToken(verifier), kind, approvalCodes: true, proofReturn: "manual" });
    expect(start.status).toBe(200);
    const { approvalId, expiresIn, returnsProof } = await start.json();
    expect(returnsProof).toBe(true);
    let browserCode: string | undefined;
    let denied = false;
    let spent = 0;
    let expired = false;
    const claim = () => post(path + "/claim", { approvalId, verifier, kind, browserCode });
    const act = async (step: string) => {
      if (step === "e") {
        clock.advance(expiresIn * 1000);
        expired = true;
        return;
      }
      const press = step === "c" ? "confirm" : "deny";
      const polling = step === "a" || step === "b";
      const canSpend = !!browserCode && !denied && !expired && !spent;
      const answer = polling ? await claim() : await post(`${path}/${approvalId}/${press}`, {}, me.token);
      expect(polling ? [200, 202, 410] : [200, 410], order).toContain(answer.status);
      if (answer.status === 410) {
        expect(["approval_used", "approval_denied", "approval_expired"]).toContain((await answer.json()).error.code);
      } else if (answer.status === 200) {
        if (polling) {
          expect(canSpend && !denied, order).toBe(true);
          spent++;
        } else if (step === "d") denied = true;
        else {
          browserCode = (await answer.json()).browserCode;
          expect(typeof browserCode === "string" && browserCode.length === 6).toBe(true);
        }
      }
    };
    for (const round of order.split(" ")) await Promise.all([...round].map(act));
    expect(spent, order).toBeLessThanOrEqual(denied ? 0 : 1);
    const replay = await claim();
    expect(replay.status, order).toBe(410);
    expect((await replay.json()).error.code, order).toBe(denied ? "approval_denied" : spent ? "approval_used" : "approval_expired");
    expect(await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, me.userId))).toHaveLength(1 + spent);
    expect(await db.select({ id: devices.id }).from(devices).where(eq(devices.userId, me.userId))).toHaveLength(spent);
    return { spent, denied };
  }

  it("one claim wins before decline, neither wins after decline or at expiry", async () => {
    expect(await play("c ab d e")).toEqual({ spent: 1, denied: false });
    expect(await play("c d ab e")).toEqual({ spent: 0, denied: true });
    expect(await play("d cab e")).toEqual({ spent: 0, denied: true });
    expect(await play("c e abd")).toEqual({ spent: 0, denied: false });
  });

  it("settles simultaneous confirmation, decline, expiry and two claims", async () => {
    for (const order of ["cdab e", "badc e", "c dab e", "c abd e", "c baed", "cadbe"]) await play(order);
  });
});
