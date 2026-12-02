import { silentLogger, type Logger } from "@trafficflow/core";
import {
  adminAccountDetail, adminAccounts, adminActions, adminAlertReading,
  adminAlertDrivers, adminPlatformSignals, adminWorker,
  adminWorkerInstances, adminFunnel, adminAccountsByIds, adminSearch, adminStaffActivity,
  adminSyncRoster, isUuid, ADMIN_BATCH_MAX, ADMIN_SYNC_ROSTER_MAX,
  adminEngagement, adminStorage, adminStaffFeed, adminLatestResolvedAlerts, STAFF_AUDIT_ACTIONS,
  ADMIN_FUNNEL_WINDOW_MAX_DAYS, ADMIN_STORAGE_MAX, ADMIN_RESOLVED_ALERTS_DEFAULT_DAYS, ADMIN_RESOLVED_ALERTS_MAX_DAYS,
  adminConnectAttempts, ADMIN_CONNECT_ATTEMPTS_MAX, ADMIN_CONNECT_ATTEMPTS_DEFAULT_DAYS, ADMIN_CONNECT_ATTEMPTS_MAX_DAYS,
  type ConnectAttemptsQuery,
  type AccountQuery, type AdminDb, type AdminViewer, type ApiHealth, type OverviewSnapshot,
  type StaffAuditAction, type StaffAuditOutcome, type StaffFeedQuery, type StaffList, type StaffRole,
} from "@trafficflow/services";
import {
  DEFAULT_ALERT_THRESHOLDS, GOOGLE_MAIL_SIGN_IN_WARN_AT, alertSchemaReadable, googleMailSignInsUsed,
  type EvaluateOptions, type GoogleMailSeatKeyProvider,
} from "@trafficflow/db/cloud";
import type { Tx } from "@trafficflow/db";
import { presentsSecret, secretRouteJson as json } from "../secret-auth.js";
import { actorOf, listStaffMembers, resolveStaffSession } from "./admin-staff.js";
import {
  queryHmacOf, recordStaffEvents, adoptRequestId, rolesAdmit, staffDb, type StaffEventInput,
} from "../staff-audit.js";
import { API_VERSION } from "../version.js";
import { healthFault, probeDatabase } from "./health.js";
// The BOTH-HALVES census. Hosted-only by construction — see `health-cloud.ts`; the admin console
// is a hosted surface and the local route table does not mount it.
import {
  EXPECTED_MARKERS, SCHEMA_MARKER_JOURNAL_TAG, CLOUD_TIER_MARKERS,
  CHECK_DEFINITION_MARKERS, CLOUD_INDEX_MARKERS, FUNCTION_DEFINITION_MARKERS, CLOUD_FK_MARKERS,
} from "./health-cloud.js";
import type { ApiDeps } from "../deps.js";
import type { Handler, Route, RouteParams } from "../router.js";
import { pagingNumber } from "../query-bounds.js";

/**
 * `GET /admin/*` — the reads behind the staff console; no write route here (queries:
 * `admin-service.ts`). Authorization: the shared secret AND a live staff session ({@link
 * STAFF_SESSION_HEADER}). Every route is `{ public, anonymous, raw }`; `anonymous` runs the
 * pipeline with no `withSession`, so a logged-in customer gets a byte-identical answer to a
 * stranger (`test/admin-routes.test.ts` compares bytes). 404 unarmed, 401 otherwise. No message
 * content, credential blob, Stripe payload or token hash may return: the blind role answers 42501
 * to `messages` entirely, a read receives {@link StaffContext} only, and the DTOs cannot name
 * such a field, marker-tested. Handlers are wrapped by {@link adminRoute}.
 */

/**
 * The console's `GET /health` block, computed in-process rather than over the network.
 *
 * MODULE-PRIVATE, and it must stay that way: one of the two reaches of the runtime connection in
 * this file (the other is the staff list an owner reads, on tables the blind role has no grant on).
 * It is reachable from a staff read exclusively as {@link StaffContext.apiHealth}, a closure
 * {@link adminRoute} builds — so what a callback holds is the RESULT type, never the handle.
 */
