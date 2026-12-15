import { describe, it, expect } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createApp, apiRoutes, csrfTokenFor, type ApiDeps } from "@trafficflow/api";
import { sessions, devices, refreshTokens } from "@trafficflow/db";
import { loginTokens, authEvents } from "@trafficflow/db/cloud";
import { DESKTOP_APPROVAL_PURPOSE, hashToken, totpNow } from "@trafficflow/services";
import { calendarFeed } from "@trafficflow/services/calendar";
import { makeDeps, seedSession, seedSessionFor, req, FIXED_NOW } from "./helpers.js";

/**
 * SIGNING A DESKTOP IN BY CONFIRMING IN THE BROWSER — every door through the ROUTE.
 *
 * The desktop asks (`POST /auth/desktop-approval`), the signed-in page reads and confirms (the
 * confirm is step-up gated and CSRF-bound), and the desktop polls the claim with the verifier it
 * never let out of its engine. The refusals are asserted as the wire answers them, because the
 * gates that matter here — `public`, `stepUp`, CSRF, the 202 — live in the pipeline, not the
 * service. The concurrent one-use half is `desktop-approval.pg.test.ts` on real Postgres.
 */

const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps): Promise<Response> =>
  app.handle(r, { ...d, session: null, idempotency: null });

const IP = "203.0.113.77";

/** The PKCE pair, spelled with node's crypto so the wire encoding is the thing under test. */
const pkce = (): { verifier: string; challenge: string } => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier, "utf8").digest("base64url") };
};

const code = async (res: Response): Promise<string | undefined> =>
  ((await res.json()) as { error?: { code?: string } }).error?.code;

async function ask(
  deps: ApiDeps, body: Record<string, unknown>, ip = IP,
): Promise<Response> {
  return H(req("POST", "/auth/desktop-approval", {
    headers: { "x-forwarded-for": ip }, body: JSON.stringify(body),
  }), deps);
}

/** A desktop's request, answered: its id and the verifier the "engine" kept. */
async function request(deps: ApiDeps, label = "studio-mac"): Promise<{ id: string; verifier: string }> {
  const { verifier, challenge } = pkce();
  const res = await ask(deps, { challenge, kind: "desktop-linux", label });
  expect(res.status, await res.clone().text()).toBe(200);
  const body = (await res.json()) as { approvalId: string; expiresIn: number };
  expect(body.expiresIn).toBe(300);
  return { id: body.approvalId, verifier };
}

const claim = (deps: ApiDeps, body: Record<string, unknown>, ip = IP): Promise<Response> =>
  H(req("POST", "/auth/desktop-approval/claim", {
    headers: { "x-forwarded-for": ip }, body: JSON.stringify(body),
  }), deps);

const confirm = (deps: ApiDeps, id: string, token: string): Promise<Response> =>
  H(req("POST", `/auth/desktop-approval/${id}/confirm`, { bearer: token, body: "{}" }), deps);

async function signedIn(deps: { db: Parameters<typeof seedSession>[0] }, fresh = true) {
  return seedSession(deps.db, { now: FIXED_NOW, lastTwofaAt: fresh ? FIXED_NOW : null });
}

describe("the desktop asks — public, bounded, and nothing it stores identifies a host", () => {
  it("writes ONE unbound row with the challenge, the label, the platform and an IP CLASS", async () => {
    const { db, deps } = await makeDeps();
    const { verifier, challenge } = pkce();
    const res = await ask(deps, { challenge, kind: "desktop-linux", label: "  studio\u202e-mac\n" });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([]);
    const { approvalId } = (await res.json()) as { approvalId: string };
    const rows = await db.select().from(loginTokens);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.id).toBe(approvalId);
    expect(row.purpose).toBe(DESKTOP_APPROVAL_PURPOSE);
    expect(row.userId).toBeNull();
    expect(row.approvedAt).toBeNull();
    expect(row.challengeHash).toBe(challenge);
    expect(row.label).toBe("studio-mac");
    expect(row.platform).toBe("Linux");
    expect(row.ipClass).toBe("203.0.x.x");
    expect(row.oauthMeta).toEqual({ networkKey: expect.stringMatching(/^[0-9a-f]{32}$/) });
    // The verifier and the full address are nowhere at rest.
    expect(JSON.stringify(rows)).not.toContain(verifier);
    expect(JSON.stringify(rows)).not.toContain(IP);
  });

  it("refuses a missing or malformed challenge, and an unknown kind, before any row", async () => {
    const { db, deps } = await makeDeps();
    expect(await code(await ask(deps, {}))).toBe("invalid_challenge");
    expect(await code(await ask(deps, { challenge: "short" }))).toBe("invalid_challenge");
    expect(await code(await ask(deps, { challenge: pkce().challenge, kind: "web" }))).toBe("validation_failed");
    expect(await db.select().from(loginTokens)).toHaveLength(0);
  });

  it("the eleventh request from one connection in the window is a 429", async () => {
    const { deps } = await makeDeps();
    for (let i = 0; i < 10; i++) expect((await ask(deps, { challenge: pkce().challenge })).status).toBe(200);
    const eleventh = await ask(deps, { challenge: pkce().challenge });
    expect(eleventh.status).toBe(429);
    expect((await ask(deps, { challenge: pkce().challenge }, "198.51.100.1")).status).toBe(200);
  });
});

