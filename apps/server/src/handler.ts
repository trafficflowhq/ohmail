import type { ClockProgress } from "./clock-health.js";
import { createHash, randomUUID } from "node:crypto";
import {
  clientIp, createApp, bodyCeilingFor, readBodyWithin, BodyOverCeilingError, isDbBusy, dbBusyResponse,
  API_PREFIX, MalformedPathError, normalizeEscapes, normalizePathname,
  type ApiDeps, type Route,
} from "@trafficflow/api";
import { selfHostRoutes } from "@trafficflow/api/self-host";
import type { Logger } from "@trafficflow/core";
import { depsFor, runtimeOf, type ServerRuntime } from "./deps.js";
import { BODY_MAX_BYTES } from "./config.js";
import type { IngressPolicy } from "./settings.js";
import { DB_ROTATION_PATH } from "./db-rotation.js";

/**
 * THE dispatch pipeline of the one program — a door hands a fetch Request in, this hands a
 * Response back. Every step is a correctness property and none belongs to one host:
 *
 *   1. mint a request id (a pre-pipeline failure must still be traceable),
 *   2. NORMALIZE the request URL — exactly once, before anything reads the path,
 *   3. build `ApiDeps` for this request,
 *   4. `app.handle` (with HEAD dispatched as GET — RFC 9110; the router stays strict),
 *   5. `Cache-Control: no-store` on anything that did not set its own, and the request id
 *      on every response.
 *
 * Normalization precedes the deps on purpose: the cookie decision reads the Host and the
 * idempotency hash reads the path, and both must see the same canonical request the router does.
 *
 * The path canonicalization is IMPORTED, not written here (`@trafficflow/api`'s
 * `normalizePathname`): `withIdempotency` hashes `method \n pathname \n body`, so two spellings of
 * one path (`/api/sync` through the web app's split, `/sync` direct) must canonicalize identically
 * or a safe retry from the other surface answers 409 `idempotency_replay`. A proxy in front
 * therefore needs NO strip_prefix — the pipeline strips one `/api` itself.
 */

/* The canonicalizer is `@trafficflow/api`'s, re-exported so the doors and their tests keep one
 * name for it; the census in `packages/api/test` refuses a second definition. */
export { API_PREFIX, MalformedPathError, normalizeEscapes, normalizePathname };

/** What a door's dispatch is made of: the route table, the door's numbers, and the per-request deps. */
export interface Pipeline {
  routes: Route[];
  /** The ceiling of the one route that carries attachment bytes inline; every other route has its own. */
  bodyMaxBytes: number;
  /** End the connection after an answer that left request bytes unread — see {@link undrainedOn}. */
  closeUndrained: boolean;
  logger: Pick<Logger, "error" | "warn">;
  buildDeps: (req: Request) => ApiDeps;
  ingress?: IngressPolicy | undefined;
  bootstrap?: boolean;
  clockProgress?: () => Record<string, ClockProgress> | undefined;
  rotationProof?: (req: Request) => Promise<Response>;
}

/**
 * Rebuild `req` on its canonical path. The body is BUFFERED here, for the managed host's two
 * reasons: every mutation on this API is JSON (`withRequestGuard` refuses any other media type),
 * and an EMPTY body must be DROPPED rather than forwarded — undici gives a Request constructed
 * with an empty body a non-null `body`, and `withRequestGuard` then demands a Content-Type from
 * a legitimately body-less `POST /auth/logout`. The adapter's streaming Request (point 1) is the
 * transport in; this is where the pipeline decides the whole body is wanted.
 *
 * ── AND HOW MUCH OF IT IS WANTED IS DECIDED BY THE ROUTE, NOT BY THE ADAPTER ─────────────
 *
 * This used to read `await req.arrayBuffer()` under a comment saying *"the adapter's byte cap
 * bounds what can arrive"*. It does — at {@link BODY_MAX_BYTES}, 50 MiB, which is the ceiling
 * the ONE route that carries attachment bytes needs. Applying it here applied it to every
 * request, including requests that name no route this host serves and carry no credential: an
 * anonymous client could make this long-running process allocate 50 MiB per connection and hold
 * it for the transfer, and be answered 404 for it. `bodyCeilingFor` matches the route from the
 * canonical path FIRST (which costs no body at all) and returns that route's own ceiling — zero
 * for a path this table does not serve, so nothing is read and `app.handle` answers the same
 * 404/405 it always did.
 */