async function apiHealthFor(req: Request, deps: ApiDeps): Promise<ApiHealth> {
  const injected = deps.health;
  const version = injected?.version ?? API_VERSION;
  const kek = injected?.kek ?? null;
  const kekError = injected?.kekError ?? null;
  const buildError = injected?.buildError ?? null;
  const host = req.headers.get("host") ?? (() => {
    try {
      return new URL(req.url).host;
    } catch {
      return "";
    }
  })();
  const checkedAt = deps.now().toISOString();

  // The same probe `/health` runs, from the same module — two copies would drift on the first
  // schema marker added, silently, both endpoints still 200. An explicit census, because
  // `probeDatabase`'s default narrowed to the mail half when the Cloud marker list left
  // `health.ts` (that module ships in the desktop engine); the console is a hosted surface and
  // must measure against both journals — cloud 0011 is invisible to name-only probes, cloud
  // 0013's index name cannot live in `health.ts`, cloud 0014 is a replaced function body, and the
  // definition and function lists are both halves (mail 0100 widens a mail CHECK, mail 0140 adds a
  // mail trigger function).
  const probe = await probeDatabase(deps.db, {
    markers: CLOUD_TIER_MARKERS, checkDefinitions: CHECK_DEFINITION_MARKERS,
    indexMarkers: CLOUD_INDEX_MARKERS, functionDefinitions: FUNCTION_DEFINITION_MARKERS,
    foreignKeys: CLOUD_FK_MARKERS,
  });
  const base = {
    host,
    version,
    cookieAuth: deps.allowCookieAuth !== false,
    kek,
    checkedAt,
  };
  if (probe.kind !== "probed") {
    return {
      ...base,
      status: 503,
      ok: false,
      dbLatencyMs: probe.dbLatencyMs,
      dbReachable: false,
      pgTrgm: false,
      schemaOk: false,
      schemaMarkers: { found: 0, expected: EXPECTED_MARKERS, through: SCHEMA_MARKER_JOURNAL_TAG },
      error: probe.kind === "unreachable" ? "database_unreachable" : "database_probe_empty",
      errorDetail: probe.kind === "unreachable" ? probe.errorCode : null,
    };
  }
  const fault = healthFault({
    schemaOk: probe.schemaOk, markersFound: probe.markersFound, kekError, buildError,
  });
  return {
    ...base,
    status: fault ? 503 : 200,
    ok: fault === null,
    dbLatencyMs: probe.dbLatencyMs,
    dbReachable: true,
    pgTrgm: probe.pgTrgm,
    schemaOk: probe.schemaOk,
    // `EXPECTED_MARKERS`, not `SCHEMA_MARKERS.length` — the console publishes the SAME
    // `ApiHealth` /health does, and `found` here is `probe.markersFound`, which counts the
    // column, index AND check probes. Measuring it against the column list alone published
    // `18/17` for a perfectly healthy database (and `19/17` once mail 0022 landed) — the exact
    // drift this file's header warns a second copy of the health logic would cause.
    schemaMarkers: {
      found: probe.markersFound, expected: EXPECTED_MARKERS, through: SCHEMA_MARKER_JOURNAL_TAG,
    },
    error: fault?.error ?? null,
    errorDetail: fault?.detail ?? null,
  };
}

/**
 * Everything a staff read is given. The point is not that the shape is small — it is that
 * `ApiDeps` is absent, so the runtime `Db` a staff route must never issue SQL on is not a value
 * the callback can name, capture, launder through a helper, default a parameter to, or cast from
 * (`as unknown as AdminDb` needs something runtime-capable on its left; there is nothing).
 * `keyof` this interface is pinned by `test/contract/staff-callback.fixture.ts`, so widening it
 * is a decision defended in a diff rather than a field that arrives because it was convenient
 * once.
 */
export interface StaffContext {
  /** The blind handle, already awaited — `ohmail_admin`, attested at construction. */
  db: AdminDb;
  /** `deps.now`, so a staff read is as fake-clockable as everything else. */
  now(): Date;
  /** `production` / `preview` — `deps.admin.environment`, defaulted by the wrapper. */
  environment: string;
  /** This route's child logger (`route: /admin/<name>`), the same one the wrapper logs on. */
  logger: Logger;
  /**
   * The §3 exception, as a capability. Calling it runs the SAME catalog probe `/health` runs,
   * on the runtime connection the wrapper holds; the callback gets {@link ApiHealth} back and
   * never the handle. A fixed record of scalars cannot express an application row.
   */
  apiHealth(): Promise<ApiHealth>;
}

/**
 * The staff read contract. `req` stays because `accountQueryOf` needs the query string and a
 * `Request` carries no database; `params` stays for `/admin/accounts/:id`. `reader` is the
 * caller's live roles and staff id — scalars, never a handle — so a read can mask for `ops`,
 * keep the views for `owner`, and keep a non-owner to its own rows of the staff feed.
 */
export type StaffRead =
  (req: Request, ctx: StaffContext, params: RouteParams, reader: AdminViewer) => Promise<unknown>;