describe("the page reads what it is about to confirm", () => {
  it("needs a session, and answers the facts without an address", async () => {
    const { db, deps } = await makeDeps();
    const { id } = await request(deps);
    expect((await H(req("GET", `/auth/desktop-approval/${id}`), deps)).status).toBe(401);
    const me = await signedIn({ db });
    const res = await H(req("GET", `/auth/desktop-approval/${id}`, { bearer: me.token }), deps);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      label: "studio-mac", platform: "Linux", ipClass: "203.0.x.x", network: "unknown",
      requestedAt: FIXED_NOW.toISOString(), expiresIn: 300, approved: false,
    });
    expect(JSON.stringify(body)).not.toContain(IP);
  });

  it("says in one word whether the computer asked from this browser's address", async () => {
    const { db, deps } = await makeDeps();
    const { id } = await request(deps);
    const me = await signedIn({ db });
    const readFrom = async (ip: string): Promise<Record<string, unknown>> => {
      const res = await H(req("GET", `/auth/desktop-approval/${id}`, {
        bearer: me.token, headers: { "x-forwarded-for": ip },
      }), deps);
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };
    const elsewhere = await readFrom("198.51.100.9");
    expect(elsewhere.network).toBe("different");
    expect(JSON.stringify(elsewhere)).not.toContain("198.51");
    expect((await readFrom("203.0.5.6")).network).toBe("different");
    // A browser on the other address family never reads as the request's network, nor as unknown.
    expect((await readFrom("2001:db8:aa::1")).network).toBe("different");
    expect((await readFrom(IP)).network).toBe("same");
  });

  it("a computer that asked over IPv6 reads as a different network from an IPv4 browser", async () => {
    const { db, deps } = await makeDeps();
    const asked = await ask(deps, { challenge: pkce().challenge, kind: "desktop-linux", label: "studio-mac" }, "2001:db8:aa:1::5");
    const { approvalId } = (await asked.json()) as { approvalId: string };
    const me = await signedIn({ db });
    const readFrom = async (ip: string) => ((await (await H(req("GET", `/auth/desktop-approval/${approvalId}`, {
      bearer: me.token, headers: { "x-forwarded-for": ip },
    }), deps)).json()) as { network: string }).network;
    expect(await readFrom(IP)).toBe("different");
    expect(await readFrom("2001:db8:aa:2::5"), "another /64 under the same /48").toBe("different");
    expect(await readFrom("2001:db8:aa:1::9"), "CONTROL: the request's own /64").toBe("same");
  });

  it("TTL at read: past five minutes the page says it expired", async () => {
    const { db, deps, clock } = await makeDeps();
    const { id } = await request(deps);
    const me = await signedIn({ db });
    clock.advance(5 * 60_000);
    const res = await H(req("GET", `/auth/desktop-approval/${id}`, { bearer: me.token }), deps);
    expect(res.status).toBe(410);
    expect(await code(res)).toBe("approval_expired");
  });
});

