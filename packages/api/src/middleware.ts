import { readSeqAndSession, waitBaseline, waitReads } from "./wait-baseline.js";
import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  ServiceError, IdempotencyRaceLost, resolveSession, sessionEmailVerifiedAt, sha256, isAllowedOrigin, PRESS_AGE_MAX_MS, pressIsAged,
} from "@trafficflow/services/mail";
import { silentLogger } from "@trafficflow/core/mail";
import { MAILBOX_RECEIPT_HASH_PREFIX } from "@trafficflow/db";
// The reader refusal, from the package that throws it — see the envelope arm below for why it
// cannot live beside `ServiceError`.
import { bindRequest, doorDb } from "./context.js";
import { sessionRefused } from "./session-end.js";
import { clearSessionCookies, jarCookie } from "./cookies.js";
import { csrfTokenFor } from "./csrf.js";
import { errorResponse } from "./responses.js";
import { lookupIdempotent, mailboxReceiptBody, replayOf } from "./idempotency.js";
import type { ApiDeps, SessionVia } from "./deps.js";
import { accessRefusedMayReach, accessRouteClassOf, unverifiedMayReach } from "./router.js";
import { accessFor, browserCookies, parseCookies, json } from "./routes/shared.js";
import type { Handler, ReplayDisposition, Route } from "./router.js";

/**
 * A middleware wraps the next handler. It receives the resolved `Route` so it can
 * read `route.options` (public / stepUp / idempotent) without a separate binding
 * step. `app.ts` composes them outermost→inner via reduceRight.
 */
export type Middleware = (next: Handler, route: Route) => Handler;

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const EXPECTED_ACCOUNT_HEADER = "X-Ohmail-Expected-Account";
export const EXPECTED_FAMILY_HEADER = "X-Ohmail-Expected-Family";

/**
 * Read the session token from a Bearer header (native) or the `tf_session` cookie (web). The
 * explicit credential wins: a cookie is sent whether or not anyone meant to send it, a header is
 * something a caller typed — when both arrive naming different users, honouring the ambient one
 * authenticates the request as somebody the caller did not ask to be. The browser app's edge gate
 * presents the visitor's cookie value as a bearer on a server-side `GET /auth/session`;
 * header-first is what makes that call mean what it says. `via` is `"cookie"` only when the
 * cookie authenticated, so `withCsrf` fires exactly when it should. `allowCookie === false` makes
 * the deployment bearer-only — the cookie is not consulted at all.
 */
function readSessionToken(req: Request, allowCookie: boolean): { value: string; via: SessionVia } | "ambiguous" | null {
  const auth = req.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    const value = auth.replace(/^Bearer\s+/i, "").trim();
    // A present-but-empty `Authorization: Bearer` is not a credential; fall through to the
    // cookie rather than authenticating nobody and 401-ing a working browser session.
    if (value) return { value, via: "bearer" };
  }
  if (allowCookie) {
    const jar = browserCookies(req.headers.get("cookie"));
    if (!jar) return "ambiguous";
    const cookie = jarCookie(jar, "tf_session");
    if (cookie) return { value: cookie, via: "cookie" };
  }
  return null;
}

/**
 * Cross-site + media-type guard for every state-changing request. `withCsrf` cannot fire on a
 * `public` route, yet `POST /auth/register` and `POST /auth/login` SET `tf_session` + `tf_csrf` —
 * login CSRF / session fixation: a cross-site `<form enctype="text/plain">` can post valid JSON,
 * and `SameSite=Strict` does not stop a cookie being stored from a top-level response. Three
 * checks on headers a cross-site request cannot forge: `Content-Type` must be `application/json`
 * whenever a body is present; `Sec-Fetch-Site`, when sent, must be same-origin/same-site;
 * `Origin`, when present, must be a configured browser origin. Native clients send neither and
 * are unaffected.
 */
export const withRequestGuard: Middleware = (next) => async (req, deps, params) => {
  if (!UNSAFE_METHODS.has(req.method.toUpperCase())) return next(req, deps, params);

  const declared = req.headers.get("content-type");
  if (declared !== null || req.body !== null) {
    const mime = (declared ?? "").split(";")[0]!.trim().toLowerCase();
    if (mime !== "application/json") {
      return errorResponse("unsupported_media_type", 415, "request body must be application/json");
    }
  }

  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "same-site") {
    return errorResponse("cross_site_denied", 403, "cross-site request rejected");
  }
  const origin = req.headers.get("origin");
  if (origin !== null && !isAllowedOrigin(deps.authConfig, origin)) {
    return errorResponse("cross_site_denied", 403, "cross-site request rejected");
  }
  return next(req, deps, params);
};

/**
 * Outermost: assign a request id if none was injected, and BIND IT to the logger.
 *
 * The binding is the half that was missing for a long time. `requestId` has existed on
 * `ApiDeps` from the start and was returned to the client in `x-request-id`, but nothing
 * downstream ever wrote it to a log — so the id a user could quote back selected exactly
 * zero lines. Every logger reachable from a handler now carries it, because it is bound
 * once, here, above everything.
 */
export const withRequestId: Middleware = (next) => async (req, deps, params) => {
  deps.requestId = deps.requestId || randomUUID();
  if (req.headers.has("x-ohmail-wait")) deps.waitLogger = deps.logger;
  deps.logger = (deps.logger ?? silentLogger).child({ requestId: deps.requestId });
  return next(req, deps, params);
};