/** What a read's audit row carries beyond the actor: its target, its query's hash, its detail. */
type AuditExtra = Pick<StaffEventInput, "targetAccountId" | "queryHmac" | "detail">;

interface StaffReadPolicy {
  /**
   * The roles admitted, ALWAYS stated: `"any"` is any live role (a staff member with none is
   * refused). Required, so a read that forgets it does not compile instead of admitting everyone.
   */
  roles: readonly StaffRole[] | "any";
  /** A refusal decided per request beyond the role list; recorded like one (`role_required`). */
  admits?: (req: Request, viewer: AdminViewer) => boolean;
  /** `now` is the request's clock, for a read whose window defaults to it. */
  audit?: (req: Request, params: RouteParams, secret: string, now: Date) => AuditExtra;
}

/**
 * The overview, given the alert route's own parked reader (`AdminConfig.parkedAccounts`) by the
 * route below rather than through the staff context, whose five keys are a pinned contract.
 */
async function overview(
  ctx: StaffContext, parkedAccounts: EvaluateOptions["parkedAccounts"] | undefined,
  seatCap: number | undefined, keyProvider: GoogleMailSeatKeyProvider,
): Promise<OverviewSnapshot> {
  const now = ctx.now();
  // Sequential on purpose — this was `Promise.all`, and it deadlocked every time: the blind pool
  // is `max: 1`, and one of these reads opens a transaction; with a sibling query queued on the
  // pool's only connection, an inner query inside the transaction queues behind the sibling,
  // which waits for the transaction — a circular wait killed only by the platform's 60 s timeout.
  // Each read alone is fine; the parallel pair hangs. Do not "optimise" this back.
  // `ctx.apiHealth()` and not `ctx.db`: the health block reports the runtime connection on
  // purpose; everything else reads through the blind one.
  const api = await ctx.apiHealth();
  const instances = await adminWorkerInstances(ctx.db, now);

  // The schema-skew reads are gated, because this page is the one that diagnoses skew. When the
  // expected schema is absent (an API deployed ahead of its migration), every read below touches
  // something that migration adds — the first raised 42703/42P01 and the whole route answered a
  // generic 503, taking down the page built to explain the fault. Gated rather than try/caught: a
  // catch would still run the queries and would swallow a real fault as skew. And `apiHealth()`
  // only answers half — it probes the runtime connection, saying nothing about whether
  // `harden-staff-role.sql` was re-run — so the readiness question is asked of the blind handle
  // itself, with the same marker the alert preflight uses: a missing column and an ungranted
  // column are equally invisible to `information_schema`, and both mean these reads must not run.
  const schemaReady = api.schemaOk && await alertSchemaReadable(ctx.db);
  const reading = schemaReady
    ? await adminAlertReading(ctx.db, now, { ...(parkedAccounts !== undefined ? { parkedAccounts } : {}) })
    : { alerts: [], unread: [] };
  const alerts = reading.alerts;
  // SEQUENTIAL, on the deadlock note above — these are two more reads on the same `max: 1` blind
  // pool and a `Promise.all` here would reintroduce exactly the circular wait that comment
  // records. Both are bounded: two rows from `alert_pass_runs` by primary key, and one grouped
  // aggregate over fifteen minutes of `platform_signals` on its own index.
  const alertDrivers = schemaReady ? await adminAlertDrivers(ctx.db, now) : [];
  const platformSignals = schemaReady ? await adminPlatformSignals(ctx.db, now) : [];
  // One more bounded read, sequential for the same reason: three columns of `mailboxes`, all granted.
  const gmailSignIn = seatCap === undefined ? null : await googleMailSignInsUsed(ctx.db as unknown as Tx, keyProvider)
    .then((used) => ({ used, cap: seatCap, warnAt: GOOGLE_MAIL_SIGN_IN_WARN_AT }))
    .catch(() => null);
  return {
    now: now.toISOString(),
    environment: ctx.environment,
    api,
    worker: {
      instances,
      // The alerter's own threshold, so the console judges by the rule that pages a human.
      leaderStaleAfterSeconds: Math.round(DEFAULT_ALERT_THRESHOLDS.leaderStaleMs / 1000),
    },
    alerts,
    alertDrivers,
    platformSignals,
    // SAID ON THE WIRE, not inferred from the empties above — see the field's own note. The
    // console cannot derive this from `api.schemaOk`, because the grant half of it leaves that
    // flag true.
    alertsUnavailable: !schemaReady,
    alertsUnread: reading.unread,
    gmailSignIn,
  };
}