describe("the confirm is ONE press, step-up gated, CSRF-bound, own account only", () => {
  it("requires a new managed desktop to verify its own factor after a link claim", async () => {
    const { db, deps, clock } = await makeDeps();
    const hosted = { ...deps, hello: { ...deps.hello!, flavor: "managed" as const } };
    const me = await signedIn({ db });
    const enrolled = await H(req("POST", "/auth/2fa/totp/enroll", { bearer: me.token }), hosted);
    expect(enrolled.status).toBe(200);
    const { secret } = await enrolled.json();
    const factor = (path: string, bearer: string) => H(req("POST", path, {
      bearer, body: JSON.stringify({ code: totpNow(secret, clock.now()) }),
    }), hosted);
    expect((await factor("/auth/2fa/totp/activate", me.token)).status).toBe(200);
    const link = (bearer: string) => H(req("POST", "/auth/desktop-link", { bearer, body: "{}" }), hosted);
    const minted = await link(me.token);
    expect(minted.status).toBe(200);
    const claimed = await H(req("POST", "/auth/desktop-claim", {
      body: JSON.stringify({ code: (await minted.json()).code, kind: "desktop-linux" }),
    }), hosted);
    expect(claimed.status).toBe(200);
    const desktop = (await claimed.json()).tokens.accessToken;
    const protectedAction = await link(desktop);
    expect(protectedAction.status).toBe(403);
    expect(await code(protectedAction)).toBe("step_up_required");
    clock.advance(30_000);
    expect((await factor("/auth/step-up/totp", desktop)).status).toBe(200);
    expect((await link(desktop)).status).toBe(200);
  });

  it.each(["desktop-linux", "mobile-ios"])("allows a managed %s without code support after a browser confirmation", async (kind) => {
    const { db, deps } = await makeDeps();
    const hosted = { ...deps, hello: { ...deps.hello!, flavor: "managed" as const } };
    const me = await signedIn({ db });
    for (const ip of [IP, ["2001", "db8", "", "1"].join(":")]) {
      const { challenge, verifier } = pkce();
      const { approvalId, deviceCode } = await (await ask(hosted, { kind, challenge })).json();
      const path = `/auth/desktop-approval/${approvalId}`;
      const headers = { "x-forwarded-for": ip };
      const press = () => H(req("POST", path + "/confirm", { bearer: me.token, headers, body: "{}" }), hosted);
      const facts = await (await H(req("GET", path, { bearer: me.token, headers }), hosted)).json();
      const body = { approvalId, kind, verifier };
      expect((await claim(hosted, body)).status).toBe(202);
      expect((await press()).status).toBe(200);
      expect(deviceCode === undefined).toBe(true);
      expect(facts).toMatchObject({ network: ip === IP ? "same" : "different", legacyApproval: true });
      expect(facts.codeRequired).toBeUndefined();
      expect(facts.browserCodeAvailable).toBeUndefined();
      expect((await claim(hosted, { ...body, verifier: pkce().verifier })).ok).toBe(false);
      expect((await claim(hosted, body)).status).toBe(200);
      expect((await claim(hosted, body)).status).toBe(410);
    }
  });

  it("refuses an invalid approval capability and cannot downgrade a request at confirmation", async () => {
    const { db, deps } = await makeDeps();
    const hosted = { ...deps, hello: { ...deps.hello!, flavor: "managed" as const } };
    const me = await signedIn({ db });
    const { challenge } = pkce();
    const start = (approvalCodes: unknown) => ask(hosted, { challenge, kind: "desktop-linux", approvalCodes });
    for (const value of [null, false, "true"]) expect((await start(value)).status).toBe(400);
    const { approvalId } = await (await start(true)).json();
    const res = await H(req("POST", `/auth/desktop-approval/${approvalId}/confirm`, {
      bearer: me.token, headers: { "x-forwarded-for": IP }, body: JSON.stringify({ legacyApproval: true }),
    }), hosted);
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("approval_code");
  });

  it("refuses a cross-network binding without device proof and limits mistakes", async () => {
    const { db, deps } = await makeDeps();
    const hosted = { ...deps, hello: { ...deps.hello!, flavor: "managed" as const } };
    const browser = await signedIn({ db });
    const { challenge } = pkce();
    const { approvalId, deviceCode } = await (await ask(hosted, { challenge, kind: "desktop-linux", approvalCodes: true })).json();
    const press = (bindingCode?: string) => H(req("POST", `/auth/desktop-approval/${approvalId}/confirm`, {
      bearer: browser.token, headers: { "x-forwarded-for": ["2001", "db8", "", "1"].join(":") },
      body: JSON.stringify({ requestBrowserCode: true, bindingCode }),
    }), hosted);
    expect((await press()).status).toBe(403);
    const wrong = String((Number(deviceCode) + 1) % 1_000_000).padStart(6, "0");
    for (let i = 0; i < 5; i++) expect((await press(wrong)).status).toBe(403);
    expect((await press(deviceCode)).status).toBe(410);
    const [row] = await db.select().from(loginTokens).where(eq(loginTokens.id, approvalId));
    expect(row!.userId).toBeNull();
    expect(row!.approvedAt).toBeNull();
  });

  it.each(["desktop-linux", "mobile-ios"])("requires the browser code and original verifier across networks on %s", async (kind) => {
    const { db, deps } = await makeDeps();
    const hosted = { ...deps, hello: { ...deps.hello!, flavor: "managed" as const } };
    const me = await signedIn({ db });
    const { challenge, verifier } = pkce();
    const start = async () => (await ask(hosted, { kind, challenge, approvalCodes: true })).json();
    const headers = { "x-forwarded-for": ["2001", "db8", "", "1"].join(":") };
    const press = (id: string, extra = {}) => H(req("POST", `/auth/desktop-approval/${id}/confirm`, {
      bearer: me.token, headers, body: JSON.stringify({ requestBrowserCode: true, ...extra }),
    }), hosted);
    const { approvalId, deviceCode } = await start();
    const read = async () => (await H(req("GET", `/auth/desktop-approval/${approvalId}`, {
      bearer: me.token, headers,
    }), hosted)).json();
    expect((await read()).browserCodeAvailable).toBe(true);
    expect((await press(approvalId, { deviceCode })).status).toBe(403);
    const approved = await press(approvalId, { bindingCode: deviceCode });
    expect(approved.status).toBe(200);
    const { browserCode } = await approved.json();
    expect(typeof browserCode === "string" && /^\d{6}$/.test(browserCode) && browserCode !== deviceCode).toBe(true);
    for (const flag of ["0", "true", "11"]) {
      const response = await H(req("GET", `/auth/desktop-approval/${approvalId}?recover=${flag}`, {
        bearer: me.token, headers,
      }), hosted);
      expect(response.status).toBe(200);
      expect((await response.json()).browserCode).toBeUndefined();
    }
    expect((await read()).browserCode).toBeUndefined();
    expect((await (await press(approvalId)).json()).browserCode).toBeUndefined();
    const other = await seedSessionFor(db, { accountId: me.accountId, userId: me.userId, now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
    const recover = async (bearer: string) => H(req("GET", `/auth/desktop-approval/${approvalId}?recover=1`, {
      bearer, headers,
    }), hosted);
    expect((await (await recover(other.token)).json()).browserCode).toBeUndefined();
    expect((await (await recover(me.token)).json()).browserCode === browserCode).toBe(true);
    const body = { approvalId, verifier, kind };
    const waiting = await claim(hosted, body);
    expect(waiting.status).toBe(202);
    expect(await waiting.json()).toEqual({ status: "pending", retryAfterMs: expect.any(Number), browserCodeRequired: true });
    expect((await claim(hosted, { ...body, browserCode: deviceCode })).status).toBe(202);
    expect((await claim(hosted, { ...body, browserCode, verifier: pkce().verifier })).ok).toBe(false);
    expect((await claim(hosted, { ...body, browserCode })).status).toBe(200);
    expect((await claim(hosted, { ...body, browserCode })).status).toBe(410);

    expect((await recover(me.token)).status).toBe(410);
    const second = await start();
    const issued = await (await press(second.approvalId, { bindingCode: second.deviceCode })).json();
    const retry = { ...body, approvalId: second.approvalId };
    for (let i = 0; i < 5; i++) {
      expect((await claim(hosted, { ...retry, browserCode: second.deviceCode })).status).toBe(i === 4 ? 410 : 202);
    }
    expect((await claim(hosted, { ...retry, browserCode: issued.browserCode })).status).toBe(410);
  });

  it.each(["desktop-linux", "mobile-ios"])("requires device proof on a managed %s even on shared networks", async (kind) => {
    const { db, deps } = await makeDeps();
    const hosted = { ...deps, hello: { ...deps.hello!, flavor: "managed" as const } };
    const me = await signedIn({ db });
    const { challenge, verifier } = pkce();
    const network = (unit: number, host: number) => ["2001", "db8", 0, unit, "", host].join(":");
    const start = async () => (await ask(hosted, { kind, challenge, approvalCodes: true }, network(1, 1))).json();
    const press = (id: string, ip: string, deviceCode?: string) => H(req("POST", `/auth/desktop-approval/${id}/confirm`, {
      bearer: me.token, headers: { "x-forwarded-for": ip }, body: JSON.stringify({ deviceCode }),
    }), hosted);
    expect((await ask(hosted, { kind, challenge, approvalCodes: true }, "")).status).toBe(403);
    const { approvalId, deviceCode } = await start();
    expect(typeof deviceCode === "string" && /^\d{6}$/.test(deviceCode)).toBe(true);
    expect((await press(approvalId, "", deviceCode)).status).toBe(403);
    expect((await press(approvalId, network(1, 2))).status).toBe(403);
    expect((await press(approvalId, network(2, 1))).status).toBe(403);
    for (const remote of [network(2, 1), IP]) {
      const refused = await press(approvalId, remote, deviceCode);
      expect(refused.status).toBe(403);
      expect(await code(refused)).toBe("approval_network");
      expect((await claim(hosted, { approvalId, verifier, kind })).status).toBe(202);
    }
    expect((await press(approvalId, network(1, 1), deviceCode)).status).toBe(200);
    const claimed = await claim(hosted, { approvalId, verifier, kind });
    expect(claimed.status).toBe(200);
    const { tokens } = await claimed.json();
    const step = await H(req("POST", "/auth/desktop-link", { bearer: tokens.accessToken, body: "{}" }), hosted);
    expect(step.status).toBe(403);
    expect(await code(step)).toBe("step_up_required");
    const own = await start();
    expect((await press(own.approvalId, network(1, 2), own.deviceCode)).status).toBe(200);
    const limited = await start();
    const wrong = String((Number(limited.deviceCode) + 1) % 1_000_000).padStart(6, "0");
    for (let i = 0; i < 5; i++) expect((await press(limited.approvalId, network(1, 2), wrong)).status).toBe(403);
    expect((await press(limited.approvalId, network(1, 2), limited.deviceCode)).status).toBe(410);
  });

  it.each(["desktop-linux", "mobile-ios"])("only confirms %s on the requesting network", async (kind) => {
    const { db, deps } = await makeDeps();
    const me = await signedIn({ db });
    const { challenge, verifier } = pkce();
    const { approvalId } = await (await ask(deps, { kind, challenge })).json() as { approvalId: string };
    const press = (ip: string) => H(req("POST", `/auth/desktop-approval/${approvalId}/confirm`, {
      bearer: me.token, headers: { "x-forwarded-for": ip }, body: "{}",
    }), deps);
    const different = IP.split(".").map((part, index) => index === 3 ? String(Number(part) ^ 1) : part).join(".");
    const refusal = await press(different);
    expect(refusal.status).toBe(403);
    expect(await code(refusal)).toBe("approval_network");
    expect((await claim(deps, { approvalId, verifier, kind })).status).toBe(202);
    expect((await press(IP)).status).toBe(200);
  });

  it("a stale factor is 403 step_up_required and the row is untouched; a fresh one binds it", async () => {
    const { db, deps } = await makeDeps();
    const { id } = await request(deps);
    const stale = await signedIn({ db }, false);
    const refused = await confirm(deps, id, stale.token);
    expect(refused.status).toBe(403);
    expect(await code(refused)).toBe("step_up_required");
    let [row] = await db.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row!.userId).toBeNull();
    expect(row!.approvedAt).toBeNull();

    const me = await signedIn({ db });
    const ok = await confirm(deps, id, me.token);
    expect(ok.status).toBe(200);
    expect(ok.headers.getSetCookie()).toEqual([]);
    [row] = await db.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row!.userId).toBe(me.userId);
    expect(row!.approvedAt?.toISOString()).toBe(FIXED_NOW.toISOString());
    expect(row!.oauthMeta, "the confirm replaces the request's key").not.toHaveProperty("networkKey");
    const events = await db.select().from(authEvents).where(eq(authEvents.userId, me.userId));
    expect(events.map((e) => e.event)).toContain("desktop_approval_confirmed");
    // A second press is the same answer, not a refusal.
    expect((await confirm(deps, id, me.token)).status).toBe(200);
  });

  it("a cookie session without the CSRF token is refused; with it the press lands", async () => {
    const { db, deps } = await makeDeps();
    const { id } = await request(deps);
    const me = await signedIn({ db });
    const bare = await H(req("POST", `/auth/desktop-approval/${id}/confirm`, {
      cookie: `__Host-tf_session=${me.token}`, body: "{}",
    }), deps);
    expect(bare.status).toBe(403);
    const csrf = csrfTokenFor(me.token);
    const good = await H(req("POST", `/auth/desktop-approval/${id}/confirm`, {
      cookie: `__Host-tf_session=${me.token}; __Host-tf_csrf=${csrf}`, headers: { "x-csrf-token": csrf }, body: "{}",
    }), deps);
    expect(good.status, await good.clone().text()).toBe(200);
  });

  it("another account reads, confirms and denies a 404 once the request is bound", async () => {
    const { db, deps } = await makeDeps();
    const { id } = await request(deps);
    const me = await signedIn({ db });
    const them = await signedIn({ db });
    expect((await confirm(deps, id, me.token)).status).toBe(200);
    expect((await H(req("GET", `/auth/desktop-approval/${id}`, { bearer: them.token }), deps)).status).toBe(404);
    expect((await confirm(deps, id, them.token)).status).toBe(404);
    const deny = await H(req("POST", `/auth/desktop-approval/${id}/deny`, { bearer: them.token, body: "{}" }), deps);
    expect(deny.status).toBe(404);
    const [row] = await db.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row!.userId).toBe(me.userId);
    expect(row!.revokedAt).toBeNull();
  });

  it("an unknown request is a 404, never a 500", async () => {
    const { db, deps } = await makeDeps();
    const me = await signedIn({ db });
    expect((await confirm(deps, randomUUID(), me.token)).status).toBe(404);
  });
});