/**
 * Map thrown `ServiceError`s to the `{ error }` envelope; anything else → 500 internal — and log
 * the 500s: this catch used to swallow every unexpected throw into an opaque envelope with no
 * trace, and a 500 nobody can see is the API-side twin of the webhook nobody noticed. The line is
 * sanitized: method, path, error class and error code — never the message (a driver's carries the
 * connection string, a `postgres` error the failing query) and never the query string (it can
 * carry a token). `ServiceError`s are logged at `warn` and only above 499: a 404 is the API
 * working as designed, but a deliberate 5xx still needs to be visible.
 */
/**
 * How long a refused caller is told to wait — and what it does not do: our own clients ignore it.
 * `HttpAdapter.rejectionOf()` reads the JSON body and the status, `MutationRejectedError` has no
 * retry-delay field, and `fetch` applies `Retry-After` to nothing, so a refused sync comes back
 * on its existing 250–1000 ms backoff, not in five seconds. The header is still correct — it is
 * what the HTTP contract says a 503 carries, and monitors, proxies and non-product clients honour
 * it — but the synchronized-retry problem is not solved until the engine's schedulers read it,
 * which is a change to the published desktop payload.
 */
const DB_BUSY_RETRY_AFTER_SECONDS = 5;

/** Methods with no side effect of their own, for which a retry cannot duplicate anything. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * May the client retry this one — asked per request. A refused statement was already written to
 * the socket and is not cancelled (`packages/db/src/client.ts`), so Postgres will normally still
 * run it: for a write, the effect may have landed while the caller was told 503. Retryable for a
 * safe method, or for a keyed request on a route that is actually `idempotent`-marked — both
 * halves load-bearing: the engine keys every queued mutation, but `withIdempotency` only acts
 * where the route opted in, so trusting the header would promise deduplication the server never
 * performs. Otherwise explicitly `false`: the client's fallback is `retryable ?? (status >=
 * 500)`, and a write that silently happens twice is the worse trade.
 */
function mayRetry(
  req: Request,
  // RESOLVED booleans, not the optional-field interface: `dbBusyResponse` narrows the caller's
  // partial knowledge to definite values first, so "absent" cannot reach here still meaning
  // "unknown" and then be read as permissive by accident.
  protection: {
    routeIsIdempotent: boolean; hasAccount: boolean; routeRequiresSession: boolean; routeIsReplaySafe: boolean;
  },
): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  // The route deduplicates its own replays (`RouteOptions.replaySafe`), whatever ran before this.
  if (protection.routeIsReplaySafe) return true;
  /**
   * Nothing ran — asked first, before idempotency, because it is a different question. On a
   * protected route a resolved session is a precondition: "protected, and no account resolved"
   * means the refusal happened while `withSession` was still resolving the token — the first
   * database query on every authenticated request, and the likeliest to be starved. Neither the
   * handler nor `withIdempotency` can have run, so a retry is safe whatever the route's
   * idempotency marking. Ordering this after the idempotency gates was a real defect: a starved
   * session lookup on a queued `tag_create` fell through to `false`, and the engine answers
   * `false` by rolling the overlay back and dropping the outbox row.
   */
  if (protection.routeRequiresSession && !protection.hasAccount) return true;

  /**
   * Past here the handler may have run, so only real deduplication makes a retry safe — and these
   * are the same three conditions `withIdempotency` itself checks, in the same order, so this
   * answers "will a replay actually be deduplicated" rather than approximating it.
   * `req.headers.has("Idempotency-Key")` was that approximation and was wrong twice: an empty key
   * satisfies `has()` while `withIdempotency` skips it, and a request with no resolved account is
   * skipped on the next line for the same reason.
   */
  if (!protection.routeIsIdempotent) return false;
  if ((req.headers.get("idempotency-key") ?? "") === "") return false;
  /**
   * And `hasAccount` alone would throw the mutation away: the session resolve is the first
   * database query on every authenticated request, so if the ceiling fires there, `deps.session`
   * is unassigned and `hasAccount` is false — and the engine treats a non-retryable rejection as
   * an explicit refusal, rolling the mutation back and dropping the outbox row.
   * `routeRequiresSession` closes it without weakening anything: on a protected route both states
   * are safe — the session resolved (so `withIdempotency` ran and a replay is deduplicated) or it
   * did not (so nothing ran at all). What is left at `false` is an `idempotent` public route
   * resolving no session, for which `withIdempotency` short-circuits on its `accountId` guard.
   */
  return protection.hasAccount;
}

/**
 * What the caller knows about whether a replay of THIS request would actually be deduplicated.
 * Both fields default to the pessimistic value; see {@link dbBusyResponse}.
 */
export interface IdempotencyProtection {
  /** The matched route carries `options.idempotent`. */
  routeIsIdempotent?: boolean;
  /** The matched route carries `options.replaySafe`. */
  routeIsReplaySafe?: boolean;
  /** The matched route's `replay` disposition, read only at the client cap. */
  routeReplay?: ReplayDisposition;
  /** A session was resolved — `withIdempotency` needs an `accountId` and skips without one. */
  hasAccount?: boolean;
  /**
   * The route is PROTECTED, so `withSession` would have answered 401 rather than run the handler
   * without a session. On such a route a refusal means either the session resolved (and
   * `withIdempotency` applies) or the session query itself was starved (and nothing ran) — both
   * safe to retry. See { mayRetry}.
   */
  routeRequiresSession?: boolean;
}