/** `?search=&filter=&page=&pageSize=` → {@link AccountQuery}. Unknown values fall back. */
function accountQueryOf(req: Request): AccountQuery {
  const params = new URL(req.url).searchParams;
  const filter = params.get("filter");
  const allowed = ["all", "attention"] as const;
  return {
    // Bounded before it reaches a `LIKE`-free in-process fold, so a megabyte of query string
    // cannot become a megabyte of `normalize("NFD")`.
    search: (params.get("search") ?? "").slice(0, 200),
    filter: (allowed as readonly string[]).includes(filter ?? "")
      ? (filter as AccountQuery["filter"])
      : "all",
    page: pagingNumber(params.get("page")) ?? 0,
    pageSize: pagingNumber(params.get("pageSize")) ?? 0,
  };
}

/**
 * Per-instance serialization of admin reads. The blind handle is a module-cached `max: 1` pool,
 * and the Today dashboard fires three reads concurrently: two on the same warm instance contend
 * for the single connection, a read holds it across an `await` while the next queues, and the
 * circular wait rides to the platform limit as a 504 — each read alone is sub-second. Serializing
 * closes the across-handler case the client's fan-out opened. The chain advances only when the
 * previous read settles, a rejection is swallowed on the chain (the caller still sees it), and it
 * is keyed by the `staff` factory in a WeakMap — one warm instance, one chain.
 */
const adminReadChains = new WeakMap<object, Promise<unknown>>();
function serializeAdminRead<T>(key: object, work: () => Promise<T>): Promise<T> {
  const prev = adminReadChains.get(key) ?? Promise.resolve();
  const run = prev.then(work, work);
  adminReadChains.set(key, run.then(() => undefined, () => undefined));
  return run;
}

/**
 * Bounds the RESPONSE, never the platform's 60 s. A read (or a wait for the serialization chain)
 * that exceeds this becomes a fast, readable 503 the console degrades gracefully, instead of a
 * gateway 504 the browser renders as a dead request. Comfortably above the sub-second reads and
 * well under Vercel's `maxDuration`, so a healthy console never sees it.
 */
const ADMIN_READ_TIMEOUT_MS = 12_000;

function withAdminTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`admin_read_timeout after ${ms}ms`)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err: unknown) => { clearTimeout(timer); reject(err); },
    );
  });
}

/**
 * Where the staff session token rides on a read. The writes carry it in the JSON body; a GET has
 * no body, so the reads carry it here. The value is the raw `staff_sessions` token the console's
 * proxy pulls out of the operator's HttpOnly `__Host-ohmail_admin_session` cookie server-side —
 * the browser never sends this header, and the proxy forwards nothing else. The console's proxy
 * spells the same name and cannot import this constant (it deliberately depends on no server
 * package), so a suite reads that file's source and asserts the two spellings agree.
 */
export const STAFF_SESSION_HEADER = "x-staff-session";

/**
 * The gate, the staff session, the blind handle, the try/catch and the `no-store` JSON, applied
 * identically to every read — written once so "every admin read is authorized the same way, on the
 * same connection" is checkable by reading one function. Two refusals, not the same fact: 404
 * when the surface is unarmed (no secret or no `DATABASE_URL_ADMIN`; `/health` names which half),
 * and 503 when the handle refuses to exist — the boot attestation watched the connection answer a
 * mail-content read or found a capability outside `STAFF_SELECT_GRANTS`; the console stays down
 * until the database or environment is fixed. This function is also where `deps` stops: it builds
 * a {@link StaffContext} and passes that.
 */