describe("the desktop's claim: pending, then the pair ONCE, and every refusal by name", () => {
  it("pending answers 202 with the cadence and costs no slot; the confirm makes it 200 once", async () => {
    const { db, deps } = await makeDeps();
    const { id, verifier } = await request(deps);
    for (let i = 0; i < 12; i++) {
      const res = await claim(deps, { approvalId: id, verifier, kind: "desktop-linux" });
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ status: "pending", retryAfterMs: 2000 });
    }
    const me = await signedIn({ db });
    expect((await confirm(deps, id, me.token)).status).toBe(200);

    const res = await claim(deps, { approvalId: id, verifier, kind: "desktop-linux" });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([]);
    const body = (await res.json()) as { tokens: { accessToken: string; refreshToken: string } };
    expect(Object.keys(body)).toEqual(["tokens"]);

    // A NAMED native device, a 400-day family, the factor stamp the confirm carried.
    const devs = await db.select().from(devices).where(eq(devices.userId, me.userId));
    expect(devs.map((d) => [d.kind, d.label])).toEqual([["desktop-linux", "studio-mac"]]);
    const minted = (await db.select().from(sessions).where(eq(sessions.userId, me.userId)))
      .filter((s) => s.deviceId === devs[0]!.id);
    expect(minted).toHaveLength(1);
    expect(minted[0]!.lastTwofaAt?.toISOString()).toBe(FIXED_NOW.toISOString());
    const [rt] = await db.select().from(refreshTokens).where(eq(refreshTokens.sessionId, minted[0]!.id));
    expect(rt!.expiresAt.getTime() - FIXED_NOW.getTime()).toBe(400 * 24 * 60 * 60_000);

    const again = await claim(deps, { approvalId: id, verifier, kind: "desktop-linux" });
    expect(again.status).toBe(410);
    expect(await code(again)).toBe("approval_used");
  });

  it("a denied request answers approval_denied", async () => {
    const { db, deps } = await makeDeps();
    const { id, verifier } = await request(deps);
    const me = await signedIn({ db });
    const deny = await H(req("POST", `/auth/desktop-approval/${id}/deny`, { bearer: me.token, body: "{}" }), deps);
    expect(deny.status).toBe(200);
    const res = await claim(deps, { approvalId: id, verifier });
    expect(res.status).toBe(410);
    expect(await code(res)).toBe("approval_denied");
    const events = await db.select().from(authEvents).where(eq(authEvents.userId, me.userId));
    expect(events.map((e) => e.event)).toContain("desktop_approval_denied");
  });

  it("TTL at claim: an approved request claimed after five minutes is approval_expired", async () => {
    const { db, deps, clock } = await makeDeps();
    const { id, verifier } = await request(deps);
    const me = await signedIn({ db });
    expect((await confirm(deps, id, me.token)).status).toBe(200);
    clock.advance(5 * 60_000);
    const res = await claim(deps, { approvalId: id, verifier });
    expect(res.status).toBe(410);
    expect(await code(res)).toBe("approval_expired");
    expect(await db.select().from(devices).where(eq(devices.userId, me.userId))).toHaveLength(0);
  });

  it("five wrong verifiers kill the row, audited once; the sixth — even the right one — is 410", async () => {
    const { db, deps } = await makeDeps();
    const { id, verifier } = await request(deps);
    const me = await signedIn({ db });
    expect((await confirm(deps, id, me.token)).status).toBe(200);
    for (let i = 0; i < 5; i++) {
      const res = await claim(deps, { approvalId: id, verifier: pkce().verifier }, `198.51.100.${i + 10}`);
      expect(res.status).toBe(400);
      expect(await code(res)).toBe("invalid_approval");
    }
    const [row] = await db.select().from(loginTokens).where(eq(loginTokens.id, id));
    expect(row!.attempts).toBe(5);
    expect(row!.revokedAt).not.toBeNull();
    const refused = (await db.select().from(authEvents).where(eq(authEvents.userId, me.userId)))
      .filter((e) => e.event === "desktop_approval_refused");
    expect(refused).toHaveLength(1);
    const sixth = await claim(deps, { approvalId: id, verifier });
    expect(sixth.status).toBe(410);
    expect(await code(sixth)).toBe("approval_expired");
  });

  it("a claim carrying the previous claim's digest ends that desktop's family", async () => {
    const { db, deps } = await makeDeps();
    const me = await signedIn({ db });
    const claimed = async (extra: Record<string, unknown> = {}): Promise<string> => {
      const { id, verifier } = await request(deps);
      expect((await confirm(deps, id, me.token)).status).toBe(200);
      const res = await claim(deps, { approvalId: id, verifier, kind: "desktop-linux", ...extra });
      expect(res.status, await res.clone().text()).toBe(200);
      return ((await res.json()) as { tokens: { refreshToken: string } }).tokens.refreshToken;
    };
    const first = await claimed();
    await claimed({ previousSession: hashToken(first) });
    const late = await H(req("POST", "/auth/refresh", { body: JSON.stringify({ refreshToken: first }) }), deps);
    expect(late.status, "the install's previous family still renews").toBe(401);
  });

  it("an unknown request and a wrong verifier cost slots: the eleventh from one connection is 429", async () => {
    const { deps } = await makeDeps();
    for (let i = 0; i < 10; i++) {
      const res = await claim(deps, { approvalId: randomUUID(), verifier: "x" });
      expect(res.status).toBe(410);
    }
    expect((await claim(deps, { approvalId: randomUUID(), verifier: "x" })).status).toBe(429);
  });
});