export function normalizeOn(routes: Route[], bodyMaxBytes: number): (req: Request, canonicalPath?: string) => Promise<Request> {
  return async (req, canonicalPath) => {
    const url = new URL(req.url);
    url.pathname = canonicalPath ?? normalizePathname(url.pathname);

    // HEAD is dispatched as GET below, and `bodyCeilingFor` answers 0 for both — so the ceiling is
    // read on the method as it ARRIVED, which is the method whose body is on the socket.
    const ceiling = bodyCeilingFor(routes, req.method, url.pathname, bodyMaxBytes);
    const body = await readBodyWithin(req, ceiling);

    return new Request(url, {
      method: req.method,
      headers: req.headers,
      signal: req.signal,   // a client's leave reaches the route (`/events` frees its stream slot)
      ...(body === undefined ? {} : { body }),
    });
  };
}

/** {@link normalizeOn} for a self-hosted server behind the node adapter. */
export const normalizeRequest = normalizeOn(selfHostRoutes, BODY_MAX_BYTES);

/**
 * Does this request carry a body? Asked of the REQUEST OBJECT, never of its headers.
 *
 * The header form (`Content-Length` or `Transfer-Encoding`, RFC 9112 §6) is what the adapter's own
 * `hasBody` asks of the `IncomingMessage`, and it is WRONG at this layer: `toWebRequest` strips
 * `transfer-encoding` from the Headers it builds, because undici refuses to construct a Request
 * carrying a connection-level header. So a CHUNKED request — which declares no length — arrives
 * here looking body-less, and a chunked `POST` to a path the table does not serve would have been
 * answered without `Connection: close` and stalled the connection exactly as the measured control
 * does. A review round caught that; the real-socket chunked case below is the guard.
 *
 * `req.body !== null` is the honest question and it is decided by the same adapter: it attaches a
 * body iff its own `hasBody` was true, for both framings.
 */
function carriesBody(req: Request): boolean {
  return req.body !== null;
}

/**
 * DID THIS REQUEST ARRIVE WITH BYTES THIS PIPELINE IS NOT GOING TO READ?
 *
 * ── WHY THE ANSWER HAS TO REACH THE RESPONSE ────────────────────────────────────────────────
 *
 * The adapter builds the web body as `Readable.toWeb(req.pipe(cap))`, so cancelling the web
 * stream destroys the counting transform and UNPIPES the `IncomingMessage` — it does not destroy
 * or drain it. `pipe` has already set node's `_consuming` flag, and node's own end-of-response
 * fallback (`req._dump()`) only drains a request whose `_consuming` is false. So on a keep-alive
 * HTTP/1.1 connection the refused bytes stay on the socket, and the NEXT request on that
 * connection is parsed starting inside them: a stalled connection until the request timeout.
 *
 * That is a regression this slice would otherwise have introduced. `await req.arrayBuffer()`
 * drained every byte, which is exactly the cost being refused — so the fix cannot be to read
 * them, and it cannot be to pretend cancelling drains them.
 *
 * `Connection: close` is the fix HTTP already has for this: node ends the connection after the
 * response instead of reusing it, so the unread bytes go with the socket. It costs one TCP
 * connection per refused request, which is the correct party to charge — a request that named no
 * route, or one that broke the route's own ceiling.
 */
export function undrainedOn(routes: Route[], bodyMaxBytes: number): (req: Request, pathname: string) => boolean {
  return (req, pathname) => carriesBody(req) && bodyCeilingFor(routes, req.method, pathname, bodyMaxBytes) === 0;
}

/** {@link undrainedOn} for a self-hosted server behind the node adapter. */
export const undrained = undrainedOn(selfHostRoutes, BODY_MAX_BYTES);