function adminRoute(name: string, action: StaffAuditAction, read: StaffRead, policy: StaffReadPolicy): Handler {
  return async (req, deps, params) => {
    const cfg = deps.admin;
    const staff = deps.adminDb;
    const log = (deps.logger ?? silentLogger).child({ route: `/admin/${name}` });
    // Unconfigured ⇒ this host has no admin surface. 404, not 401.
    if (!cfg || cfg.secret.trim().length === 0 || !staff) {
      return json(404, { error: { code: "not_found" } });
    }
    if (!presentsSecret(req, cfg.secret)) {
      // Logged because it is an operator's problem: either somebody is probing the endpoint or
      // the two deployments' secrets have diverged, and the second one is invisible otherwise.
      log.warn("admin_unauthorized", {});
      return json(401, { error: { code: "unauthorized" } });
    }
    // The second credential: resolved against `staff_sessions` on every request, never cached, on
    // the runtime connection — the blind role holds no grant on `staff_users` ("the role that
    // serves the console cannot read the credentials that protect it"). A caller with only the
    // shared secret has no token to put in the header, so this is where a leaked gate credential
    // stops; `test/admin-routes.test.ts` presents the correct secret without a session and
    // requires the 401. Its own try/catch, because `raw` means nothing above this file catches: a
    // database fault during resolution must become the same readable 503 a fault inside the read
    // becomes — never a 401 telling an operator their session died when the database did.
    let staffWho;
    try {
      staffWho = await resolveStaffSession(
        staffDb(deps), req.headers.get(STAFF_SESSION_HEADER)?.trim() || undefined, deps.now(),
      );
    } catch (err) {
      log.error("admin_read_failed", { err });
      return json(503, { error: { code: "admin_read_failed" } });
    }
    if (!staffWho) {
      log.warn("admin_read_no_staff_session", {});
      return json(401, { error: { code: "staff_session_required" } });
    }
    // AUDIT BEFORE SERVE. The row is written on the runtime connection before the read runs; a
    // failed insert is `503 audit_failed` and the read never runs. A role refusal answers only
    // once its row is written too. The adopted request id is the one `app.ts` echoes.
    const requestId = adoptRequestId(req, deps);
    const row: StaffEventInput = {
      requestId, at: deps.now(), actor: actorOf(staffWho), action, outcome: "ok",
      ...(policy.audit?.(req, params, cfg.secret, deps.now()) ?? {}),
    };
    const reader: AdminViewer = { roles: staffWho.roles, staffId: staffWho.staffId };
    const refused = !rolesAdmit(staffWho.roles, policy.roles)
      || (policy.admits !== undefined && !policy.admits(req, reader));
    try {
      await recordStaffEvents(staffDb(deps), [refused ? { ...row, outcome: "refused", refusalCode: "role_required" } : row]);
    } catch (err) {
      log.error("admin_audit_failed", { err });
      return json(503, { error: { code: "audit_failed" } });
    }
    if (refused) return json(403, { error: { code: "role_required" } });
    try {
      // INSIDE the try: a handle that refuses to construct is a 503 an operator can read, and
      // the reason is logged. It must never fall back to `deps.db`.
      //
      // SERIALIZED and TIME-BOUNDED. `staff()` (its one-per-instance attestation
      // probe) and `read()` both touch the `max: 1` blind pool, so both run inside the chain — a
      // sibling request cannot acquire the connection until this one has released it. The timeout
      // wraps the WHOLE serialized promise, so a request queued behind a stuck predecessor still
      // returns a bounded 503 rather than riding to a 60 s 504.
      const payload = await withAdminTimeout(
        serializeAdminRead(staff, async () => {
          const ctx: StaffContext = {
            db: await staff(),
            now: deps.now,
            environment: cfg.environment ?? "production",
            logger: log,
            apiHealth: () => apiHealthFor(req, deps),
          };
          return read(req, ctx, params, reader);
        }),
        cfg.readTimeoutMs ?? ADMIN_READ_TIMEOUT_MS,
      );
      return json(200, payload);
    } catch (err) {
      // `raw`: nothing above this catches. A 503 an operator can read beats the platform's 500.
      log.error("admin_read_failed", { err });
      return json(503, { error: { code: "admin_read_failed" } });
    }
  };
}

/** Every read is GET and `public + anonymous + raw`. */
const OPTIONS = { public: true, anonymous: true, raw: true } as const;

/**
 * Every read is `unauthenticated`: its authority is a shared secret compared in
 * constant time (`secret-auth.ts`), never a user session, and ANONYMOUS_PIPELINE resolves
 * no session at all, so there is no account whose verification state could be judged.
 * `test/spend-gate.test.ts` asserts that pairing in both directions — an `anonymous` route must
 * be `unauthenticated`, and an `unauthenticated` route must be `public` — because a route
 * that resolves no session cannot be defended by `withSpendGate` and must therefore be
 * defended by the table.
 */
const COST = "unauthenticated" as const;

/** `?ids=a,b,…` — at most {@link ADMIN_BATCH_MAX}; null when the parameter is absent. */
function idsOf(req: Request): string[] | null {
  const raw = new URL(req.url).searchParams.get("ids");
  if (raw === null) return null;
  return raw.split(",").map((x) => x.trim()).filter((x) => x.length > 0);
}

const accountTarget = (_req: Request, params: RouteParams): AuditExtra =>
  ({ targetAccountId: isUuid(params.id) ? params.id : null });