describe("a desktop signed in from the browser keeps the browser's factor time", () => {
  /**
   * The approval's claim stamped its session with the confirm's own time, so a desktop signed in
   * this way could confirm the next request inside a fresh window, and step-up never aged out on one
   * factor. It now inherits the confirming session's factor time, as a desktop link's claim does.
   * `POST /pair` is the step-up door the chain reaches.
   */
  it("a link, then a chain of approvals, keeps the first factor's time; past its window the last desktop cannot pair", async () => {
    const { db, deps, clock } = await makeDeps();
    const stampOf = async (accessToken: string): Promise<string | undefined> =>
      (await db.select({ at: sessions.lastTwofaAt }).from(sessions)
        .where(eq(sessions.accessTokenHash, hashToken(accessToken))))[0]?.at?.toISOString();
    const tokensOf = async (res: Response): Promise<string> => {
      expect(res.status, await res.clone().text()).toBe(200);
      return ((await res.json()) as { tokens: { accessToken: string } }).tokens.accessToken;
    };
    const linkHop = async (bearer: string): Promise<string> => {
      const minted = await H(req("POST", "/auth/desktop-link", { bearer, body: "{}" }), deps);
      expect(minted.status, await minted.clone().text()).toBe(200);
      const { code: linkCode } = (await minted.json()) as { code: string };
      return tokensOf(await H(req("POST", "/auth/desktop-claim", {
        headers: { "x-forwarded-for": IP }, body: JSON.stringify({ code: linkCode }),
      }), deps));
    };
    const approvalHop = async (bearer: string): Promise<string> => {
      const { id, verifier } = await request(deps);
      expect((await confirm(deps, id, bearer)).status).toBe(200);
      return tokensOf(await claim(deps, { approvalId: id, verifier, kind: "desktop-linux" }));
    };
    const pairFrom = (bearer: string): Promise<Response> => H(req("POST", "/pair", {
      bearer, body: JSON.stringify({ grant: "device-pair", label: "Phone" }),
    }), deps);
    const t0 = FIXED_NOW;
    const web = await signedIn({ db });

    clock.advance(60_000);
    const linked = await linkHop(web.token);
    clock.advance(60_000);
    const a = await approvalHop(linked);
    expect(await stampOf(a), "the claim stamped the confirm's time").toBe(t0.toISOString());
    clock.advance(2 * 60_000);
    const b = await approvalHop(a);
    expect(await stampOf(b)).toBe(t0.toISOString());

    clock.advance(60_000 + 1_000); // one second past the window opened by the factor at t0
    const refused = await pairFrom(b);
    expect(refused.status).toBe(403);
    expect(await code(refused)).toBe("step_up_required");

    // The control: a factor asserted now, approved and claimed inside its window, pairs.
    const fresh = await seedSession(db, { now: clock.now(), lastTwofaAt: clock.now() });
    expect((await pairFrom(await approvalHop(fresh.token))).status).toBe(200);
  });
});