/**
 * The one construction of the busy answer, so every pipeline and host gives the same one.
 *
 * Everything defaults to NOT PROTECTED, because the caller that can supply none of it is the
 * host's backstop (`apps/api-vercel/src/handler.ts`), which catches throws that escaped the router
 * and therefore has neither a route nor a resolved session in hand. Not knowing must mean "do not
 * invite a retry" — the safe direction — rather than the permissive one.
 */
export function dbBusyResponse(
  req: Request, protection: IdempotencyProtection = {},
  /** What refused, when the caller has it: a refusal at the cap is named and may widen the retry. */
  err?: unknown,
): Response {
  const atCap = nameOf(err) === DB_CONNECTION_CAP_ERROR;
  const known = {
    routeIsIdempotent: protection.routeIsIdempotent === true,
    hasAccount: protection.hasAccount === true,
    routeRequiresSession: protection.routeRequiresSession === true,
    // At the cap the refused statement never reached the server, so a route whose replay
    // converges may retry. Not under the acquire ceiling: its statement may still run.
    routeIsReplaySafe: protection.routeIsReplaySafe === true
      || (atCap && CAP_REPLAYABLE.has(protection.routeReplay)),
  };
  return dbBusyResponseFor(req, known, atCap);
}

/** The `replay` dispositions whose second arrival reaches the same state or is deduplicated. */
const CAP_REPLAYABLE: ReadonlySet<ReplayDisposition | undefined> = new Set<ReplayDisposition | undefined>(
  ["state", "guarded", "handler"],
);

function dbBusyResponseFor(
  req: Request,
  protection: {
    routeIsIdempotent: boolean; hasAccount: boolean; routeRequiresSession: boolean; routeIsReplaySafe: boolean;
  },
  atCap: boolean,
): Response {
  return errorResponse(
    "db_busy", 503,
    // Says what happened, and says it accurately. NOT "could not get a connection": it had one —
    // the connection was busy with other work and this statement never began. The distinction is
    // the whole diagnosis, and a message that blurs it would send the next reader looking for a
    // connection leak. At the cap it is the other case, and says so.
    atCap
      ? "the database is at its connection limit and this request could not be started; retry shortly"
      : "the server's database connection was busy and this request could not be started; retry shortly",
    undefined, mayRetry(req, protection),
    { "Retry-After": String(DB_BUSY_RETRY_AFTER_SECONDS) },
  );
}

/**
 * The error class name `@trafficflow/db`'s `DbAcquireTimeoutError` carries. Spelled, not
 * imported: the class lives in `client.ts`, reachable only from `@trafficflow/db/cloud`, which
 * names the combined schema — and `packages/api` ships inside the desktop engine's import
 * closure, so an import here would put every Cloud table into a shipped .app while compiling and
 * passing every test. `test/db-busy.test.ts` imports the real class and asserts this string still
 * names it, so a rename is a red test rather than a silent return to the 60 s gateway timeout.
 */
const DB_ACQUIRE_TIMEOUT_ERROR = "DbAcquireTimeoutError";

/** `DbConnectionCapError`'s name, spelled for the same reason; `db-busy.test.ts` pins it by behaviour. */
const DB_CONNECTION_CAP_ERROR = "DbConnectionCapError";

const nameOf = (err: unknown): unknown =>
  typeof err === "object" && err !== null ? (err as { name?: unknown }).name : undefined;

/**
 * The pooled handle gave up waiting for a connection (`POOLED_ACQUIRE_TIMEOUT_MS`), or the pooler
 * or server refused a new one at its client cap: either way the statement never began.
 *
 * Matched on `name` rather than `instanceof` for the import reason above, and matched at all
 * because the alternative answer is a 500: this is not an unhandled fault, it is the API
 * declining work it has no connection to do.
 */
export function isDbBusy(err: unknown): boolean {
  const name = nameOf(err);
  return name === DB_ACQUIRE_TIMEOUT_ERROR || name === DB_CONNECTION_CAP_ERROR;
}

/**
 * The two organizer refusals `@trafficflow/db` throws, by name — {@link
 * DB_ACQUIRE_TIMEOUT_ERROR}'s rule applied to the second family that reached this file from that
 * package. `organizer-role.ts` lives in `@trafficflow/db` because the dependency cannot run the
 * other way; naming its entry point from here is what breaks the closure, so the refusal is
 * matched the way the timeout above is. `test/db-busy.test.ts` imports the real classes and
 * asserts these strings still name them.
 */
const ORGANIZER_REFUSAL_ERRORS = ["OrganizedElsewhereError", "OrganizerFoldersUnavailableError", "MailboxNotFoundError"] as const;

/**
 * A refusal thrown by the organizer-role helper, structurally: it carries the same `code`,
 * `httpStatus` and `message` a `ServiceError` does, which is what lets one arm answer both.
 *
 * The SHAPE is checked as well as the name. A name match alone would hand `errorResponse` an
 * `undefined` status from anything that happened to be called `MailboxNotFoundError` — and this
 * middleware's whole job is that an unrecognised throw becomes a 500 rather than a malformed 200.
 */
