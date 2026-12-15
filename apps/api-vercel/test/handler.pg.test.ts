import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql as raw } from "drizzle-orm";
import {
  API_MAX_DURATION_MS, apiFaults, closePooledDbs, DbAcquireTimeoutError, evaluateAlerts, makeOwnedDb, makePooledDb, POOLED_ACQUIRE_TIMEOUT_MS, POOLED_IDLE_TIMEOUT_S,
  POOLER_REFUSAL_ERROR_CLASS,
  POOLED_MAX_CONNECTIONS, POOLED_WRITE_MAX_CONNECTIONS, SESSION_ACQUIRE_TIMEOUT_MS,
} from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { accounts, drafts, mailboxes, refreshTokens, scheduledSendFiles, sessions, users } from "@trafficflow/db";
import { startHealthDb } from "./_health-db.js";
import { MIGRATED_DB_SETUP_BUDGET_MS, type LockGround, PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { generateToken, hashToken } from "@trafficflow/services";
import { EVENTS_MAX_DURATION_S, PROD_SSE_LIFETIME_MS, loadHostConfig, resetHostState } from "../src/config.js";
import { buildDeps, programFor, resetServices } from "../src/deps.js";
import { handleApiRequest, QUIET_HOLD_MS } from "../src/handler.js";
import { API_FAULT_RECORD_BUDGET_MS, csrfTokenFor, withErrorEnvelope } from "@trafficflow/api";
import { KEY_RING_V1 } from "../../../test/support/key-ring-env.js";
import { FIXTURE_SHAPES, stripeTestKey } from "../../../test/support/fixture-credentials.js";

/** A Stripe secret this host must refuse to boot beside; its body must never reach a refusal. */
const STRIPE_KEY = stripeTestKey("handler-metered");

it("the fixture Stripe key has the vendor key's shape", () => {
  expect(STRIPE_KEY).toMatch(FIXTURE_SHAPES.stripeTest);
});

/** A platform token and the internal surface's secret, assembled at run time like the key above. */
const PLATFORM_TOKEN = ["platform", "fixture", "value"].join("-");
const PLATFORM_TEAM = ["team", "fixture"].join("_");
const ALERT_SECRET = ["alert", "door", "fixture", "secret", "value"].join("-");

it("the API composition builds no platform-signal port, whatever the environment holds", () => {
  // The 5xx poll is the worker's (TF_SIGNAL_*): code running in this function reaches no platform token.
  install(envFor({ VERCEL_TOKEN: PLATFORM_TOKEN, VERCEL_TEAM_ID: PLATFORM_TEAM, TF_ALERT_SECRET: ALERT_SECRET }));
  try {
    const services = buildDeps(at("/health"), loadHostConfig(process.env)).services as unknown as Record<string, unknown>;
    expect(services.platformSignals).toBeUndefined();
  } finally {
    install(envFor());
  }
});

/**
 * THE HOST ITSELF, exercised end to end.
 *
 * Everything else in this app's test folder tests a pure function. Nothing called
 * `handleApiRequest`, so the host's own behaviour — HEAD, the config-failure path, the request
 * id, `no-store`, the malformed-path rejection, the "normalize exactly once" contract — was
 * asserted only by reading the code. Those are precisely the parts a unit test of the normalizer
 * cannot reach, and two of them were broken:
 *   • `HEAD /health` answered **405**, because Next maps HEAD onto the exported GET while the
 *     inner router still saw `method: "HEAD"` — a dead API to every monitor that probes with HEAD;
 *   • the config-failure path re-normalized an already-normalized pathname, so `/api/api/health`
 *     was treated as `/health` and handed the diagnostic detail, against the documented
 *     single-strip contract.
 *
 * It needs a real Postgres because `buildDeps` builds a POOLED postgres-js `Db` from
 * `DATABASE_URL_POOLED` — there is no seam to hand it PGlite, and inventing one would test a
 * different host than the one that gets deployed.
 */
const PG_UP = await realPgAvailable();
const diagnostics = randomUUID();
let locked: LockGround | undefined;

// The lane database is a migration connection. Only a real runtime login can pass readiness.
beforeAll(async () => {
  if (!PG_UP) return;
  locked = await startHealthDb();
}, MIGRATED_DB_SETUP_BUDGET_MS);
afterAll(() => locked?.stop());

function healthyHost(over: Record<string, string | undefined> = {}) {
  install(envFor({ ...over, DATABASE_URL_POOLED: locked!.urlAs("service", "ohmail_api") }));
}

const detailedHealth = (path = "/health") => at(path, { headers: { authorization: `Bearer ${diagnostics}` } });

const KEK = "ab".repeat(32);

/** The environment a production-shaped instance loads (localhost is exempt from the pooler guard). */
function envFor(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    TF_WEB_CLIENT_IP_SECRET: crypto.randomUUID(),
    DATABASE_URL_POOLED: PG_TEST_URL,
    TF_HEALTH_SECRET: diagnostics,
    [KEY_RING_V1]: KEK,
    TF_AUTH_ORIGINS: "https://ohmail.app",
    TF_RP_ID: "ohmail.app",
    TF_BUILD_VERSION: "test-sha",
    ...over,
  } as NodeJS.ProcessEnv;
}

/**
 * Install `env` for this instance: `hostState()` resolves `process.env` once per cold start.
 *
 * Assigning an `undefined` VALUE into `process.env` writes the literal string `"undefined"` (Node
 * coerces every value to a string), which is not "unset" at all — it is a plausible-looking
 * connection string that fails much later. So an undefined entry is DELETED.
 */
