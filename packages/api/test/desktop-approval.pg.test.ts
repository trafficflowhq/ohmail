import { perRequest, req, seedSession, seedSessionFor } from "./helpers.js";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { accounts, users, sessions, devices, refreshTokens, type Tx } from "@trafficflow/db";
import { loginTokens, authEvents, authThrottle, totpSecrets, makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { selfHostRoutes } from "@trafficflow/api/self-host";
import {
  hashToken, generateToken, totpNow, makeTestAuthDeps, makeAuthService, type Db,
} from "@trafficflow/services";

/**
 * THE DESKTOP APPROVAL, AGAINST REAL POSTGRES — the guarded statements PGlite cannot judge.
 *
 * 1. ONE USE UNDER CONCURRENCY: twelve claims of one confirmed request, each on its own
 *    connection, produce exactly one session; the burn is one `UPDATE … WHERE approved_at IS NOT
 *    NULL AND consumed_at IS NULL … RETURNING`, so the row lock decides.
 * 2. THE KILL COUNTS ONCE: twelve simultaneous wrong verifiers leave `attempts` at five, the row
 *    revoked and ONE refusal audited — the increment is guarded on `revoked_at IS NULL`.
 * 3. The verifier is in no column. Rows are removed after each case; `now` is fixed in the past.
 */
const PG_UP = await realPgAvailable();
const FIXED_NOW = new Date("2026-08-09T12:00:00.000Z");
const app = createApp(apiRoutes);
const selfHost = createApp(selfHostRoutes);

/** Only the auth service is reached; the rest of `ApiDeps.services` is never read here. */
function depsOn(db: Db, now = () => FIXED_NOW): ApiDeps {
  const authDeps = makeTestAuthDeps({});
  // A request's container on `db`'s pool, its handle as a host mints a request's.
  return perRequest({
    ...({
      now, requestId: `pg-${randomUUID()}`, session: null,
      authConfig: authDeps.config, keyProvider: authDeps.keyProvider,
      services: { auth: makeAuthService(authDeps) },
    } as unknown as Omit<ApiDeps, "db">),
    db,
  });
}

const pkce = (): { verifier: string; challenge: string } => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier, "utf8").digest("base64url") };
};