export const adminRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/admin/overview",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // The read closes over the parked reader alone, never `deps`: the staff read reaches only
    // its five-key context and that one bounded capability.
    handler: (req, deps, params) => {
      const parked = deps.admin?.parkedAccounts;
      const seatCap = deps.googleMail?.seatCap;
      return adminRoute("overview", "read.overview", (_req, ctx) => overview(ctx, parked, seatCap, deps.keyProvider), { roles: "any" })(req, deps, params);
    },
  },
  {
    method: "GET",
    pattern: "/admin/accounts",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // `?ids=` is the batch by id, in the order asked; without it, the paged roster as before.
    handler: adminRoute("accounts", "read.roster", async (req, ctx, _params, reader) => {
      const ids = idsOf(req);
      if (ids !== null) return adminAccountsByIds(ctx.db, ctx.now(), ids.slice(0, ADMIN_BATCH_MAX), reader);
      return adminAccounts(ctx.db, ctx.now(), accountQueryOf(req), reader);
    }, {
      roles: "any",
      audit: (req): AuditExtra => {
        const ids = idsOf(req);
        if (ids !== null) return { detail: { ids: Math.min(ids.length, ADMIN_BATCH_MAX) } };
        const q = accountQueryOf(req);
        return { detail: { filter: q.filter ?? "all", page: q.page ?? 0 } };
      },
    }),
  },
  {
    method: "GET",
    pattern: "/admin/accounts/:id",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // `null` for an unknown id, not 404: the seam's `account(id)` is typed
    // `Promise<AccountDetail | null>`, and the console renders "no such account" from the
    // null rather than from an error path it would otherwise need twice.
    handler: adminRoute("accounts/:id", "read.account", (_req, ctx, params, reader) =>
      adminAccountDetail(ctx.db, ctx.now(), params.id ?? "", reader), { roles: "any", audit: accountTarget }),
  },
  {
    method: "GET",
    pattern: "/admin/accounts/:id/staff-activity",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    handler: adminRoute("accounts/:id/staff-activity", "read.account.activity", (req, ctx, params, reader) =>
      adminStaffActivity(ctx.db, ctx.now(), params.id ?? "", reader, activityCursorOf(req)),
    { roles: "any", audit: accountTarget }),
  },
  {
    method: "GET",
    pattern: "/admin/search",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // The term is never recorded: the audit row carries its keyed hash.
    handler: adminRoute("search", "read.search", (req, ctx, _params, reader) =>
      adminSearch(ctx.db, ctx.now(), searchTermOf(req), reader), {
      roles: "any",
      audit: (req, _params, secret) => {
        const q = searchTermOf(req);
        return { queryHmac: q.trim() ? queryHmacOf(secret, q) : null };
      },
    }),
  },
  {
    method: "GET",
    pattern: "/admin/sync-roster",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    handler: adminRoute("sync-roster", "read.sync_roster", (req, ctx) => {
      const q = syncRosterQueryOf(req);
      return adminSyncRoster(ctx.db, ctx.now(), q.cursor, q.limit);
    }, { roles: "any", audit: (req) => ({ detail: { limit: syncRosterQueryOf(req).limit } }) }),
  },
  {
    method: "GET",
    pattern: "/admin/funnel",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // `?from&to` adds the window's own counts; without both, the snapshot answers as it did.
    handler: adminRoute("funnel", "read.funnel", (req, ctx) => adminFunnel(ctx.db, ctx.now(), funnelWindowOf(req)), {
      roles: "any",
      audit: (req) => {
        const w = funnelWindowOf(req);
        return w ? { detail: { windowDays: Math.ceil((w.to.getTime() - w.from.getTime()) / DAY_MS) } } : {};
      },
    }),
  },
  {
    method: "GET",
    pattern: "/admin/worker",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    handler: adminRoute("worker", "read.worker", (_req, ctx, _params, reader) =>
      adminWorker(ctx.db, ctx.now(), reader), { roles: "any" }),
  },
  {
    method: "GET",
    pattern: "/admin/actions",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    handler: adminRoute("actions", "read.actions", (_req, ctx, _params, reader) =>
      adminActions(ctx.db, ctx.now(), reader), { roles: "any" }),
  },
  {
    method: "GET",
    pattern: "/admin/engagement",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    handler: adminRoute("engagement", "read.engagement", (_req, ctx) => adminEngagement(ctx.db, ctx.now()), { roles: "any" }),
  },
  {
    method: "GET",
    pattern: "/admin/storage",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    handler: adminRoute("storage", "read.storage", (req, ctx) => {
      const q = storageQueryOf(req);
      return adminStorage(ctx.db, ctx.now(), q.cursor, q.limit);
    }, { roles: "any", audit: (req) => ({ detail: { limit: storageQueryOf(req).limit } }) }),
  },
  {
    method: "GET",
    pattern: "/admin/staff-activity",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // Any role reads its own rows; naming another actor is an owner's read, refused and recorded.
    handler: adminRoute("staff-activity", "read.staff_activity", (req, ctx, _params, reader) =>
      adminStaffFeed(ctx.db, ctx.now(), reader, staffFeedQueryOf(req)), {
      roles: "any",
      admits: (req, viewer) => {
        const actor = staffFeedQueryOf(req).actor;
        return viewer.roles.includes("owner") || actor === null || actor === viewer.staffId;
      },
      audit: (req) => {
        const q = staffFeedQueryOf(req);
        return { targetAccountId: q.account, detail: { reads: q.reads } };
      },
    }),
  },
  {
    method: "GET",
    pattern: "/admin/alerts/history",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // Each alert key's latest episode, once resolved — `alert_state` keeps one row per key.
    handler: adminRoute("alerts/history", "read.alerts_history", (req, ctx) =>
      adminLatestResolvedAlerts(ctx.db, ctx.now(), resolvedWindowOf(req, ctx.now())), { roles: "any" }),
  },
  {
    method: "GET",
    pattern: "/admin/connect-attempts",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // How connecting a mailbox ended (cloud 0054): closed words and instants. A named account is the
    // audit row's target; the detail says only the window's length and that one was named.
    handler: adminRoute("connect-attempts", "read.connect_attempts", (req, ctx) =>
      adminConnectAttempts(ctx.db, ctx.now(), connectAttemptsQueryOf(req, ctx.now())), {
      roles: "any",
      audit: (req, _params, _secret, now) => {
        const q = connectAttemptsQueryOf(req, now);
        const windowDays = Math.ceil((q.window.to.getTime() - q.window.from.getTime()) / DAY_MS);
        return { targetAccountId: q.account, detail: { windowDays, account: q.account !== null } };
      },
    }),
  },
  {
    method: "POST",
    pattern: "/admin/staff/list",
    relay: false,  /* the hosted console's own surface */
    cost: COST,
    options: OPTIONS,
    // Owner only. The staff tables are not the blind role's, so the list runs on the runtime
    // connection; the read is handed the list as a closure, never the handle. A POST because the
    // staff group is, and it reads no body: its session rides in the header like every read here.
    handler: (req, deps, params) => {
      const list = (): ReturnType<typeof listStaffMembers> => listStaffMembers(staffDb(deps));
      return adminRoute("staff/list", "read.staff_list", async (_req, ctx): Promise<StaffList> =>
        ({ now: ctx.now().toISOString(), ...(await list()) }), { roles: ["owner"] })(req, deps, params);
    },
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;
/** The last instant of year 9999: an expanded year parses in JavaScript and Postgres refuses it. */
const LAST_INSTANT_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** `?from=&to=` as instants from 1970 to year 9999: each null when absent or not one. */
function windowBoundsOf(req: Request): { from: Date | null; to: Date | null } {
  const p = new URL(req.url).searchParams;
  const at = (raw: string | null): Date | null => {
    if (raw === null) return null;
    const ms = Date.parse(raw.slice(0, 64));
    return Number.isNaN(ms) || ms < 0 || ms > LAST_INSTANT_MS ? null : new Date(ms);
  };
  return { from: at(p.get("from")), to: at(p.get("to")) };
}

/** `[from, to)` when `from < to`, no longer than `maxDays`: a longer one keeps its end. */
function clampedWindow(from: Date | null, to: Date | null, maxDays: number): { from: Date; to: Date } | null {
  if (from === null || to === null || from.getTime() >= to.getTime()) return null;
  return { from: new Date(Math.max(from.getTime(), to.getTime() - maxDays * DAY_MS)), to };
}

/** The funnel's window: both bounds or none, at most {@link ADMIN_FUNNEL_WINDOW_MAX_DAYS}. */
function funnelWindowOf(req: Request): { from: Date; to: Date } | null {
  const b = windowBoundsOf(req);
  return clampedWindow(b.from, b.to, ADMIN_FUNNEL_WINDOW_MAX_DAYS);
}

/** The resolved read's window: the last 30 days by default, at most 90, ending `to` or now. */
function resolvedWindowOf(req: Request, now: Date): { from: Date; to: Date } {
  const b = windowBoundsOf(req);
  const to = b.to ?? now;
  const from = b.from ?? new Date(to.getTime() - ADMIN_RESOLVED_ALERTS_DEFAULT_DAYS * DAY_MS);
  return clampedWindow(from, to, ADMIN_RESOLVED_ALERTS_MAX_DAYS)
    ?? { from: new Date(now.getTime() - ADMIN_RESOLVED_ALERTS_DEFAULT_DAYS * DAY_MS), to: now };
}

/** A query value that is a uuid, lower-cased, or null. */
function uuidParamOf(raw: string | null): string | null {
  const v = raw?.trim().toLowerCase() ?? null;
  return v !== null && isUuid(v) ? v : null;
}

/**
 * `?from&to&account&cursor&limit` for the connect-attempt read: the last 30 days by default, at most
 * 31 ending `to` or now; `account` and `cursor` uuids or dropped; the limit 1..{@link ADMIN_CONNECT_ATTEMPTS_MAX}.
 */
function connectAttemptsQueryOf(req: Request, now: Date): ConnectAttemptsQuery {
  const p = new URL(req.url).searchParams;
  const b = windowBoundsOf(req);
  const to = b.to ?? now;
  const from = b.from ?? new Date(to.getTime() - ADMIN_CONNECT_ATTEMPTS_DEFAULT_DAYS * DAY_MS);
  const window = clampedWindow(from, to, ADMIN_CONNECT_ATTEMPTS_MAX_DAYS)
    ?? { from: new Date(now.getTime() - ADMIN_CONNECT_ATTEMPTS_DEFAULT_DAYS * DAY_MS), to: now };
  const n = pagingNumber(p.get("limit"));
  return {
    window, account: uuidParamOf(p.get("account")), cursor: uuidParamOf(p.get("cursor")),
    limit: n && n > 0 ? Math.min(ADMIN_CONNECT_ATTEMPTS_MAX, n) : ADMIN_CONNECT_ATTEMPTS_MAX,
  };
}

/** `?cursor=&limit=` for the storage read, on the sync roster's terms (1..{@link ADMIN_STORAGE_MAX}). */
function storageQueryOf(req: Request): { cursor: string | null; limit: number } {
  const p = new URL(req.url).searchParams;
  const n = pagingNumber(p.get("limit"));
  return { cursor: p.get("cursor")?.slice(0, 64) ?? null, limit: n && n > 0 ? Math.min(ADMIN_STORAGE_MAX, n) : ADMIN_STORAGE_MAX };
}

const OUTCOMES: readonly StaffAuditOutcome[] = ["ok", "no_change", "refused", "failed"];

/**
 * The staff feed's query: every filter checked against its closed set or shape, and dropped
 * (null, echoed back as not applied) when it fails — an id that is no uuid, an action this build
 * does not name. The feed itself keeps a non-owner to its own rows whatever arrives here.
 */
function staffFeedQueryOf(req: Request): StaffFeedQuery {
  const p = new URL(req.url).searchParams;
  const id = (raw: string | null): string | null => {
    const v = raw?.trim().toLowerCase() ?? null;
    return v !== null && isUuid(v) ? v : null;
  };
  const action = p.get("action");
  const outcome = p.get("outcome");
  const { from, to } = windowBoundsOf(req);
  return {
    cursor: p.get("cursor")?.slice(0, 100) ?? null,
    actor: id(p.get("actor")),
    action: (STAFF_AUDIT_ACTIONS as readonly string[]).includes(action ?? "") ? action as StaffAuditAction : null,
    account: id(p.get("account")),
    outcome: (OUTCOMES as readonly string[]).includes(outcome ?? "") ? outcome as StaffAuditOutcome : null,
    from, to,
    reads: p.get("reads") === "1",
  };
}

/** `?q=`, bounded before any fold. */
function searchTermOf(req: Request): string {
  return (new URL(req.url).searchParams.get("q") ?? "").slice(0, 320);
}

/**
 * `?cursor=&limit=` for the sync roster: the cursor is the last account id of the previous page
 * (anything else is ignored by the read), the limit clamped to 1..{@link ADMIN_SYNC_ROSTER_MAX}.
 */
function syncRosterQueryOf(req: Request): { cursor: string | null; limit: number } {
  const p = new URL(req.url).searchParams;
  const n = pagingNumber(p.get("limit"));
  return { cursor: p.get("cursor"), limit: n && n > 0 ? Math.min(ADMIN_SYNC_ROSTER_MAX, n) : ADMIN_SYNC_ROSTER_MAX };
}

/** `?cursor=` for an account's staff activity: `<iso>,<uuid>`, parsed (or dropped) by the read. */
function activityCursorOf(req: Request): string | null {
  return new URL(req.url).searchParams.get("cursor")?.slice(0, 100) ?? null;
}