describe("a phone signs in through the same approval", () => {
  it("asks as a phone, the page reads its platform, and the claim makes the phone's device row", async () => {
    const { db, deps } = await makeDeps();
    const { verifier, challenge } = pkce();
    const asked = await ask(deps, { challenge, kind: "mobile-ios", label: "iPhone" });
    expect(asked.status, await asked.clone().text()).toBe(200);
    const { approvalId: id } = (await asked.json()) as { approvalId: string };
    const me = await signedIn({ db });
    const read = (await (await H(req("GET", `/auth/desktop-approval/${id}`, { bearer: me.token }), deps)).json()) as {
      label: string; platform: string;
    };
    expect([read.label, read.platform]).toEqual(["iPhone", "iOS"]);
    expect((await confirm(deps, id, me.token)).status).toBe(200);
    const res = await claim(deps, { approvalId: id, verifier, kind: "mobile-ios" });
    expect(res.status, await res.clone().text()).toBe(200);
    const devs = await db.select().from(devices).where(eq(devices.userId, me.userId));
    expect(devs.map((d) => [d.kind, d.label])).toEqual([["mobile-ios", "iPhone"]]);
  });

  it("a phone's request is claimed only as the platform the page showed", async () => {
    const { db, deps } = await makeDeps();
    const { verifier, challenge } = pkce();
    const asked = await ask(deps, { challenge, kind: "mobile-android", label: "Android" });
    const { approvalId: id } = (await asked.json()) as { approvalId: string };
    const me = await signedIn({ db });
    expect((await confirm(deps, id, me.token)).status).toBe(200);
    for (const kind of ["mobile-ios", "desktop-linux"]) {
      const wrong = await claim(deps, { approvalId: id, verifier, kind });
      expect(await code(wrong)).toBe("invalid_approval");
    }
    expect(await db.select().from(devices).where(eq(devices.userId, me.userId))).toHaveLength(0);
    expect((await claim(deps, { approvalId: id, verifier, kind: "mobile-android" })).status).toBe(200);
  });

  it("keeps a calendar phone approval scoped to calendar through confirmation and refresh", async () => {
    const { db, deps: base } = await makeDeps();
    const deps = { ...base, services: { ...base.services, calendar: calendarFeed } };
    const { verifier, challenge } = pkce();
    const kind = "mobile-ios";
    const asked = await ask(deps, { challenge, kind, scope: "calendar" });
    expect(asked.status).toBe(200);
    const { approvalId } = await asked.json();
    const me = await signedIn({ db });
    expect((await confirm(deps, approvalId, me.token)).status).toBe(200);
    // Claim only presents the verifier and kind. The scope is the one the browser approved.
    const claimed = await claim(deps, { approvalId, verifier, kind });
    expect(claimed.status).toBe(200);
    expect(claimed.headers.getSetCookie()).toEqual([]);
    const { scope, tokens } = await claimed.json();
    expect(scope).toBe("calendar");
    expect(tokens.accessToken.startsWith("cal.")).toBe(true);
    expect(tokens.refreshToken.startsWith("cal.")).toBe(true);
    expect((await H(req("GET", "/mailboxes", { bearer: tokens.accessToken }), deps)).status).toBe(403);

    const renewed = await H(req("POST", "/auth/refresh", { body: JSON.stringify({ refreshToken: tokens.refreshToken }) }), deps);
    expect(renewed.status).toBe(200);
    const refreshed = (await renewed.json()).tokens;
    expect(refreshed.accessToken.startsWith("cal.")).toBe(true);
    expect(refreshed.refreshToken.startsWith("cal.")).toBe(true);
    expect((await H(req("GET", "/mailboxes", { bearer: refreshed.accessToken }), deps)).status).toBe(403);
  });

  it("refuses a calendar phone approval when the server has no calendar service", async () => {
    const { db, deps } = await makeDeps();
    expect((await ask(deps, { challenge: pkce().challenge, kind: "mobile-ios", scope: "calendar" })).status).toBe(404);
    expect(await db.select().from(loginTokens)).toHaveLength(0);
  });

  it("a desktop's request is never claimed as a phone", async () => {
    const { db, deps } = await makeDeps();
    const { id, verifier } = await request(deps);
    const me = await signedIn({ db });
    expect((await confirm(deps, id, me.token)).status).toBe(200);
    expect(await code(await claim(deps, { approvalId: id, verifier, kind: "mobile-ios" }))).toBe("invalid_approval");
  });
});