export function isOrganizerRefusal(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; code?: unknown; httpStatus?: unknown };
  return (ORGANIZER_REFUSAL_ERRORS as readonly string[]).includes(String(e.name))
    && typeof e.code === "string" && typeof e.httpStatus === "number";
}

/**
 * The class name of a thrown value — `String` for a thrown primitive, `null`/`undefined` for
 * those. Never the message: a driver's message quotes connection strings and an application's
 * quotes what a person typed, which is the reversal the instruments lane's item 5 was refused
 * for. `@trafficflow/db`'s `faultClassOf` is the same function; it is duplicated here rather
 * than imported for {@link DB_ACQUIRE_TIMEOUT_ERROR}'s reason — this module is published inside
 * the desktop engine and may not reach that package's entry point.
 */
function faultClassOf(err: unknown): string {
  if (err === null) return "null";
  if (err === undefined) return "undefined";
  if (typeof err !== "object") return err.constructor?.name ?? typeof err;
  const named = (err as { name?: unknown }).name;
  if (typeof named === "string" && named.length > 0) return named;
  return (err as object).constructor?.name ?? "Object";
}

/**
 * HOW LONG A FAULT RECORD MAY DELAY THE ANSWER IT DESCRIBES. One second.
 *
 * The 503 branch below is "503, FAST". Recording through the same pool inherits the 15 s acquire
 * ceiling exactly when it bites, turning a fast refusal into a slow one — so the bound lives
 * here, where the response budget lives, and no port implementation can exceed it.
 *
 * The response stops waiting here. The host can keep recording a fault after it answers.
 */
export const API_FAULT_RECORD_BUDGET_MS = 1_000;

/**
 * Count one 5xx, if this host counts them at all.
 *
 * The port's absence is the local shell's normal state and says nothing; a present port that
 * throws is a hosted board going dark and says so once. See {@link ApiFaultLogPort}.
 */