/** A fresh client address per call: the fixed clock never rolls the limiter's window. */
const freshIp = (): string => `198.18.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;

const post = (db: Db, path: string, body: unknown, bearer?: string, server = app, now?: () => Date, ip = freshIp()): Promise<Response> =>
  server.handle(new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-forwarded-for": ip,
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  }), depsOn(db, now));

describe.skipIf(!PG_UP)("the desktop approval against real Postgres", () => {
  const FANOUT = 12;
  let owned: OwnedDb[] = [];
  let dbs: Db[] = [];
  let fixture: Db;
  const made: { userIds: string[]; accountIds: string[]; approvalIds: string[] } = {
    userIds: [], accountIds: [], approvalIds: [],
  };

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = Array.from({ length: FANOUT + 1 }, () => makeOwnedDb(PG_TEST_URL));
    dbs = owned.map((o) => o.db as unknown as Db);
    fixture = dbs[FANOUT]!;
  }, 60_000);

  afterEach(async () => {
    const { userIds, accountIds, approvalIds } = made;
    if (approvalIds.length) await fixture.delete(loginTokens).where(inArray(loginTokens.id, approvalIds));
    if (userIds.length) {
      await fixture.delete(totpSecrets).where(inArray(totpSecrets.userId, userIds));
      await fixture.delete(authThrottle).where(inArray(authThrottle.key,
        userIds.flatMap(id => [`user:${id}`, `factor-day:${id}`, `notice:factor:${id}`])));
      await fixture.delete(authEvents).where(inArray(authEvents.userId, userIds));
      await fixture.delete(refreshTokens).where(inArray(refreshTokens.userId, userIds));
      await fixture.delete(sessions).where(inArray(sessions.userId, userIds));
      await fixture.delete(devices).where(inArray(devices.userId, userIds));
      await fixture.delete(users).where(inArray(users.id, userIds));
    }
    if (accountIds.length) await fixture.delete(accounts).where(inArray(accounts.id, accountIds));
    made.userIds = []; made.accountIds = []; made.approvalIds = [];
  });

  afterAll(async () => {
    await Promise.all(owned.map((o) => o.close()));
  });

  const desktop = { server: app, kind: "desktop-linux", label: "pg-box" };
  const phone = { server: selfHost, kind: "mobile-android", label: "Android" };

  /** A signed-in, stepped-up browser and an unconfirmed app request. */
  async function requested({ server, kind, label } = desktop) {
    const token = generateToken();
    const [acct] = await fixture.insert(accounts).values({ name: `approval-${randomUUID()}` }).returning();
    const [user] = await fixture.insert(users).values({
      accountId: acct!.id, email: `a-${randomUUID()}@example.com`, displayName: "A", emailVerifiedAt: FIXED_NOW,
    }).returning();
    made.accountIds.push(acct!.id); made.userIds.push(user!.id);
    await fixture.insert(sessions).values({
      accountId: acct!.id, userId: user!.id, familyId: randomUUID(), accessTokenHash: hashToken(token),
      accessExpiresAt: new Date(FIXED_NOW.getTime() + 3_600_000),
      refreshExpiresAt: new Date(FIXED_NOW.getTime() + 7_200_000), lastTwofaAt: FIXED_NOW,
    });
    const { verifier, challenge } = pkce();
    const ip = freshIp();
    const asked = await post(fixture, "/auth/desktop-approval", { challenge, kind, label }, undefined, server, undefined, ip);
    expect(asked.status, await asked.clone().text()).toBe(200);
    const { approvalId, bindingCode } = (await asked.json()) as { approvalId: string; bindingCode?: string };
    made.approvalIds.push(approvalId);
    return { userId: user!.id, accountId: acct!.id, id: approvalId, verifier, token, ip, bindingCode };
  }

  async function confirmed(spec = desktop) {
    const request = await requested(spec);
    const ok = await post(fixture, `/auth/desktop-approval/${request.id}/confirm`, {}, request.token, spec.server, undefined, request.ip);
    expect(ok.status, await ok.clone().text()).toBe(200);
    return request;
  }

  it.each([
    { name: "Cloud desktop", server: app, kind: "desktop-linux", label: "pg-box" },
    { name: "self-hosted phone", server: selfHost, kind: "mobile-android", label: "Android" },
  ])("twelve concurrent claims for a $name mint one session", async (spec) => {
    const { userId, id, verifier } = await confirmed(spec);
    const results = await Promise.all(dbs.slice(0, FANOUT).map((db) =>
      post(db, "/auth/desktop-approval/claim", { approvalId: id, verifier, kind: spec.kind }, undefined, spec.server)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200), `statuses: ${statuses.join(",")}`).toHaveLength(1);
    const losers = results.filter((r) => r.status !== 200);
    expect(losers.map((r) => r.status)).toEqual(Array(FANOUT - 1).fill(410));
    for (const r of losers) expect(((await r.json()) as { error: { code: string } }).error.code).toBe("approval_used");
    // The database's count: the seeded browser session plus ONE desktop, and ONE named device.
    expect(await fixture.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(2);
    const devs = await fixture.select().from(devices).where(eq(devices.userId, userId));
    expect(devs.map((d) => [d.kind, d.label])).toEqual([[spec.kind, spec.label]]);
  }, 60_000);

  it("shows one browser code and spends it once under concurrent requests", async () => {
    const { id, verifier, token, userId, bindingCode } = await requested(phone);
    const remote = ["2001", "db8", "", "1"].join(":");
    const missing = await post(fixture, `/auth/desktop-approval/${id}/confirm`, { requestBrowserCode: true }, token, phone.server, undefined, remote);
    expect(missing.status).toBe(403);
    const responses = await Promise.all(dbs.slice(0, FANOUT).map(db =>
      post(db, `/auth/desktop-approval/${id}/confirm`, { requestBrowserCode: true, bindingCode }, token, phone.server, undefined, remote)));
    expect(responses.every(r => r.status === 200)).toBe(true);
    const issued = (await Promise.all(responses.map(async r => (await r.json()).browserCode))).filter(Boolean);
    expect(issued.length).toBe(1);
    const claims = await Promise.all(dbs.slice(0, FANOUT).map(db =>
      post(db, "/auth/desktop-approval/claim", {
        approvalId: id, verifier, kind: phone.kind, browserCode: issued[0],
      }, undefined, phone.server)));
    expect(claims.filter(r => r.status === 200).length).toBe(1);
    expect(claims.filter(r => r.status === 410).length).toBe(FANOUT - 1);
    expect((await fixture.select().from(sessions).where(eq(sessions.userId, userId))).length).toBe(2);
  }, 60_000);

  async function authenticatorRequest(kind = "mobile-ios") {
    let now = FIXED_NOW;
    const me = await seedSession(fixture, { now, lastTwofaAt: now });
    made.accountIds.push(me.accountId);
    made.userIds.push(me.userId);
    const headers = { "x-forwarded-for": freshIp() };
    const send = (path: string, data?: object, bearer = me.token) => {
      const deps = depsOn(fixture, () => now);
      return app.handle(req(data ? "POST" : "GET", path, {
        headers, bearer, ...(data ? { body: JSON.stringify(data) } : {}),
      }), { ...deps, hello: { ...deps.hello!, flavor: "managed" } });
    };
    const { challenge, verifier } = pkce();
    const { approvalId, deviceCode } = await (await send("/auth/desktop-approval", { challenge, kind, approvalCodes: true }, "")).json();
    made.approvalIds.push(approvalId);
    const path = `/auth/desktop-approval/${approvalId}`;
    expect((await (await send(path)).json()).totpProof).toBeUndefined();
    const { secret } = await (await send("/auth/2fa/totp/enroll", {})).json();
    const spent = totpNow(secret, now);
    expect((await send("/auth/2fa/totp/activate", { code: spent })).status).toBe(200);
    now = new Date(now.getTime() + 30_000);
    const { totpProof } = await (await send(path)).json();
    const code = totpNow(secret, now);
    const valid = [-1, 0, 1].map(n => totpNow(secret, new Date(now.getTime() + n * 30_000)));
    let wrong = "0".repeat(6);
    while (valid.includes(wrong)) wrong = String(Number(wrong) + 1).padStart(6, "0");
    const confirm = (totpCode: string, bearer = me.token) => send(path + "/confirm", { totpCode, totpProof }, bearer);
    const claim = (browserCode?: string) => send("/auth/desktop-approval/claim", { approvalId, kind, verifier, browserCode }, "");
    const expire = () => { now = new Date(FIXED_NOW.getTime() + 300_000); };
    return { me, code, spent, wrong, path, confirm, claim, send, expire, deviceCode };
  }

  it("authenticator approval binds the reading session and still needs the app and the browser code", async () => {
    const { me, code, spent, path, confirm, claim, send, deviceCode } = await authenticatorRequest();
    const other = await seedSessionFor(fixture, { ...me, token: generateToken(), now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
    expect((await confirm(code, other.token)).status).toBe(404);
    expect((await confirm(spent)).status).toBe(401);
    const result = await confirm(code);
    expect(result.status).toBe(200);
    const { browserCode } = await result.json();
    expect(typeof browserCode === "string" && browserCode !== deviceCode).toBe(true);
    expect((await confirm(code, other.token)).status).toBe(404);
    expect((await (await send(path + "?recover=1", undefined, other.token)).json()).browserCode).toBeUndefined();
    expect((await (await send(path + "?recover=1")).json()).browserCode === browserCode).toBe(true);
    expect((await send("/auth/step-up/totp", { code })).status).toBe(401);
    const events = await fixture.select().from(authEvents).where(eq(authEvents.userId, me.userId));
    expect(events.some(e => e.event === "2fa_verified" && e.method === "totp")).toBe(true);
    expect(events.filter(e => e.event === "desktop_approval_confirmed")).toHaveLength(1);
    expect((await claim()).status).toBe(202);
    expect((await claim(browserCode)).status).toBe(200);
    expect((await claim(browserCode)).status).toBe(410);
  });

  it("authenticator mistakes share both sign-in counters and the lock with step-up", async () => {
    const { me, wrong, code, confirm, send, claim } = await authenticatorRequest("desktop-linux");
    const limit = makeTestAuthDeps().config.maxFailures;
    for (let i = 1; i <= limit; i++) expect((await confirm(wrong)).status).toBe(i === limit ? 423 : 401);
    for (const key of [`user:${me.userId}`, `factor-day:${me.userId}`]) {
      const [row] = await fixture.select().from(authThrottle).where(eq(authThrottle.key, key));
      expect(row?.failures).toBe(limit);
    }
    const events = await fixture.select().from(authEvents).where(eq(authEvents.userId, me.userId));
    expect(events.filter(e => e.event === "2fa_failed")).toHaveLength(limit);
    expect((await send("/auth/step-up/totp", { code })).status).toBe(423);
    expect((await claim()).status).not.toBe(200);
  });

  it("authenticator approval refuses an expired request", async () => {
    const { expire, confirm, code } = await authenticatorRequest();
    expire();
    expect((await confirm(code)).status).toBe(410);
  });

  async function tickWhileBlocked(
    lock: (tx: Tx) => PromiseLike<unknown>,
    send: (now: () => Date) => Promise<Response>,
  ) {
    let clock = FIXED_NOW;
    let response!: Promise<Response>;
    await fixture.transaction(async (tx) => {
      const [holder] = await tx.execute(sql`select pg_backend_pid() as pid`);
      await lock(tx);
      response = send(() => clock);
      await expect.poll(async () => {
        const [blocked] = await dbs[1]!.execute(sql`select exists (
          select 1 from pg_stat_activity where datname = current_database()
            and ${holder!.pid}::int = any(pg_blocking_pids(pid))
        ) as waiting`);
        return blocked?.waiting;
      }, { timeout: 4_000 }).toBe(true);
      clock = new Date(FIXED_NOW.getTime() + 300_000);
    });
    const reply = await response;
    expect(reply.status).toBe(410);
    expect(await reply.json()).toMatchObject({ error: { code: "approval_expired" } });
  }

  it.each(["account", "approval"] as const)("a claim checks its deadline after the %s row becomes available", async (lock) => {
    const { userId, accountId, id, verifier } = await confirmed(phone);
    await tickWhileBlocked((tx) => lock === "account"
      ? tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for("update")
      : tx.select({ id: loginTokens.id }).from(loginTokens).where(eq(loginTokens.id, id)).for("update"),
    (now) => post(dbs[0]!, "/auth/desktop-approval/claim", { approvalId: id, verifier, kind: phone.kind },
      undefined, phone.server, now));
    expect(await fixture.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(1);
    expect(await fixture.select().from(devices).where(eq(devices.userId, userId))).toHaveLength(0);
  }, 30_000);

  it("confirmation checks its deadline after the user row becomes available", async () => {
    const { userId, id, token } = await requested(phone);
    await tickWhileBlocked(
      (tx) => tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update"),
      (now) => post(dbs[0]!, `/auth/desktop-approval/${id}/confirm`, {}, token, phone.server, now),
    );
    const [row] = await fixture.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row).toMatchObject({ userId: null, approvedAt: null, consumedAt: null });
  }, 30_000);

  it("TWELVE simultaneous wrong verifiers stop at five, revoke once, audit once", async () => {
    const { userId, id, verifier } = await confirmed();
    const results = await Promise.all(dbs.slice(0, FANOUT).map((db) =>
      post(db, "/auth/desktop-approval/claim", { approvalId: id, verifier: pkce().verifier })));
    expect(results.map((r) => r.status)).toEqual(Array(FANOUT).fill(400));
    const [row] = await fixture.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row!.attempts).toBe(5);
    expect(row!.revokedAt).not.toBeNull();
    expect(row!.consumedAt).toBeNull();
    const refused = (await fixture.select().from(authEvents).where(eq(authEvents.userId, userId)))
      .filter((e) => e.event === "desktop_approval_refused");
    expect(refused).toHaveLength(1);
    const late = await post(fixture, "/auth/desktop-approval/claim", { approvalId: id, verifier });
    expect(late.status).toBe(410);
    expect(await fixture.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(1);
  }, 60_000);

  it("the verifier's plaintext appears in NO column of login_tokens", async () => {
    const { id, verifier } = await confirmed();
    const [hit] = await fixture.execute(sql`
      select count(*)::int as n from login_tokens
      where id = ${id}::uuid and login_tokens::text like ${`%${verifier}%`}
    `) as unknown as Array<{ n: number }>;
    expect(hit!.n).toBe(0);
    const [row] = await fixture.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row!.challengeHash).toBe(createHash("sha256").update(verifier, "utf8").digest("base64url"));
  }, 30_000);
});