/** The same response, told to end the connection. See {@link undrained}. */
function closing(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("Connection", "close");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * The answer to a request the pipeline refuses before the router: a malformed path (400) or a
 * body over its route's ceiling (413). Null for anything else, which is a fault.
 */
export function refusalBeforeRouter(err: unknown, requestId: string): Response | null {
  if (err instanceof MalformedPathError) {
    // Malformed percent-encoding is a CLIENT error; it must not reach `matchRoute`'s decode as a 500.
    return json(400, { error: { code: "malformed_path", message: "malformed percent-encoding in path" } }, requestId);
  }
  // The route's own body ceiling, refused before the bytes are in the heap.
  if (err instanceof BodyOverCeilingError) {
    return json(413, {
      error: {
        code: "payload_too_large",
        message: `request body exceeds this route's limit of ${err.maxBytes} bytes`,
      },
    }, requestId);
  }
  return null;
}

type IngressClass = "signIn" | "session" | "oauthReturn" | "ordinary" | "expensive" | "health";

/** A session's upkeep: one renewal, read or sign-out per page or tab, never a guess at a credential. */
const SESSION_PATHS = new Set(["/auth/refresh", "/auth/refresh/logout", "/auth/session", "/auth/logout"]);
/** The return from a provider's sign-in, once per connection made: it never waits behind a busy sync. */
const OAUTH_RETURN = /^\/(?:mail|mailboxes)\/oauth\/[a-z]+\/(?:callback|complete)$/;

function ingressClass(path: string, bootstrap: boolean): IngressClass {
  if (path === "/health") return "health";
  if (SESSION_PATHS.has(path)) return "session";
  if (OAUTH_RETURN.test(path)) return "oauthReturn";
  if (path.startsWith("/auth/")) return "signIn";
  if (path === "/search" || path === "/img" || path === "/events" ||
      (bootstrap && path === "/bootstrap") || path === "/sync" || path === "/sync/snapshot" || path === "/calendar/sync/snapshot" ||
      path.startsWith("/attachments/")) return "expensive";
  return "ordinary";
}

const SESSION_COOKIE = /(?:^|;)\s*__Host-tf_session=([^;]*)/;

/**
 * The credential a request presents, as a digest, or null. Read, never checked: a made-up one only
 * buys a budget inside its address's, which bounds it.
 */
function presentedCredential(req: Request): string | null {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const value = bearer ?? SESSION_COOKIE.exec(req.headers.get("cookie") ?? "")?.[1]?.trim();
  return value ? createHash("sha256").update(value).digest("base64url").slice(0, 22) : null;
}

/** How many distinct identities one window keeps per budget. */
const ADDRESS_TABLE_MAX = 4096;
const CREDENTIAL_TABLE_MAX = 16_384;

/**
 * Ingress admission runs before request body buffering and before building request dependencies. Two
 * layers: the class budget per client address bounds abuse from one address (an office shares one),
 * and inside it the ordinary and expensive budgets of one credential keep one person's runaway client
 * from spending everybody's. A request the address refuses spends nothing of its credential's.
 */
function ingressAdmission(policy: IngressPolicy, bootstrap: boolean): (identity: string, path: string, credential: string | null) => number | null {
  const windowMs = policy.windowSeconds * 1000;
  const requests: Record<IngressClass, Map<string, number>> = {
    signIn: new Map(), session: new Map(), oauthReturn: new Map(),
    ordinary: new Map(), expensive: new Map(), health: new Map(),
  };
  const credentials = { ordinary: new Map<string, number>(), expensive: new Map<string, number>() };
  let window = -1;
  return (identity, path, credential) => {
    const now = Date.now();
    const current = Math.floor(now / windowMs);
    if (current !== window) {
      window = current;
      for (const budget of Object.values(requests)) budget.clear();
      credentials.ordinary.clear();
      credentials.expensive.clear();
    }
    const retry = Math.max(1, Math.ceil(((current + 1) * windowMs - now) / 1000));
    const kind = ingressClass(path, bootstrap);
    const budget = requests[kind];
    const count = budget.get(identity) ?? 0;
    if (count >= policy[kind] || (count === 0 && budget.size >= ADDRESS_TABLE_MAX)) return retry;
    if (credential !== null && (kind === "ordinary" || kind === "expensive")) {
      const own = credentials[kind];
      const spent = own.get(credential);
      const limit = kind === "ordinary" ? policy.credentialOrdinary : policy.credentialExpensive;
      if (spent !== undefined && spent >= limit) return retry;
      // A full table keeps the address's budget alone rather than refusing a newcomer.
      if (spent !== undefined || own.size < CREDENTIAL_TABLE_MAX) own.set(credential, (spent ?? 0) + 1);
    }
    budget.set(identity, count + 1);
    return null;
  };
}

/** The dispatch of one program: `Request` in, `Response` out, never a throw. */
export function makeDispatch(p: Pipeline): (req: Request, socketClientIp?: string) => Promise<Response> {
  const app = createApp(p.routes);
  const normalize = normalizeOn(p.routes, p.bodyMaxBytes);
  const leftUnread = undrainedOn(p.routes, p.bodyMaxBytes);
  const ingress = p.ingress ? ingressAdmission(p.ingress, p.bootstrap === true) : undefined;
  return async (req, socketClientIp) => {
    const requestId = randomUUID();

    let normalized: Request;
    try {
      const path = ingress || p.rotationProof ? normalizePathname(new URL(req.url).pathname) : undefined;
      const retry = path === undefined ? null
        : ingress?.(socketClientIp ?? clientIp(req), path, presentedCredential(req)) ?? null;
      if (retry !== null) {
        const refused = json(429, { error: { code: "rate_limited", message: "request limit reached" } }, requestId);
        refused.headers.set("Retry-After", String(retry));
        return p.closeUndrained && carriesBody(req) ? closing(refused) : refused;
      }
      if (path === DB_ROTATION_PATH && p.rotationProof) {
        const response = await p.rotationProof(req);
        return p.closeUndrained && carriesBody(req) ? closing(response) : response;
      }
      normalized = await normalize(req, path);
    } catch (err) {
      // EVERY pre-router exit closes the connection when the request brought a body, not just the
      // ceiling breach: `normalizeEscapes` throws BEFORE the body is read at all, and the refusal
      // of a ceiling stopped mid-body. See {@link undrainedOn}.
      const hadBody = p.closeUndrained && carriesBody(req);
      const exit = (res: Response): Response => (hadBody ? closing(res) : res);
      return exit(refusalBeforeRouter(err, requestId) ?? internal(requestId, req, err, p.logger));
    }

    // HEAD dispatched as GET, body stripped on the way out — the router stays strict (a table
    // that silently accepts an undeclared method is worse), the HOST does the RFC 9110 mapping.
    // Without this, every monitor that probes `HEAD /health` reads 405 and calls the service down.
    const isHead = normalized.method.toUpperCase() === "HEAD";
    const forRouter = isHead
      ? new Request(normalized.url, { method: "GET", headers: normalized.headers })
      : normalized;

    // ONE decision, made once and applied to every exit below — the 404/405 the router gives, and
    // the 500 a broken composition gives.
    const skipped = p.closeUndrained && leftUnread(req, new URL(normalized.url).pathname);
    const exit = (r: Response): Response => (skipped ? closing(r) : r);
    const headless = async (res: Response): Promise<Response> => {
      if (!isHead) return res;
      // HEAD: same status and headers, no body — and the produced body is discarded explicitly
      // so a streaming route cannot leak its reader.
      await res.body?.cancel().catch(() => { /* nothing to release */ });
      return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
    };

    try {
      const deps = p.buildDeps(forRouter);
      deps.requestId = requestId;
      let result = await app.handle(forRouter, deps);
      if (forRouter.method === "GET" && new URL(forRouter.url).pathname === "/health") {
        const clocks = p.clockProgress?.();
        if (clocks && result.headers.get("content-type")?.includes("application/json")) {
          const body: unknown = await result.json();
          if (typeof body !== "object" || body === null) throw new Error("Invalid health response");
          const unhealthy = Object.values(clocks).some((clock) => clock.stalled);
          const headers = new Headers(result.headers);
          headers.delete("content-length");
          const details = "version" in body ? { clocks, ...(unhealthy ? { ready: false } : {}) } : {};
          result = new Response(JSON.stringify({ ...body, ...details, ...(unhealthy ? { ok: false } : {}) }), {
            status: unhealthy ? 503 : result.status,
            headers,
          });
        }
      }
      const response = noStore(result, requestId);
      if (p.ingress && new URL(forRouter.url).pathname === "/health") {
        response.headers.set("X-Ohmail-Ingress-Policy", p.ingress.id);
      }
      return await headless(exit(response));
    } catch (err) {
      /**
       * The busy-connection answer, as a backstop for pipelines with no envelope.
       * `withErrorEnvelope` maps this to 503 `db_busy`, but it is installed in `FULL_PIPELINE`
       * only: `RAW_PIPELINE` and `ANONYMOUS_PIPELINE` (`packages/api/src/app.ts`) carry no
       * envelope, so a busy session lookup on `/events`, `/oauth/authorize` or an attachment
       * byte route lands here — and `internal()` would call it a 500, reporting a route fault
       * for connection contention. The same function the envelope uses, imported rather than
       * reimplemented, so the two halves cannot drift.
       */
      if (isDbBusy(err)) {
        p.logger.warn("request_db_busy", {
          requestId, method: forRouter.method, path: safePath(forRouter.url), status: 503, code: "db_busy",
        });
        // THROUGH `noStore`, like every other answer: the one response a client is most likely to
        // be handed repeatedly under load must not be cacheable, and must carry its request id.
        return headless(exit(noStore(dbBusyResponse(forRouter, {}, err), requestId)));
      }
      return exit(internal(requestId, forRouter, err, p.logger));
    }
  };
}

const dispatches = new WeakMap<ServerRuntime, (req: Request) => Promise<Response>>();

/**
 * The pipeline of a self-hosted server over a hand-built {@link ServerRuntime}. The connection's
 * fate is decided from the request alone, before the runtime is read: a composition too broken to
 * build its deps answers 500 and still closes a connection it left bytes on.
 */
export function handleServerRequest(req: Request, rt: ServerRuntime): Promise<Response> {
  let dispatch = dispatches.get(rt);
  if (!dispatch) {
    dispatch = makeDispatch({
      routes: selfHostRoutes,
      bodyMaxBytes: BODY_MAX_BYTES,
      closeUndrained: true,
      logger: rt.logger,
      buildDeps: (forRouter) => depsFor(forRouter, runtimeOf(rt)),
    });
    dispatches.set(rt, dispatch);
  }
  return dispatch(req);
}

/**
 * The last line before a hung socket or a platform's own error page. `withErrorEnvelope` maps
 * everything a handler throws, so reaching here means the failure was OUTSIDE the pipeline.
 * STRUCTURED AND SANITIZED: class name and `code` only — a driver error's message routinely
 * carries `host=…&user=…` and the failing query, and this line goes to a log collector.
 */
function internal(requestId: string, req: Request, err: unknown, logger: Pick<Logger, "error">): Response {
  const e = err as { name?: unknown; code?: unknown; constructor?: { name?: string } } | null;
  logger.error("unhandled", {
    requestId,
    method: req.method,
    path: safePath(req.url),
    errorClass: typeof e?.name === "string" ? e.name : e?.constructor?.name ?? "unknown",
    errorCode: typeof e?.code === "string" ? e.code : null,
  });
  return json(500, { error: { code: "internal", message: "internal error" } }, requestId);
}

/** The path only — a query string can carry a token, and no log line needs one. */
function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "?";
  }
}

export function json(status: number, body: unknown, requestId: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}

/**
 * `Cache-Control: no-store` unless the route already declared its own, plus the request id on
 * every response. Nothing on this API is cacheable — it is all per-account mutable state behind
 * a session, and a proxy an operator puts in front of this host holding one account's `/sync`
 * response would be the worst bug this codebase could ship. A NEW Response is built rather than
 * mutating headers (a Response's header guard may forbid that); the body passes through
 * untouched, so a stream stays a stream.
 */
function noStore(res: Response, requestId: string): Response {
  const headers = new Headers(res.headers);
  if (!headers.has("cache-control")) headers.set("Cache-Control", "no-store");
  headers.set("X-Request-Id", requestId);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