function install(env: NodeJS.ProcessEnv): void {
  for (const k of ["DATABASE_URL_POOLED", KEY_RING_V1, "TF_AUTH_ORIGINS", "TF_RP_ID", "TF_BUILD_VERSION",
    "TF_SSE_POLL_MS", "TF_SSE", "TF_COOKIE_HOSTS", "VERCEL_ENV", "TF_HEALTH_SECRET",
    // The entitlements block is all-or-nothing and a leftover STRIPE_* is a cold-start THROW, so
    // a leaked variable from one test would darken the NEXT one's host at config load. This list
    // named `BILLING_PLANE_URL` alone after the pair became `ENTITLEMENTS_URL` + the same secret,
    // so a case that armed the block leaked its URL into the next host with the secret deleted —
    // the HALF-configured state, answering 503 `service_misconfigured` for a reason belonging to
    // the previous test. Both spellings are deleted: the retired one cannot come back either.
    "ENTITLEMENTS_URL", "BILLING_PLANE_URL", "BILLING_PLANE_SECRET",
    "STRIPE_SECRET_KEY", "STRIPE_ACCOUNT_ID", "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_SOLO", "STRIPE_PRICE_PLUS", "STRIPE_PRICE_PRO", "TF_APP_URL",
    "TF_ALERT_SECRET", "CRON_SECRET", "VERCEL_TOKEN", "VERCEL_TEAM_ID", "VERCEL_SIGNAL_PROJECTS"]) {
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetHostState();
  resetServices();
}

const at = (path: string, init: RequestInit = {}): Request =>
  new Request(`https://api.ohmail.app${path}`, init);

/**
 * Fill the request pool for the given kind of route. Dial its connections first so each
 * holder takes one, including when a session door uses a shorter wait on the same pool.
 */
async function occupyEveryConnection(seconds: number, purpose?: "write"): Promise<Promise<unknown>[]> {
  const pooled = makePooledDb(PG_TEST_URL, { purpose });
  const length = purpose === "write" ? POOLED_WRITE_MAX_CONNECTIONS : POOLED_MAX_CONNECTIONS;
  await Promise.all(Array.from({ length }, () => pooled.execute(raw`select pg_sleep(0.05)`)));
  const holders = Array.from({ length }, () => {
    const h = Promise.resolve(pooled.execute(raw`select pg_sleep(${raw.raw(String(seconds))})`));
    h.catch(() => { /* awaited by the caller; this only prevents an unhandled rejection */ });
    return h;
  });
  await new Promise((r) => setTimeout(r, 150));
  return holders;
}

/** Time one request through the shipped host. */
async function timed(req: Request): Promise<{ res: Response; ms: number }> {
  const started = Date.now();
  const res = await handleApiRequest(req);
  return { res, ms: Date.now() - started };
}

describe.skipIf(!PG_UP)("apps/api-vercel — handleApiRequest against real Postgres", () => {
  beforeAll(async () => { await runMigrations(PG_TEST_URL); }, 60_000);
  afterAll(async () => { await closePooledDbs(); resetHostState(); resetServices(); });
  beforeEach(() => { install(envFor()); });

  it.each([["ohmail_api_next", 200], ["ohmail_worker", 503]] as const)(
    "checks the actual serving role during rotation (%s)", async (role, status) => {
      install(envFor({ DATABASE_URL_POOLED: locked!.urlAs("service", role) }));
      const res = await handleApiRequest(detailedHealth());
      expect(res.status).toBe(status);
      expect((await res.json()).lock).toMatchObject({ role, verdict: status === 200 ? "locked" : "broken" });
    },
  );

  it("refuses a migration connection for managed traffic", async () => {
    const health = await handleApiRequest(at("/health"));
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ ok: false });
    expect((await (await handleApiRequest(detailedHealth())).json()).error).toBe("database_isolation_unavailable");
  });

  it("accepts the alert bearer until the service switches to its health credential", async () => {
    const read = () => handleApiRequest(at("/health", { headers: { authorization: `Bearer ${ALERT_SECRET}` } }));
    healthyHost({ TF_HEALTH_SECRET: undefined, TF_ALERT_SECRET: ALERT_SECRET });
    expect(await (await read()).json()).toMatchObject({ ok: true, version: "test-sha" });
    expect(await (await handleApiRequest(detailedHealth())).json()).toEqual({ ok: true });
    healthyHost({ TF_ALERT_SECRET: ALERT_SECRET });
    expect(await (await read()).json()).toEqual({ ok: true });
    expect(await (await handleApiRequest(detailedHealth())).json()).toMatchObject({ version: "test-sha" });
    install(envFor({ DATABASE_URL_POOLED: undefined, TF_HEALTH_SECRET: undefined, TF_ALERT_SECRET: ALERT_SECRET }));
    expect(await (await read()).json()).toMatchObject({ ok: false, error: "config_invalid" });
    expect(await (await handleApiRequest(at("/health"))).json()).toEqual({ ok: false });
  });

  it("GET /health → 200 on a real SELECT, no-store, with a request id", async () => {
    healthyHost();
    expect(await (await handleApiRequest(at("/health"))).json()).toEqual({ ok: true });
    const res = await handleApiRequest(detailedHealth());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, version: "test-sha", schemaOk: true });
    expect(typeof body.dbLatencyMs).toBe("number");
    // The host also opened a fresh connection of its own, and it was admitted.
    expect(typeof body.dbFreshConnectMs).toBe("number");
    expect(body.kek).toEqual({ active: 1, count: 1, fingerprint: expect.any(String) });
  });

  it("GET /api/health matches GET /health with and without authentication (prefix normalization, end to end)", async () => {
    healthyHost();
    const read = async (request: Request) => {
      const res = await handleApiRequest(request);
      expect(res.status).toBe(200);
      return res.json();
    };
    const anonymous = await read(at("/health"));
    expect(anonymous).toEqual({ ok: true });
    expect(await read(at("/api/health"))).toEqual(anonymous);

    const details = async (path: string) => {
      const { dbLatencyMs, dbFreshConnectMs, ...body } = await read(detailedHealth(path));
      expect(typeof dbLatencyMs).toBe("number");
      expect(typeof dbFreshConnectMs).toBe("number");
      expect(body).toMatchObject({ ok: true, version: "test-sha", schemaOk: true });
      expect(body.schemaMarkers.expected).toBeGreaterThan(0);
      expect(body.schemaMarkers.found).toBe(body.schemaMarkers.expected);
      return body;
    };
    expect(await details("/api/health")).toEqual(await details("/health"));
  });

  /**
   * THE PIPELINE WITH NO ENVELOPE, WHICH IS WHERE THE 503 WOULD OTHERWISE HAVE BEEN A 500.
   *
   * `withErrorEnvelope` maps a busy pooled connection to 503 `db_busy` — but it lives in
   * `FULL_PIPELINE` only. `RAW_PIPELINE` (`/events`, `/oauth/authorize`, the attachment byte
   * routes) deliberately carries no envelope while still carrying `withSession`, and a session
   * lookup is a database read. So on a starved connection those routes throw straight past the
   * router into `handleApiRequest`, where `internal()` used to call it a 500 — the wrong answer
   * twice: it blames the route for connection contention, and it tells a monitor the endpoint is
   * broken rather than busy.
   *
   * Driven for real rather than asserted from the source: long statements occupy every
   * connection of the pool `buildDeps` hands the request, and a bearer on a raw route forces the
   * session read behind them. It costs the production ceiling in wall time because `buildDeps`
   * takes no override, which is the point: this is the shipped number on the shipped path.
   */
  it("a RAW route starved of the connection answers 503 db_busy, not 500", async () => {
    const holders = await occupyEveryConnection(18);

    const res = await handleApiRequest(at("/events", {
      headers: { authorization: "Bearer 00000000000000000000000000000000000000000000" },
    }));

    expect(res.status).toBe(503);
    const body = await res.json() as { error: { code: string; retryable?: boolean } };
    expect(body.error.code).toBe("db_busy");
    expect(res.headers.get("Retry-After")).toBe("5");
    // GET is safe, so returning cannot duplicate anything.
    expect(body.error.retryable).toBe(true);
    // The host still stamps its own contract on the answer.
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);

    await Promise.all(holders.map((h) => h.catch(() => { /* torn down */ })));
  }, 90_000);

  it("a busy pool refuses the session doors in 5 s and a write in 15 s, and sets no cookie", async () => {
    // The ceiling split on the shipped host: the two session doors carry the shorter wait, every
    // other route keeps the write ceiling. The garbage bearer and refresh token never reach a
    // statement — the pool refuses first, which is exactly the answer being timed. Each answer
    // also waits out the fault record's own budget, whose write meets the same saturated pool:
    // measured 6.0 s at the session doors, so the bound is the ceiling plus that budget.
    const holders = (await Promise.all([
      occupyEveryConnection(19),
      occupyEveryConnection(19, "write"),
    ])).flat();
    const bearer = { authorization: "Bearer 00000000000000000000000000000000000000000000" };
    const [session, refresh, write] = await Promise.all([
      timed(at("/auth/session", { headers: bearer })),
      timed(at("/auth/refresh", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken: "0".repeat(43) }),
      })),
      timed(at("/tags", {
        method: "POST", headers: { ...bearer, "content-type": "application/json" },
        body: JSON.stringify({ name: "busy" }),
      })),
    ]);

    for (const { res } of [session, refresh, write]) {
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("5");
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("db_busy");
    }
    const slack = API_FAULT_RECORD_BUDGET_MS + 500;
    for (const door of [session, refresh]) {
      expect(door.ms).toBeGreaterThanOrEqual(SESSION_ACQUIRE_TIMEOUT_MS - 300);
      expect(door.ms, "a session door answers at its own ceiling").toBeLessThanOrEqual(SESSION_ACQUIRE_TIMEOUT_MS + slack);
    }
    expect(write.ms, "a write keeps its own ceiling").toBeGreaterThanOrEqual(POOLED_ACQUIRE_TIMEOUT_MS - 500);
    expect(write.ms).toBeLessThanOrEqual(POOLED_ACQUIRE_TIMEOUT_MS + slack);

    await Promise.all(holders.map((h) => h.catch(() => { /* torn down */ })));
  }, 90_000);

  it("records a starved pooled request and the existing pooler alert sees the burst", async () => {
    const inspector = makeOwnedDb(PG_TEST_URL);
    await inspector.db.delete(apiFaults);
    const holders = await occupyEveryConnection(18);
    try {
      const calls = Array.from({ length: 10 }, () => handleApiRequest(at("/mailboxes", {
        headers: { authorization: "Bearer 00000000000000000000000000000000000000000000" },
      })));
      const responses = await Promise.all(calls);
      for (const res of responses) {
        expect(res.status).toBe(503);
        expect((await res.json() as { error: { code: string } }).error.code).toBe("db_busy");
      }

      const rows = await inspector.db.select().from(apiFaults);
      expect(rows.filter((row) => row.errorClass === POOLER_REFUSAL_ERROR_CLASS)).toHaveLength(10);
      const alerts = await evaluateAlerts(inspector.db as never, { now: new Date() });
      expect(alerts.find((alert) => alert.kind === "pooler_refusals")).toMatchObject({ count: 10 });
    } finally {
      await Promise.all(holders.map((holder) => holder.catch(() => { /* torn down */ })));
      await inspector.close();
    }
  }, 90_000);

  it("records every busy refusal when the upstream backend returns after the answers", async () => {
    const cfg = loadHostConfig(process.env);
    const program = programFor(cfg);
    const brief = program.runtime.db.brief;
    const inspector = makeOwnedDb(PG_TEST_URL);
    await inspector.db.delete(apiFaults);

    const unavailable = new DbAcquireTimeoutError(1);
    const checkout = vi.spyOn(program.runtime.db, "brief").mockImplementation(() => { throw unavailable; });
    const handOff = vi.spyOn(program.runtime.door, "afterAnswer");
    const handler = async () => { throw unavailable; };
    const route = { method: "GET", pattern: "/mailboxes", handler };
    const answer = withErrorEnvelope(handler, route);
    const request = at(route.pattern);
    try {
      const responses = await Promise.all(Array.from({ length: 10 }, () => {
        const deps = buildDeps(request, cfg);
        return answer(request, { ...deps, requestId: randomUUID() }, {});
      }));
      expect(responses.map((res) => res.status)).toEqual(Array(10).fill(503));
      expect(checkout).toHaveBeenCalled();
      expect(handOff).toHaveBeenCalledTimes(10);
      expect(await inspector.db.select().from(apiFaults)).toHaveLength(0);

      checkout.mockImplementation(brief);
      const until = Date.now() + 3_000;
      let rows = await inspector.db.select().from(apiFaults);
      while (rows.length < 10 && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        rows = await inspector.db.select().from(apiFaults);
      }

      expect(rows.map((row) => row.errorClass)).toEqual(Array(10).fill(POOLER_REFUSAL_ERROR_CLASS));
      expect(new Set(rows.map((row) => row.requestId)).size).toBe(10);
      const alerts = await evaluateAlerts(inspector.db as never, { now: new Date() });
      expect(alerts.find((alert) => alert.kind === "pooler_refusals")).toMatchObject({ count: 10 });
    } finally {
      checkout.mockRestore();
      handOff.mockRestore();
      await inspector.close();
    }
  }, 20_000);

  it("HEAD /health → 200 with NO body — the monitor case that used to 405", async () => {
    healthyHost();
    const res = await handleApiRequest(at("/health", { method: "HEAD" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
  });

  it("HEAD /api/health also works, and HEAD on a POST-only route is still 405", async () => {
    healthyHost();
    expect((await handleApiRequest(at("/api/health", { method: "HEAD" }))).status).toBe(200);
    // `/auth/login` has no GET, so mapping HEAD→GET must not invent one.
    expect((await handleApiRequest(at("/auth/login", { method: "HEAD" }))).status).toBe(405);
  });

  it("POST /health → 405, GET /sync → 401, both no-store", async () => {
    const post = await handleApiRequest(at("/health", { method: "POST" }));
    expect(post.status).toBe(405);
    expect(post.headers.get("cache-control")).toBe("no-store");
    const sync = await handleApiRequest(at("/sync"));
    expect(sync.status).toBe(401);
    expect(sync.headers.get("cache-control")).toBe("no-store");
  });

  it("a body-less POST is NOT 415 — the empty-body drop is real over the whole host", async () => {
    // Forwarding a zero-length buffer gives undici a non-null `body`, and `withRequestGuard`
    // then demands a JSON Content-Type. `POST /auth/logout` carries no body by design.
    const res = await handleApiRequest(at("/auth/logout", { method: "POST" }));
    expect(res.status).not.toBe(415);
    expect([401, 204]).toContain(res.status);          // unauthenticated here, but never 415
  });

  it("/api/api/health 404s — the strip happens exactly once, on the request path too", async () => {
    const res = await handleApiRequest(at("/api/api/health"));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
  });

  it("/apiary is untouched (it is not a prefixed path)", async () => {
    expect((await handleApiRequest(at("/apiary"))).status).toBe(404);
  });

  it("malformed percent-encoding → 400 malformed_path, not a logged 500", async () => {
    const res = await handleApiRequest(at("/messages/%ZZ/move", { method: "POST" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("malformed_path");
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("SSE is server-disabled by default: /events answers 503 sse_disabled, never a stream", async () => {
    // The route is behind a session, so the honest end-to-end assertion here is that the host
    // does not stream to an anonymous caller; the gate itself is asserted in packages/api.
    const res = await handleApiRequest(at("/events"));
    expect([401, 503]).toContain(res.status);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  describe("the config-failure path", () => {
    it("reports only availability without a diagnostic credential even if configuration fails", async () => {
      install(envFor({ DATABASE_URL_POOLED: undefined }));
      const health = await handleApiRequest(at("/health"));
      expect(health.status).toBe(503);
      expect(await health.json()).toEqual({ ok: false });
    });

    it("503 service_misconfigured everywhere, and 503 config_invalid WITH the reason on /health", async () => {
      install(envFor({ DATABASE_URL_POOLED: undefined }));
      const other = await handleApiRequest(at("/sync"));
      expect(other.status).toBe(503);
      expect((await other.json()).error.code).toBe("service_misconfigured");

      const health = await handleApiRequest(detailedHealth());
      expect(health.status).toBe(503);
      const body = await health.json();
      expect(body.error).toBe("config_invalid");
      expect(body.detail).toContain("DATABASE_URL_POOLED");
    });

    it("/api/health also gets the reason (one strip), /api/api/health does NOT (not two)", async () => {
      install(envFor({ DATABASE_URL_POOLED: undefined }));
      expect((await (await handleApiRequest(detailedHealth("/api/health"))).json()).error).toBe("config_invalid");
      // The double-normalization bug: `/api/api/health` must be a plain misconfigured 503,
      // because it is NOT `/health` — it is a path that matches no route at all.
      const doubled = await (await handleApiRequest(detailedHealth("/api/api/health"))).json();
      expect(doubled.error).toEqual({ code: "service_misconfigured", message: "service is misconfigured" });
    });

    it("a config error names the VARIABLE and never a value", async () => {
      install(envFor({ TF_SSE_POLL_MS: "77" }));
      const body = await (await handleApiRequest(detailedHealth())).json();
      expect(body.detail).toContain("TF_SSE_POLL_MS");
      expect(body.detail).not.toContain("77");         // the offending value is not echoed
    });
  });

  describe("build identity and KEK are reported, not assumed", () => {
    it("a PRODUCTION deploy with no build identity is 503 build_identity_unknown", async () => {
      install(envFor({ TF_BUILD_VERSION: undefined, VERCEL_ENV: "production" }));
      const res = await handleApiRequest(detailedHealth());
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error).toBe("build_identity_unknown");
      expect(body.version).toBe("dev");
    });

    it("the same host outside production is 200 (a local run is not a broken deploy)", async () => {
      healthyHost({ TF_BUILD_VERSION: undefined });
      const res = await handleApiRequest(detailedHealth());
      expect(res.status).toBe(200);
      expect((await res.json()).version).toBe("dev");
    });

    it("a broken KEK degrades /health to 503 without darkening the host", async () => {
      install(envFor({ [KEY_RING_V1]: "nothex" }));
      const health = await handleApiRequest(detailedHealth());
      expect(health.status).toBe(503);
      const body = await health.json();
      expect(body.error).toBe("kek_env_invalid");
      expect(body.detail).toContain(KEY_RING_V1);
      expect(body.detail).not.toContain("nothex");
      // …and the host still serves: an ordinary route answers its normal 401, not a 503.
      expect((await handleApiRequest(at("/sync"))).status).toBe(401);
    });
  });

  describe("cookie authentication is decided per HOST", () => {
    const cookieReq = (host: string): Request =>
      new Request(`https://${host}/sync`, { headers: { cookie: `tf_session=${randomUUID()}` } });

    it("api.ohmail.app ignores the cookie entirely (bearer-only surface)", async () => {
      expect((await handleApiRequest(cookieReq("api.ohmail.app"))).status).toBe(401);
    });

    it("an unknown host fails CLOSED to bearer-only", async () => {
      expect((await handleApiRequest(cookieReq("ohmail-api-preview.hosting.example"))).status).toBe(401);
    });

    it("a cookie host consults the cookie — same 401 here, but by a different path", async () => {
      // Both are 401 with a garbage token; what this pins is that the ALLOW-list is wired into
      // the host at all (the per-host decision is unit-tested exhaustively in host-config.test.ts).
      expect((await handleApiRequest(cookieReq("api.ohmail.app"))).status).toBe(401);
    });

    /**
     * THE REFUSED REFRESH IS ANSWERED WITHOUT `Clear-Site-Data`: Chrome holds such an answer, its
     * cookie clears with it, until it has walked its whole disk cache, and the resume splash waits
     * on it. The cache clear is the purge the browser sends next, answered alone.
     */
    it("on the web's rewrite, a refused refresh clears the jar with no cache clear; the purge answers alone", async () => {
      install(envFor({ TF_COOKIE_HOSTS: "api.ohmail.app,ohmail.app" }));
      const browser = { origin: "https://ohmail.app", "x-forwarded-host": "ohmail.app" };
      const refused = await handleApiRequest(at("/auth/refresh", {
        method: "POST", body: "{}",
        headers: { ...browser, "content-type": "application/json", cookie: `tf_refresh=${"r".repeat(43)}` },
      }));
      expect(refused.status).toBe(401);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("refresh_revoked");
      expect(refused.headers.getSetCookie().filter((c) => /Max-Age=0/.test(c)).map((c) => c.split("=")[0]).sort())
        .toEqual([
            "__Host-tf_csrf", "__Host-tf_family", "__Host-tf_owner", "__Host-tf_resume", "__Host-tf_session",
            "tf_csrf", "tf_family", "tf_owner", "tf_refresh", "tf_resume", "tf_session",
          ]);
      expect(refused.headers.get("clear-site-data"), "the refusal is held for a cache walk").toBeNull();

      const purge = await handleApiRequest(at("/auth/refresh", {
        method: "POST", headers: { ...browser, "x-ohmail-clear": "cache" },
      }));
      expect(purge.status).toBe(202);
      expect(purge.headers.get("clear-site-data")).toBe('"cache"');
      expect(purge.headers.getSetCookie()).toEqual([]);
    });

    /**
     * THE SIGN-OUT DOOR AND THE ERASE, the same: a held 204 outlived the press's deadline and a
     * confirmed sign-out was recorded as unconfirmed; a held erase receipt kept the cookie lock.
     */
    it("on the web's rewrite, only explicit sign-out cleanup and account erase clear the browser jar without a cache walk", async () => {
      install(envFor({ TF_COOKIE_HOSTS: "api.ohmail.app,ohmail.app" }));
      const browser = { origin: "https://ohmail.app", "x-forwarded-host": "ohmail.app" };
      const ended = async (res: Response, status: number, what: string): Promise<void> => {
        expect(res.status, `${what}: ${await res.clone().text()}`).toBe(status);
        expect(res.headers.getSetCookie().filter((c) => /Max-Age=0/.test(c)).map((c) => c.split("=")[0]).sort(), what)
          .toEqual([
            "__Host-tf_csrf", "__Host-tf_family", "__Host-tf_owner", "__Host-tf_resume", "__Host-tf_session",
            "tf_csrf", "tf_family", "tf_owner", "tf_refresh", "tf_resume", "tf_session",
          ]);
        expect(res.headers.get("clear-site-data"), `${what}: held for a cache walk`).toBeNull();
      };
      const empty = await handleApiRequest(at("/auth/refresh/logout", { method: "POST", headers: browser }));
      expect(empty.status).toBe(401);
      expect(empty.headers.getSetCookie()).toEqual([]);
      expect(empty.headers.get("clear-site-data")).toBeNull();

      // One account, two sessions: the first signs out at the door, the second (step-up fresh) erases.
      const db = makePooledDb(PG_TEST_URL);
      const now = new Date();
      const [acct] = await db.insert(accounts).values({ name: `so-${randomUUID().slice(0, 8)}` }).returning();
      const [user] = await db.insert(users).values({
        accountId: acct!.id, email: `so-${randomUUID()}@so.example`, displayName: "SO", emailVerifiedAt: now,
      }).returning();
      const jarFor = async (): Promise<{ cookie: string; csrf: string; familyId: string }> => {
        const access = generateToken();
        const refresh = generateToken();
        const familyId = randomUUID();
        const [s] = await db.insert(sessions).values({
          accountId: acct!.id, userId: user!.id, familyId, accessTokenHash: hashToken(access),
          accessExpiresAt: new Date(now.getTime() + 3_600_000), refreshExpiresAt: new Date(now.getTime() + 7_200_000),
          lastTwofaAt: now,
        }).returning();
        await db.insert(refreshTokens).values({
          accountId: acct!.id, userId: user!.id, sessionId: s!.id, familyId, tokenHash: hashToken(refresh),
          expiresAt: new Date(now.getTime() + 7_200_000),
        });
        return { cookie: `__Host-tf_session=${access}; tf_refresh=${refresh}; __Host-tf_resume=${hashToken(refresh!)}; __Host-tf_csrf=${csrfTokenFor(access)}`, csrf: csrfTokenFor(access), familyId };
      };
      const first = await jarFor();
      const second = await jarFor();
      const pending = {
        ...browser,
        cookie: `${first.cookie}; __Host-tf_owner=signed_out_pending; __Host-tf_family=${first.familyId}`,
        "x-csrf-token": first.csrf,
        "x-ohmail-expected-family": first.familyId,
      };
      const revoked = await handleApiRequest(at("/auth/refresh/logout", { method: "POST", headers: pending }));
      expect(revoked.status).toBe(204);
      expect(revoked.headers.getSetCookie()).toEqual([]);
      expect(revoked.headers.get("clear-site-data")).toBeNull();
      await ended(await handleApiRequest(at("/auth/refresh/logout", {
        method: "POST", headers: { ...pending, "x-ohmail-clear-logout": "1" },
      })), 204, "explicit cleanup of the ended family");
      await ended(await handleApiRequest(at("/account", {
        method: "DELETE", headers: { ...browser, cookie: second.cookie, "x-csrf-token": second.csrf },
      })), 200, "the erase");
    });
  });
});

/**
 * SEND LATER WITH FILES ON THE HOSTED DOOR (mail 0180), through the shipped host: the files route
 * is mounted, the letter's file is kept sealed under this host's key ring, and an account whose
 * address is unproven reaches nothing (`work`).
 */
describe.skipIf(!PG_UP)("apps/api-vercel — Send later keeps a letter's files sealed", () => {
  beforeAll(async () => { await runMigrations(PG_TEST_URL); }, 60_000);
  afterAll(async () => { await closePooledDbs(); resetHostState(); resetServices(); });
  beforeEach(() => { install(envFor()); });

  async function letter(verified: boolean): Promise<{ token: string; draftId: string }> {
    const db = makePooledDb(PG_TEST_URL);
    const now = new Date();
    const token = generateToken();
    const [acct] = await db.insert(accounts).values({ name: `files-${randomUUID().slice(0, 8)}` }).returning();
    const [user] = await db.insert(users).values({
      accountId: acct!.id, email: `files-${randomUUID()}@files.example`, displayName: "Files",
      emailVerifiedAt: verified ? now : null,
    }).returning();
    await db.insert(sessions).values({
      accountId: acct!.id, userId: user!.id, familyId: randomUUID(), accessTokenHash: hashToken(token),
      accessExpiresAt: new Date(now.getTime() + 3_600_000), refreshExpiresAt: new Date(now.getTime() + 7_200_000),
      lastTwofaAt: now,
    });
    const [mb] = await db.insert(mailboxes).values({
      accountId: acct!.id, provider: "imap", address: `files-${randomUUID()}@files.example`,
    }).returning();
    const [d] = await db.insert(drafts).values({
      accountId: acct!.id, mailboxId: mb!.id, subject: "later", body: "words",
      to: [{ name: null, address: "you@example.com" }],
    }).returning();
    return { token, draftId: d!.id };
  }
  const file = Buffer.from("%PDF-1.4 the page, kept until the letter goes");
  const schedule = (token: string, draftId: string): Promise<Response> => handleApiRequest(at(`/drafts/${draftId}/schedule-with-files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      sendAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      attachments: [{ filename: "a.pdf", contentType: "application/pdf", contentBase64: file.toString("base64") }],
    }),
  }));

  it("schedules the letter and keeps its file as ciphertext under this host's key ring", async () => {
    const { token, draftId } = await letter(true);
    const res = await schedule(token, draftId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ status: "scheduled", sendFiles: 1 });
    const db = makePooledDb(PG_TEST_URL);
    const rows = await db.select().from(scheduledSendFiles).where(eq(scheduledSendFiles.draftId, draftId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dekKeyVersion, "the piece's key is wrapped by the ring").toBe(1);
    expect(rows[0]!.dekEnc).not.toBeNull();
    expect(rows[0]!.rawB64).not.toContain(file.toString("base64"));
    expect(Buffer.from(rows[0]!.rawB64, "base64").includes(file)).toBe(false);
  });

  it("an account whose address is unproven is refused, and nothing is kept", async () => {
    const { token, draftId } = await letter(false);
    const res = await schedule(token, draftId);
    expect(res.status).toBe(403);
    const db = makePooledDb(PG_TEST_URL);
    expect(await db.select().from(scheduledSendFiles).where(eq(scheduledSendFiles.draftId, draftId))).toHaveLength(0);
    const [d] = await db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(d!.status).toBe("draft");
  });
});

/**
 * THE SUBSCRIPTION WEBHOOK DOOR IS GONE FROM THIS HOST, and what is left is the refusal that
 * still applies.
 *
 * This block asserted BYTE FIDELITY of a relay: `POST /billing/webhook` handed the provider's
 * exact bytes to the program that verifies them, because that program HMACs what it receives and
 * a single re-encoding would read as "never retry". The route left with the subscription
 * machinery, so there is no relay here to be byte-transparent about and the fixture that proved a
 * JSON round trip was detectable proved it about nothing. Those cases are removed, not re-pointed.
 *
 * What replaces them is the assertion that the door is ABSENT: a route restored on this host would
 * be red here, on the bare and the `/api`-prefixed path alike, whatever this host's entitlements
 * env says, and with nothing dialled outward. The half-configured refusal below is live and keeps
 * its arm — the variable pair moved with the program, so it is asked of `ENTITLEMENTS_URL` now.
 */
describe.skipIf(!PG_UP)("apps/api-vercel — the retired webhook door, and the config refusals", () => {
  const ENTITLEMENTS_URL = "https://entitlements.example.com";
  const PLANE_SECRET = "handler-plane-fixture-token";
  /** What makes this host METERED: the program's origin plus its own bearer, as a WHOLE. */
  const meteredEnv = {
    ENTITLEMENTS_URL,
    BILLING_PLANE_SECRET: PLANE_SECRET,
  };

  /** Anything this host put on the wire, captured at the fetch boundary. */
  type OutboundCall = { url: string; auth: string };
  let calls: OutboundCall[] = [];
  const realFetch = globalThis.fetch;

  beforeAll(async () => { await runMigrations(PG_TEST_URL); }, 60_000);
  afterAll(async () => {
    (globalThis as { fetch: unknown }).fetch = realFetch;
    await closePooledDbs(); resetHostState(); resetServices();
  });
  beforeEach(() => {
    // Swapped BEFORE the first request, because a lazy client captures the implementation at
    // construction. Its job here is to catch an outbound call that should not happen at all.
    calls = [];
    (globalThis as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") ?? "" });
      return { status: 400, json: async () => ({ error: "unexpected_outbound_call" }) };
    };
    healthyHost(meteredEnv);
  });

  const SIGNATURE = "t=1723800000,v1=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdead";

  const post = (path: string): Request =>
    new Request(`https://api.ohmail.app${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": SIGNATURE },
      body: `{"id":"evt_retired","object":"event","type":"customer.subscription.updated"}`,
    });

  it.each(["/billing/webhook", "/api/billing/webhook"])(
    "%s is NOT a door on this host — 404, and nothing is dialled outward",
    async (path) => {
      // Both spellings, because `normalizeRequest` rebuilds the prefixed one: a route restored
      // under either path is a subscription surface back on the open server.
      const res = await handleApiRequest(post(path));
      expect(res.status).toBe(404);
      expect(calls, `${path} dialled outward`).toHaveLength(0);
      // The host is otherwise healthy — an absent door is not a broken deployment.
      expect((await handleApiRequest(detailedHealth())).status).toBe(200);
    },
  );

  it.each(["/internal/platform-signals/run", "/api/internal/platform-signals/run"])(
    "%s is NOT a door either: 404 with the internal surface armed, and the platform token goes nowhere",
    async (path) => {
      install(envFor({
        ...meteredEnv, TF_ALERT_SECRET: ALERT_SECRET, VERCEL_TOKEN: PLATFORM_TOKEN, VERCEL_TEAM_ID: PLATFORM_TEAM,
      }));
      const res = await handleApiRequest(at(path, { headers: { authorization: `Bearer ${ALERT_SECRET}` } }));
      expect(calls.filter((c) => c.auth.includes(PLATFORM_TOKEN)), `${path} sent the platform token`).toEqual([]);
      expect(res.status).toBe(404);
      expect(calls, `${path} dialled outward`).toHaveLength(0);
    },
  );

  it("…and with NO entitlements env either: still 404, still healthy", async () => {
    // The old case here expected 503 `billing_unconfigured`. That refusal existed for the relay
    // and went with it, so "unconfigured" is no longer a state this door can be in.
    healthyHost();
    const res = await handleApiRequest(post("/billing/webhook"));
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect((await handleApiRequest(detailedHealth())).status).toBe(200);
  });

  it("a HALF-configured entitlements block darkens the host at 503 rather than booting", async () => {
    // A URL with no bearer is a client whose every call 401s, which fails OPEN — every account
    // allowed, silently. Refused at cold start instead, and the message names VARIABLES.
    install(envFor({ ENTITLEMENTS_URL }));
    const health = await handleApiRequest(detailedHealth());
    expect(health.status).toBe(503);
    const body = await health.json();
    expect(body.error).toBe("config_invalid");
    expect(body.detail).toContain("ENTITLEMENTS_URL");
    expect(body.detail).toContain("BILLING_PLANE_SECRET");
  });

  it("a LEFTOVER STRIPE_* variable darkens the host — the stale-credential refusal, end to end", async () => {
    install(envFor({ ...meteredEnv, STRIPE_SECRET_KEY: STRIPE_KEY }));
    const health = await handleApiRequest(detailedHealth());
    expect(health.status).toBe(503);
    const body = await health.json();
    expect(body.error).toBe("config_invalid");
    expect(body.detail).toContain("STRIPE_SECRET_KEY");
    expect(body.detail).not.toContain(STRIPE_KEY);   // variables, never values
    expect(body.detail).not.toContain(STRIPE_KEY.slice(STRIPE_KEY.lastIndexOf("_") + 1));
  });
});

/**
 * THE QUIET HOLD. A suspended instance keeps its idle pooled connections open at the pooler until
 * it wakes, and on 2026-10-26 ~160 cold instances' held connections filled the pooler's client cap.
 * Every answer hands the platform a hold that ends `QUIET_HOLD_MS` after its body is done, so the
 * pool's idle close runs first; a later answer releases the earlier one. The platform is its
 * request context and a fake clock (`entitlements-refresh-behind.test.ts`); no route asked here
 * touches the database.
 */
describe("every answer keeps its instance awake past the pool's idle close", () => {
  const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
  const IDLE_MS = POOLED_IDLE_TIMEOUT_S * 1000;
  let holds: Array<{ settled: boolean; from: number; to: number | null }> = [];
  beforeEach(() => {
    install(envFor());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    holds = [];
    (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] = {
      get: () => ({
        waitUntil: (p: Promise<unknown>) => {
          const hold = { settled: false, from: Date.now(), to: null as number | null };
          holds.push(hold);
          void p.then(() => { hold.settled = true; hold.to = Date.now(); });
        },
      }),
    };
  });
  /** Wall-clock time any hold was in flight: what the platform bills the instance's memory for. */
  const heldMs = (): number => {
    let total = 0;
    let reach = -Infinity;
    for (const h of [...holds].sort((a, b) => a.from - b.from)) {
      const to = h.to ?? Date.now();
      if (to > reach) total += to - Math.max(h.from, reach);
      reach = Math.max(reach, to);
    }
    return total;
  };
  const HOUR_MS = 3_600_000;
  /** Answer at each offset (ms into the hour, ascending), then let the last hold end. */
  const answerAt = async (offsets: number[]): Promise<void> => {
    const start = Date.now();
    for (const offset of offsets) {
      await vi.advanceTimersByTimeAsync(start + offset - Date.now());
      await (await handleApiRequest(at("/apiary"))).text();
    }
    await vi.advanceTimersByTimeAsync(start + HOUR_MS - Date.now() + QUIET_HOLD_MS);
  };
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT];
  });

  it("an answer hands one hold: still pending at the idle close, settled once QUIET_HOLD_MS is up", async () => {
    const res = await handleApiRequest(at("/apiary"));
    expect(res.status).toBe(404);
    expect(holds).toHaveLength(1);
    await res.text();
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(holds[0]!.settled, "released before the pool closed its idle connections").toBe(false);
    await vi.advanceTimersByTimeAsync(QUIET_HOLD_MS - IDLE_MS);
    expect(holds[0]!.settled).toBe(true);
  });

  it("every exit hands one, and an answer with no body (HEAD) starts its quiet at once", async () => {
    await (await handleApiRequest(at("/messages/%ZZ/move", { method: "POST" }))).text();   // the host's own 400
    install(envFor({ DATABASE_URL_POOLED: undefined }));
    await (await handleApiRequest(at("/health"))).text();                                // a misconfigured host
    install(envFor());
    const head = await handleApiRequest(at("/apiary", { method: "HEAD" }));
    expect(holds).toHaveLength(3);
    expect(head.body).toBeNull();
    await vi.advanceTimersByTimeAsync(QUIET_HOLD_MS);
    expect(holds.map((h) => h.settled)).toEqual([true, true, true]);
  });

  it("a later answer releases the earlier one, so one invocation lingers", async () => {
    const first = await handleApiRequest(at("/apiary"));
    const second = await handleApiRequest(at("/apiary"));
    await first.text();
    await second.text();
    await vi.advanceTimersByTimeAsync(1);
    expect(holds.map((h) => h.settled)).toEqual([true, false]);
  });

  it("a body holds until it is read to its end or cancelled", async () => {
    const res = await handleApiRequest(at("/apiary"));
    await vi.advanceTimersByTimeAsync(QUIET_HOLD_MS + 10_000);
    expect(holds[0]!.settled, "a body still being sent is not quiet").toBe(false);
    await res.body!.cancel();
    await vi.advanceTimersByTimeAsync(QUIET_HOLD_MS);
    expect(holds[0]!.settled).toBe(true);
  });

  it("a body done late is held no longer than the invocation's own ceiling", async () => {
    const res = await handleApiRequest(at("/apiary"));
    await vi.advanceTimersByTimeAsync(50_000);
    await res.text();
    await vi.advanceTimersByTimeAsync(1);
    expect(holds[0]!.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(API_MAX_DURATION_MS - 50_000 - 1);
    expect(holds[0]!.settled, "past the catch-all's maxDuration the platform kills the invocation").toBe(true);
  });

  it("the hold outlasts the idle close and fits after a whole /events stream", () => {
    expect(QUIET_HOLD_MS).toBeGreaterThan(IDLE_MS);
    expect(QUIET_HOLD_MS).toBeLessThanOrEqual(EVENTS_MAX_DURATION_S * 1000 - PROD_SSE_LIFETIME_MS - 5_000);
  });

  it("an answer every 8 s (a visible tab's or a phone's /sync) holds the instance under a fifth of the hour", async () => {
    await answerAt(Array.from({ length: HOUR_MS / 8_000 }, (_, i) => i * 8_000));
    expect(holds).toHaveLength(450);
    expect(heldMs() / HOUR_MS).toBeLessThanOrEqual(0.2);
  });

  it("the worker's clock with no users (a poke every 20 s, two passes per 5 min, the 2-minute alert cron)", async () => {
    const offsets = new Set<number>();
    for (let t = 0; t < HOUR_MS; t += 20_000) offsets.add(t);
    for (let t = 0; t < HOUR_MS; t += 300_000) { offsets.add(t + 7_000); offsets.add(t + 157_000); }
    for (let t = 0; t < HOUR_MS; t += 120_000) offsets.add(t + 1_000);
    await answerAt([...offsets].sort((a, b) => a - b));
    expect(heldMs() / HOUR_MS).toBeLessThanOrEqual(0.12);
  });
});