export async function countFault(
  deps: ApiDeps, route: Pick<Route, "pattern">, req: Request, status: number, err: unknown,
): Promise<void> {
  const port = deps.faultLog;
  if (!port) return;
  const log = deps.logger ?? silentLogger;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const write = port.record({
      route: route.pattern, method: req.method, status,
      errorClass: faultClassOf(err),
      requestId: deps.requestId || null,
      at: deps.now(),
    });
    // A rejection AFTER the budget wins the race against nothing, so it must be absorbed here or
    // it becomes an unhandled rejection with no request left to attribute it to.
    write.catch(() => {});
    const budget = new Promise<"budget">((resolve) => {
      timer = setTimeout(() => resolve("budget"), API_FAULT_RECORD_BUDGET_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    });
    if (await Promise.race([write.then(() => "wrote" as const), budget]) === "budget") {
      log.warn("api_fault_record_slow", {
        route: route.pattern, status, budgetMs: API_FAULT_RECORD_BUDGET_MS,
      });
    }
  } catch (recordErr) {
    log.warn("api_fault_record_failed", { route: route.pattern, status, err: recordErr });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const withErrorEnvelope: Middleware = (next, route) => async (req, deps, params) => {
  try {
    return await next(req, deps, params);
  } catch (err) {
    const log = deps.logger ?? silentLogger;
    /**
     * 503, fast, before the `ServiceError` branch and before the 500: the instance's database
     * connection was busy for the whole ceiling, so this statement never began — the `internal`
     * 500 below would report a route fault to an operator whose actual problem is connection
     * contention. Whether the answer invites a retry is decided per request by {@link mayRetry}.
     * This middleware is not the whole story, which is why {@link dbBusyResponse} is exported:
     * `RAW_PIPELINE` and `ANONYMOUS_PIPELINE` carry no envelope, so the host applies the same
     * answer as a backstop (`apps/api-vercel/src/handler.ts`). `warn`, not `error`: one refusal
     * is this ceiling working — the incident is the rate of them.
     */
    if (isDbBusy(err)) {
      log.warn("request_db_busy", {
        method: req.method, route: route.pattern, status: 503, code: "db_busy",
      });
      // The hosted recorder can retry these faults when the pool recovers, within its own budget.
      await countFault(deps, route, req, 503, err);
      return dbBusyResponse(req, {
        routeIsIdempotent: route.options?.idempotent === true,
        hasAccount: Boolean(deps.session?.accountId),
        routeRequiresSession: route.options?.public !== true,
        routeIsReplaySafe: route.options?.replaySafe === true || (route.method === "GET" && route.options?.queryBody === true),
        routeReplay: route.replay,
      }, err);
    }
    /**
     * The refusal every reader door shares (mail 0083). `OrganizedElsewhereError` and
     * `MailboxNotFoundError` are thrown from `@trafficflow/db` and handled here rather than in
     * eleven per-route catches — the forgotten one turns a 409 the client can render into a 500
     * it cannot. `details` carries `{ by: { kind, name, since } }` so every door composes one
     * sentence. Matched by name, not `instanceof`: importing the classes pulls
     * `@trafficflow/db`'s entry point — the combined schema — into the desktop engine's shipped
     * closure. The cost is a rename silently un-mapping the 409, which `db-busy.test.ts` pins by
     * asserting these strings are the classes' real names.
     */
    if (isOrganizerRefusal(err)) {
      // The organizer refusals' own codes (`packages/db/src/organizer-role.ts`).
      const e = err as { code: "organized_elsewhere" | "organizer_folders_unavailable" | "not_found"; httpStatus: number; message: string; details?: unknown };
      return errorResponse(e.code, e.httpStatus, e.message, e.details);
    }
    if (err instanceof ServiceError) {
      // A 5xx about the person's mailbox keeps its status for the clients that read it and is no
      // fault of ours: no fault row, and a warn line rather than an error. Read by property, for
      // the organizer arm's reason (two copies of the services package). See `MailboxSideRefusal`.
      if (err.httpStatus >= 500 && (err as { notOurFault?: unknown }).notOurFault === true) {
        log.warn("request_refused_mailbox", {
          method: req.method, route: route.pattern, status: err.httpStatus, code: err.code,
        });
      } else if (err.httpStatus >= 500) {
        log.error("request_failed", {
          method: req.method, route: route.pattern, status: err.httpStatus, code: err.code, err,
        });
        // Gated on the SAME condition as the log line above, so the table and the log can never
        // disagree about what a 5xx was. A 4xx `ServiceError` is the API working and is refused
        // by cloud 0033's own CHECK as well as by this branch.
        await countFault(deps, route, req, err.httpStatus, err);
      }
      // A throttle refusal, or any refusal that invites the retry, carries its wait (`retryAfter`,
      // seconds); the header is where a client reads it. One that says it is not retryable names
      // none, at 429 too: a header contradicting the flag.
      const wait = (err.details as { retryAfter?: unknown } | undefined)?.retryAfter;
      const named = typeof wait === "number" && err.retryable !== false
        && (err.httpStatus === 429 || err.httpStatus === 423 || err.retryable === true);
      return errorResponse(err.code, err.httpStatus, err.message, err.details, err.retryable,
        named ? { "Retry-After": String(wait) } : undefined);
    }
    log.error("request_unhandled", { method: req.method, route: route.pattern, status: 500, err });
    await countFault(deps, route, req, 500, err);
    return errorResponse("internal", 500, "internal error");
  }
};

/**
 * CARRIED by `GET /auth/session`, `POST /auth/refresh` and the sign-out door below it
 * (`options.middleware`), so it runs before `withSession` resolves a token — the first query each
 * door makes. It hands the request the host's shorter-ceiling handle over the same pool: a busy pool
 * answers these three in seconds with 503 `db_busy` and `Retry-After`, and their callers, which all
 * give up or retry sooner than the write ceiling, retry. A host without {@link ApiDeps.sessionDb}
 * keeps its handle.
 */
export const withSessionAcquireCeiling: Middleware = (next) => async (req, deps, params) => {
  const session = deps.sessionDb?.();
  if (session) deps.db = session;
  return next(req, deps, params);
};

/**
 * Resolve the session token and attach `deps.session`; 401 on protected routes with none. Then
 * enforce scope structurally — an enrollment-scoped session is a password-only credential: an
 * `enrollmentOk` route admits it; a protected route without the flag answers 403
 * `enrollment_incomplete` (not 401 — the credential is valid, the privilege missing, and a client
 * must not discard a session that only needs a passkey); a public route without the flag drops
 * the session and proceeds anonymously — a stale enrollment cookie must not 403 a fresh login,
 * and `GET /oauth/authorize` mints from `ctx.userId`, so dropping the identity yields the 401 it
 * must be instead of a password-only escalation.
 *
 * Its last step binds the request's handle to the session's account (`bindRequest`): the only
 * place `deps.session` is assigned is here, and the only place a request is bound follows it.
 */
const CALENDAR_SESSION_ROUTES = new Set([
  "GET /calendar/sync", "GET /calendar/sync/snapshot", "GET /calendar/settings", "PATCH /calendar/settings",
  "GET /calendar/setup", "POST /calendar/connections", "DELETE /calendar/connections/:id",
  "POST /calendar/connections/:id/check", "POST /calendar/connections/:id/sign-in", "PATCH /calendar/calendars/:id",
  "POST /calendar/writes", "POST /calendar/writes/:id/retry", "DELETE /calendar/writes/:id",
  "POST /calendar/proposals", "POST /calendar/places/suggest",
  "POST /calendar/oauth/google/start", "POST /calendar/oauth/google/complete",
  "POST /calendar/oauth/microsoft/start", "POST /calendar/oauth/microsoft/complete",
  "GET /auth/session", "POST /auth/logout", "POST /auth/refresh", "POST /auth/refresh/logout",
  "GET /devices", "DELETE /devices/:id", "POST /devices/revoke-web-sessions",
  "POST /auth/step-up/totp", "POST /auth/step-up/recovery-code", "DELETE /account",
  // The wall's own reading: the one that lifts it once the account is open again.
  "GET /account/access",
]);

export function calendarRestricted(req: Request, deps: ApiDeps): boolean {
  return deps.session?.scope === "calendar" || req.headers.get("x-ohmail-calendar-only") === "1";
}

export const withSession: Middleware = (next, route) => async (req, deps, params) => {
  let token = readSessionToken(req, deps.allowCookieAuth !== false);
  if (token === "ambiguous" && !route.options?.public) {
    return sessionRefused(json({ error: { code: "unauthorized", message: "Sign in again." } }, 401, clearSessionCookies()));
  }
  if (token === "ambiguous") token = null;
  if (token) {
    const t0 = performance.now();
    // On the request's handle as its host minted it (`doorDb`): the look-up runs before any account is bound.
    const hub = route.pattern === "/events" && deps.sse?.wait && req.headers.has("x-ohmail-wait")
      ? deps.changeWake : undefined;
    waitReads.delete(req);
    const core = await resolveSession(doorDb(deps), token.value, deps.now(), hub?.checkpoint
      ? async (db, session) => {
        const verifiedAt = await sessionEmailVerifiedAt(db, session);
        const current = hub.checkpoint!();
        const head = (verifiedAt || deps.requireVerifiedForProduct === false) && current()
          ? await readSeqAndSession(db, session.accountId, session.sessionId) : undefined;
        waitReads.set(req, { sessionId: session.sessionId, verifiedAt, current, head });
      }
      : undefined);
    deps.sessionMs = performance.now() - t0;
    if (core) deps.session = { ...core, via: token.via };
  }
  const routeKey = `${route.method} ${route.pattern}`;
  if (deps.session?.scope === "calendar" && !CALENDAR_SESSION_ROUTES.has(routeKey)) {
    return errorResponse("forbidden", 403, "this session can only use calendar and account routes");
  }
  if (deps.session?.scope === "enrollment" && !route.options?.enrollmentOk) {
    if (!route.options?.public) {
      return errorResponse("enrollment_incomplete", 403, "finish two-factor enrollment before using this endpoint");
    }
    deps.session = null;
  }
  if (!route.options?.public && !deps.session) {
    if (token && await erasedAccountBearer(req, deps, token.value)) return accountErasedResponse();
    const answer = errorResponse("unauthorized", 401, "authentication required");
    if (routeKey === "GET /calendar/sync" && deps.services?.calendar) {
      answer.headers.set("x-ohmail-calendar-pairing", "1");
    }
    return answer;
  }
  const expectedAccount = req.headers.get(EXPECTED_ACCOUNT_HEADER);
  const expectedFamily = req.headers.get(EXPECTED_FAMILY_HEADER);
  if (deps.session && (
    (expectedAccount !== null && expectedAccount !== deps.session.accountId)
    || (expectedFamily !== null && expectedFamily !== deps.session.familyId)
  )) {
    return errorResponse("session_mismatch", 409, "the browser session changed");
  }
  // Last, and here alone: the session is settled (resolved, or dropped above), and the request's
  // handle comes to name its account before any later step or the handler reads through it.
  bindRequest(deps, route.options?.credentialLookup);
  return next(req, deps, params);
};

/**
 * THE ERASURE FENCE AT THE SESSION DOOR. An erased account's sessions are deleted in the
 * transaction that stamps it, so its bearer resolves to nothing and no route's own fence ever
 * meets it. A client that sends {@link ERASED_ANSWER_HEADER} naming `account_erased` is told so
 * instead of 401 — asked only for a token that resolved to nothing, one lookup (cloud 0043
 * through the hosted auth service; a local door answers false). An undeclared client keeps its
 * 401: the web and the phone end a session on the coded 401 and would retry a 410.
 */
export const ERASED_ANSWER_HEADER = "x-ohmail-accepts";

export function declaresErasedAnswer(req: Request): boolean {
  const raw = req.headers.get(ERASED_ANSWER_HEADER);
  return raw !== null && raw.split(",").some((w) => w.trim() === "account_erased");
}

/**
 * The erased account this declared token belonged to, or `null`. A hit is recorded on
 * `deps.erasedAccount`, which is how the 410 comes to name the account (`nameTheAccount`, the one
 * site that sets the header): a client wipes only the copy the server named.
 */
export async function erasedAccountBearer(req: Request, deps: ApiDeps, token: string): Promise<string | null> {
  if (!declaresErasedAnswer(req)) return null;
  const auth = deps.services?.auth;
  if (!auth) return null;
  try {
    const account = await auth.bearerOfErasedAccount(doorDb(deps), token, deps.now());
    if (account) deps.erasedAccount = account;
    return account;
  } catch {
    // A fault here leaves the answer it always had: 401. The raw pipeline has no envelope to
    // catch a throw, and a refused token is no reason to answer 500.
    return null;
  }
}

export function accountErasedResponse(): Response {
  return errorResponse("account_erased", 410, "this account has been deleted");
}

/**
 * Enforce a recent 2FA on step-up routes: null or stale `lastTwofaAt` → 403. No session at all is
 * a 401, not a 403: `GET /oauth/authorize` is the first route that is both `public` and `stepUp`
 * (it must be `public` so an enrollment-scoped cookie is dropped on the way in), so the
 * no-session branch became reachable — and a 403 would tell an anonymous caller to step up, which
 * it cannot, and would quietly overturn `withSession`'s argument that dropping the identity
 * yields a 401 rather than a password-only escalation (`enrollment-flow.test.ts` asserts it). On
 * every protected step-up route `withSession` still answers first and this branch stays
 * unreachable.
 */
export function stepUpRefusal(
  deps: ApiDeps,
  windowMs = deps.authConfig.stepUpWindowMs,
): ReturnType<typeof errorResponse> | null {
  const s = deps.session;
  if (!s) return errorResponse("unauthorized", 401, "authentication required");
  const withinWindow =
    s.lastTwofaAt != null && deps.now().getTime() - s.lastTwofaAt.getTime() <= windowMs;
  return withinWindow ? null : errorResponse("step_up_required", 403, "Confirm with your second factor first.");
}

export const withStepUp: Middleware = (next, route) => async (req, deps, params) =>
  (route.options?.stepUp
    ? stepUpRefusal(deps, route.options.mailboxSetupStepUp ? deps.authConfig.mailboxSetupStepUpWindowMs : undefined)
    : null) ?? next(req, deps, params);

/**
 * An unverified account must not be able to generate meaningful cost. Every route declares a
 * {@link CostClass}; this refuses the ones that spend. Default-deny:
 * `unverifiedMayReach(route.cost)` is `false` for an absent or new class, and `Route.cost` is
 * required, so adding a route is a compile error (this branch is the floor for casts and
 * synthetic routes). No session passes through — the anonymous routes that spend are limited per
 * IP and recipient. `read` stays reachable: a 403 costs the same invocation as the read it
 * refuses. 403 `email_unverified` — not 401 (the credential is valid), not 402 (nothing is owed).
 * `deps.requireVerifiedForProduct !== false`: only the exact boolean `false` relaxes.
 */
export const withSpendGate: Middleware = (next, route) => async (req, deps, params) => {
  const session = deps.session;
  // withSession has bound the request's handle to the account the session row named.
  const early = session && waitBaseline(req, session.sessionId);
  if (deps.requireVerifiedForProduct !== false && session && !unverifiedMayReach(route.cost)
    && (early ? early.verifiedAt : await sessionEmailVerifiedAt(deps.db, session)) == null) {
    return errorResponse(
      "email_unverified", 403,
      "Confirm your email address first. We sent a link when you signed up — " +
      "open it, or ask for a new one, and then try again.",
    );
  }
  /**
   * The access arm — one place, so a refused account meets the same answer at every door. 402 and
   * not 403: the remedy is a payment, and the client renders the lock screen off this status
   * alone. `details` carries the reason and, when the port supplies one, where to go — nothing
   * else, because a refusal is not the place to project an account's billing state. `accessFor`
   * answers `null` on a host that declared no entitlements program and never refuses on a fault,
   * so this arm can only fire on a real verdict. Nothing is deleted, nothing logged out; the
   * doors in `accessRefusedMayReach` stay open.
   */
  if (deps.session && !accessRefusedMayReach(route)) {
    // A READ route may answer on a held allow while it is re-read behind it; everything else,
    // an unclassed route included, waits for the answer (`accessRouteClassOf`).
    const read = accessRouteClassOf(route) === "read";
    const verdict = await accessFor(
      deps, deps.session.accountId, read ? { staleAllow: true } : undefined);
    if (verdict && !verdict.ok && !(verdict.reason === "payment_required"
      && route.options?.allowLapsedAccess && await route.options.allowLapsedAccess(req))) {
      // KEEP status 402 and code `subscription_required`: three shipped clients key their lock
      // on this code, and renaming it silently disables every one of them. `lifecycle` is the
      // program's dated block (what happened, the deadline, the erasure forecast); `exportPath`
      // is the open door out — both ride `details` so the wall can render without a second read.
      const message = verdict.needsPlan
        ? route.pattern === "/account/ai" ? "Choose a plan to use AI." : "Choose a plan to use ohmail."
        : "This account is not active. Your mail and settings are kept — nothing has been deleted.";
      return errorResponse(
        "subscription_required", 402, message,
        {
          reason: verdict.reason,
          ...(verdict.manageUrl ? { manageUrl: verdict.manageUrl } : {}),
          ...(verdict.lifecycle ? { lifecycle: verdict.lifecycle } : {}),
          exportPath: "/account/export",
        },
      );
    }
  }
  return next(req, deps, params);
};

/**
 * CSRF on unsafe + cookie-authenticated requests; bearer callers are exempt — a bearer token is
 * typed, never ambient. The token is checked against the session, not against itself: comparing
 * cookie and header alone accepts any pair of equal values, and script on a same-site sibling can
 * plant a parent-domain `tf_csrf` and post the same value in the header. The expected value is
 * recomputed from the session token this request presented (`csrfTokenFor`), and both header and
 * cookie must equal it. Constant-time: the value is derivable from a secret, so `!==` would open
 * a byte-at-a-time oracle; length is compared first because `timingSafeEqual` throws on unequal
 * lengths, and a digest's length is not a secret.
 */
export const withCsrf: Middleware = (next) => async (req, deps, params) => {
  if (UNSAFE_METHODS.has(req.method.toUpperCase()) && deps.session?.via === "cookie") {
    const cookies = parseCookies(req.headers.get("cookie"));
    const presented = jarCookie(cookies, "tf_csrf");
    const header = req.headers.get("x-csrf-token");
    const sessionToken = jarCookie(cookies, "tf_session");
    const failed = errorResponse("csrf_failed", 403, "csrf validation failed");
    if (!presented || !header || !sessionToken) return failed;
    const expected = csrfTokenFor(sessionToken);
    if (!sameToken(header, expected) || !sameToken(presented, expected)) return failed;
  }
  return next(req, deps, params);
};

/** Constant-time string compare. Unequal lengths are refused before the comparison. */
function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The canonical query representation that goes into the request hash. The hash used to be `method
 * \n path \n body` only, which quietly asserted that no idempotent route will ever depend on its
 * query string — unenforceable, and the first route to break it would replay one request's
 * response for a different request. Canonical means sorted by key then value and re-encoded by
 * `URLSearchParams`, so `?b=2&a=1` and `?a=1&b=2` hash identically and a retry from a client that
 * orders parameters differently is not a 409.
 */
export function canonicalQuery(url: URL): string {
  const params = [...url.searchParams.entries()];
  if (params.length === 0) return "";
  params.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return new URLSearchParams(params).toString();
}

/** The press's age, integer milliseconds the client measured from the press to this send. */
export const PRESS_AGE_HEADER = "x-ohmail-press-age";
const PRESS_AGE_SHAPE = /^\d{1,15}$/;

/**
 * THE PRESS AGE, read once. On a `pressAge` route a well-formed header sets `deps.press.floor` =
 * the server's now minus the age, so client and server clocks never meet; absent leaves `null`
 * (an older client: today's behaviour). Malformed is 400, non-retryable — only our own client
 * sends it. Outside the request hash on purpose: a same-key replay inside the day is answered
 * from the stored row whatever age it carries.
 */
export const withPressAge: Middleware = (next, route) => async (req, deps, params) => {
  deps.press = null;
  if (!route.options?.pressAge) return next(req, deps, params);
  const raw = req.headers.get(PRESS_AGE_HEADER);
  if (raw === null) return next(req, deps, params);
  if (!PRESS_AGE_SHAPE.test(raw) || Number(raw) > PRESS_AGE_MAX_MS) {
    return errorResponse("validation_failed", 400, `${PRESS_AGE_HEADER} must be a non-negative integer of milliseconds, at most a year`, undefined, false);
  }
  const now = deps.now();
  const floor = new Date(now.getTime() - Number(raw));
  // Only an AGED press is compared; every press is stamped with its floor.
  deps.press = { floor, aged: pressIsAged(floor, now) };
  return next(req, deps, params);
};

/**
 * Idempotency. On an idempotent route carrying `Idempotency-Key`: hash
 * `method\npath\ncanonicalQuery\nrawBody`; a row an erasure stamped is 410 `erased`, whatever the
 * body; the same stored hash replays verbatim; a different hash is 409 `idempotency_replay`
 * ({@link replayOf}); none exposes `deps.idempotency` so the handler's service
 * claims the row in its tx — inside the same `db.transaction` as the mutation (autocommit reopens
 * the commit-then-crash window), so every idempotent route carries a replay test. Concurrency:
 * the lookup runs before any transaction, so two simultaneous invocations both miss it; the claim
 * is authoritative, a lost claim throws {@link IdempotencyRaceLost} rolling the loser back, and
 * the middleware answers with the winner's stored response.
 */
export const withIdempotency: Middleware = (next, route) => async (req, deps, params) => {
  if (!route.options?.idempotent) return next(req, deps, params);
  return keyedResponse(req, deps, route, () => next(req, deps, params));
};

/** Also used by individual operations on routes that otherwise accept unkeyed writes. */
export async function keyedResponse(
  req: Request, deps: ApiDeps, route: Pick<Route, "method" | "pattern">, apply: () => Promise<Response>,
): Promise<Response> {
  const key = req.headers.get("idempotency-key");
  if (!key) return apply();
  const accountId = deps.session?.accountId;
  if (!accountId) return apply(); // protected routes are already 401'd by withSession

  const url = new URL(req.url);
  let body = await req.clone().text();
  const mailboxCreate = route.method === "POST" && route.pattern === "/mailboxes";
  if (mailboxCreate) body = mailboxReceiptBody(body);
  if (route.method === "POST" && route.pattern === "/screener/:id") {
    // Retrying a filing uses the same key after dropping the live unsubscribe grant.
    try {
      const parsed = JSON.parse(body);
      if (parsed && Object.hasOwn(parsed, "unsubscribeIds")) {
        delete parsed.unsubscribeIds;
        body = JSON.stringify(parsed);
      }
    } catch { /* The handler validates the body. */ }
  }
  const requestHash = (mailboxCreate ? MAILBOX_RECEIPT_HASH_PREFIX : "") + sha256(
    `${req.method}\n${url.pathname}\n${canonicalQuery(url)}\n${body}`,
  ).toString("hex");

  /* THE FENCE, BEFORE A STORED RESPONSE IS SERVED. The stored response is a verbatim copy of what
   * the mutation answered with, and for a draft that is the body and the recipients. An erasure
   * blanks it and stamps the row, and the honest answer to a retry then is not the copy and not a
   * fresh attempt: the thing this key describes was erased. `replayOf` reads the stamp first. */
  const found = await lookupIdempotent(deps.db, accountId, key, deps.now());
  if (found) return replayOf(found, requestHash);

  deps.idempotency = { key, requestHash };
  try {
    return await apply();
  } catch (err) {
    if (!(err instanceof IdempotencyRaceLost)) throw err;
    // The winner committed while we were mid-flight; our own effect has rolled back.
    const winner = await lookupIdempotent(deps.db, accountId, key, deps.now());
    // No winner readable means the row is not there after all — a real fault, not a race.
    // Rethrow so it becomes a 500 rather than a fabricated success.
    if (!winner) throw err;
    return replayOf(winner, requestHash);
  }
}
