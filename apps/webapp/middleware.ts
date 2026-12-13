import { NextResponse, type NextRequest } from "next/server";
import { resolveApiOrigin, resolveInternalApiOrigin } from "./app/api-origin";
import { canonicalRedirect } from "./app/canonical-host";
import { isDemoRequested } from "./app/demo-mode";
import { API_BASE, HANDLER_PATHS, REFRESH_SCOPED_PATHS, routedPath, zoneCaseVariantOf, zonePathOf } from "./routes.mjs";
import { armedZone, resolveLandingZone, zoneRequestHeaders, zoneTarget } from "./landing-zone.mjs";
import { newNonce, nonceCsp } from "./app/security-headers";
import { cookieFromJar, cookieFromStore } from "@ohmail/app-logic/storage/cookie-jar";
import { OWNER_COOKIE, OWNER_SIGNED_OUT, pendingSignOutCookie } from "@ohmail/app-logic/storage/owner-cookie";
import {
  APP_ROUTE, DOOR_ROUTE, RESUME_COOKIE, RESUME_ROUTE, SESSION_COOKIE, SIGNED_OUT_COOKIE, firstPageUnasked,
  FIRST_PAGE_OWNER_HEADER,
  resolveFirstPage, type Surface,
} from "./app/session-gate";

/**
 * ONE ORIGIN, TWO FRONT DOORS. The routing half; `app/session-gate.ts` is the
 * deciding half, and it is deliberately the only part with any logic in it.
 *
 * `https://ohmail.app/` is the marketing site to a stranger and the mail client to a
 * signed-in browser — the same URL, the same address bar, no redirect and no flash.
 * That is only possible if the choice happens BEFORE anything renders, which is what
 * this file is for.
 *
 * ## Rewrite, not redirect — and why the difference is the whole feature
 *
 * A redirect is visible: the browser paints `/`, receives a 30x, and paints something
 * else. That is exactly the "flash the landing before redirecting" the design forbids,
 * and it also puts the app on a second URL. A REWRITE is invisible: Vercel serves the
 * `(product)` route tree while the browser's URL stays `/`, so the app's real address
 * is `ohmail.app/` and nothing else. App views are hash routes on top of it
 * (`app/shell/routing.ts` — `#/screener`, `#/reads`), so there is no path prefix
 * anywhere in the product.
 *
 * ## The matcher, and what each entry is for
 *
 *  - **`/`** — the decision itself.
 *  - **`{@link APP_ROUTE}`** — the rewrite's TARGET, which must not be a public URL.
 *    Left unguarded it is a second address for the app that skips the session check
 *    entirely and would render a signed-in-looking shell to anyone who typed it. A 308
 *    back to `/` closes it: one public address, and whoever followed a stale link
 *    lands on the gate that decides properly. Middleware does NOT re-run on its own
 *    rewrite, so the internal hop is unaffected by this rule — which is precisely why
 *    the guard can be unconditional.
 *  - **every other HTML path this deployment answers** (`/login`, `/join`, `/verify-email`,
 *    `/de`, `/privacy`,
 *    `/imprint`, `/subprocessors`, `/support`, `/delete-account`) — added for the two rules that are
 *    about the ORIGIN rather than about `/`: the canonical-host redirect below, and the
 *    nonce CSP on the credential screens. They cost one edge invocation and NOT a fetch:
 *    the session gate runs on `/` and nowhere else.
 *  - **the landing zone's paths** (`ZONE_PATHS` in `routes.mjs`) — once `landing-zone.mjs` is
 *    armed the website is a SEPARATE deployment, and these are rewritten to it with the request's
 *    headers rebuilt from an allow-list, so no cookie of this origin reaches it. Only middleware
 *    can replace a request's header set; a config rewrite forwards the jar. Unarmed, they are
 *    served here exactly as before.
 *
 * `/api/*` rewrites with proof of the Vercel client address when available. The waitlist keeps
 * its landing-zone routing. The refresh handlers and static assets are handled outside
 * middleware, with their security headers set by `next.config.mjs`.
 *
 * ## Caching
 *
 * The anonymous `/` is a prerendered marketing page and must stay CDN-cacheable; that is
 * most of why the gate refuses to fetch anything when there is no cookie. A request that
 * DOES carry `tf_session` is per-user by definition, so its response is marked
 * `private, no-store` — otherwise a shared cache could hand one user's answer (either
 * answer) to the next visitor.
 *
 * `Vary: Cookie` would be the belt to that pair of braces and is deliberately NOT set,
 * because setting it here does not work and pretending otherwise would be worse than
 * omitting it: Next owns `Vary` on an App Router response (it writes
 * `RSC, Next-Router-State-Tree, Next-Router-Prefetch, Accept-Encoding` for its own
 * router protocol) and replaces whatever middleware put there. Measured, by
 * the proxy guard, against a real `next start`. `no-store` is the load-bearing half
 * anyway — a response no cache may store needs no key to vary on.
 */

/**
 * `TF_API_ORIGIN`, the one variable that arms the whole topology — VALIDATED HERE,
 * at runtime, and not merely read.
 *
 * The previous version of this constant was `(process.env.TF_API_ORIGIN ?? "").trim() || null`
 * under a comment asserting that `next.config.mjs` had already made that safe because "Next
 * inlines it into the middleware bundle, so there is no runtime lookup". That was false, and
 * measurably so: after a build, `.next/routes-manifest.json` carries the origin baked into
 * the rewrite destination while `.next/server/middleware.js` still carries the literal
 * `process.env.TF_API_ORIGIN??""`. The rewrite was build-time and allow-listed; the GATE was
 * runtime and constrained by nothing.
 *
 * What that meant: changing `TF_API_ORIGIN` in the Vercel dashboard WITHOUT a redeploy
 * repointed this module's `fetch` — which carries the visitor's live session token as
 * `Authorization: Bearer` — at an arbitrary host, with no diff, no build failure and no
 * review, while the rewrite stayed pinned to the old value. The chosen host answers
 * `{scope:"full",user:{userId:"x"}}` and the app shell renders as though nothing happened.
 *
 * `resolveApiOrigin` applies the same allow-list `apiOrigin()` applies at build time, and
 * fails CLOSED: an unrecognised value is `null`, which `resolveSurface` already treats as
 * "nothing here can validate a token" and answers with the landing.
 */

/**
 * IS THIS THE SELF-HOST BUILD? Compiled, not read: `NEXT_PUBLIC_OHMAIL_FLAVOR` is inlined by the
 * build's flavor arm (`next.config.mjs`), so on the managed deployment this constant is `false`
 * in the emitted middleware and everything behind it — the internal-origin variable, the
 * first-run redirect, the marketing diversion below — is unreachable no matter what the runtime
 * environment says. That is the
 * property the TF_API_ORIGIN incident above demands: no ENVIRONMENT EDIT may repoint the gate's
 * fetch on the managed deployment. On an operator's own install the runtime variable
 * (`OHMAIL_INTERNAL_API_ORIGIN`, the api container's in-network name) is set by the operator in
 * the same compose file as the database credential, which is the self-host trust model exactly.
 */
const SELF_HOST_BUILD = process.env.NEXT_PUBLIC_OHMAIL_FLAVOR === "selfhost";
const VERCEL_BUILD = process.env.OHMAIL_WEB_PLATFORM === "vercel";

const API_ORIGIN = SELF_HOST_BUILD
  ? resolveInternalApiOrigin(process.env.OHMAIL_INTERNAL_API_ORIGIN)
  : resolveApiOrigin(process.env.TF_API_ORIGIN);

/**
 * THE SIGNED-IN FIRST PAGE WITHOUT THE PROBE (`firstPageUnasked`): read here, once, and nowhere else. Off unless the
 * setting is exactly `1`. It has no twin in the bundle, no query word, no cookie and no client header.
 */
const FIRST_PAGE_UNASKED = firstPageUnasked(process.env.OHMAIL_FIRST_PAGE_NO_PROBE);

/**
 * The page's word for its first frame (`(product)/mailbox/page.tsx`): `now` after a probe that named a full session,
 * `wait` after none, and `resume` for the session renewal screen. Set only by {@link strict},
 * which first deletes any the client sent.
 */
const FIRST_PAGE_HEADER = "x-ohmail-first-page";

/**
 * The landing zone, validated against the compiled list like `API_ORIGIN` and for the same reason: a
 * dashboard edit may select a listed zone, never name one. None on a self-host build (compiled out).
 */
const LANDING_ZONE = SELF_HOST_BUILD ? null : resolveLandingZone(process.env.LANDING_ZONE_ORIGIN);

/**
 * How long the FIRST-RUN probe may hold up an anonymous `/`. Shorter than the session gate's
 * budget: the setup page can ask again if this same-network probe runs out of time.
 */
const NEEDS_SETUP_TIMEOUT_MS = 1_000;

/**
 * Does the self-host server still need its first account? Asked of the server, never guessed:
 * `needsSetup` is a database fact (users == 0) behind `/hello`, `Cache-Control: no-store`.
 * A timed-out, failed, or invalid reply leaves setup status unknown.
 */
async function serverNeedsSetup(apiOrigin: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${apiOrigin}/hello`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(NEEDS_SETUP_TIMEOUT_MS),
    });
    if (res.status !== 200) return null;
    const body = (await res.json()) as { product?: unknown; needsSetup?: unknown };
    if (body?.product !== "ohmail" || typeof body.needsSetup !== "boolean") return null;
    return body.needsSetup;
  } catch {
    return null;
  }
}

/**
 * A PER-INSTANCE BURST CAP on what a cookie-bearing request makes this origin spend: an edge
 * invocation, a cross-host probe held open for up to `SESSION_TIMEOUT_MS`, an API invocation and two
 * indexed reads, all before anything can reject the cookie. Deliberately crude: per EDGE INSTANCE
 * (there is no KV here), two orders of magnitude above a person or an office behind one address.
 * Tripping it skips the probe, never the session: a token-holder with the marker is served the app
 * (its own check verifies), everyone else the landing — never the splash, never an error. A floor
 * under the cost, not a rate limiter; a real per-IP limit belongs in the platform's firewall.
 */
const BURST_WINDOW_MS = 10_000;
const BURST_MAX = 30;
/** Bounded so a spray of forged `X-Forwarded-For` values cannot grow the map without limit. */
const BURST_MAX_KEYS = 4_096;
const burst = new Map<string, { count: number; resetAt: number }>();

function overBurst(key: string, now: number): boolean {
  const seen = burst.get(key);
  if (seen === undefined || now >= seen.resetAt) {
    // Whole-map eviction rather than LRU: the map only ever holds one window's worth of
    // callers, and a cheap wrong answer here costs a landing page, not a session.
    if (burst.size >= BURST_MAX_KEYS) burst.clear();
    burst.set(key, { count: 1, resetAt: now + BURST_WINDOW_MS });
    return false;
  }
  seen.count += 1;
  return seen.count > BURST_MAX;
}

/** Best-effort client identity. Spoofable, which is why tripping it is harmless. */
function clientKey(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return request.headers.get("x-real-ip") ?? "unknown";
}

const WEB_CLIENT_IP = "x-ohmail-client-ip";
let warnedUnsignedApi = false;
const HOP_BY_HOP_HEADERS = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade",
];

function isApiPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return lower === API_BASE || lower.startsWith(`${API_BASE}/`);
}

/** Send the proof and the external destination in the same middleware rewrite. */
async function forwardApi(request: NextRequest, routed: string): Promise<NextResponse> {
  if (SELF_HOST_BUILD || !VERCEL_BUILD) return nextWithScrubbedHeaders(request);

  const secret = process.env.TF_WEB_CLIENT_IP_SECRET?.trim();
  // Vercel sets x-real-ip at its edge to the connecting address; its own ipAddress() helper reads the same header.
  const address = request.headers.get("x-real-ip");
  const firstAddress = address?.split(",", 1)[0]?.trim();
  const ip = firstAddress && /^[0-9a-fA-F:.]{1,45}$/.test(firstAddress) ? firstAddress : undefined;
  if (!secret || secret.length < 32 || !ip || !API_ORIGIN) {
    if (!warnedUnsignedApi) {
      warnedUnsignedApi = true;
      const missing = [(!secret || secret.length < 32) && "secret", !ip && "address header", !API_ORIGIN && "destination"].filter(Boolean).join(", ");
      console.warn(`Web client address proof missing input: ${missing}`);
    }
    // Without a configured signer, preserve the scrubbed rewrite used by earlier hosts.
    if (secret && /^\/api\/auth\/(?:login|desktop-approval(?!\/claim(?:\/|$)))(?:\/|$)/i.test(routed)) {
      return NextResponse.json({ error: { code: "sign_in_unavailable" } }, { status: 503 });
    }
    return nextWithScrubbedHeaders(request);
  }

  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const payload = `${ip};${Math.floor(Date.now() / 1000)}`;
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.encode(payload)));
  const hex = Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const headers = new Headers(request.headers);
  // Let the rewrite set the upstream Host and manage the new connection.
  const connectionOptions = (headers.get("connection") ?? "").toLowerCase().split(",").map((name) => name.trim());
  for (const name of request.headers.keys()) {
    if (name !== "content-length" && connectionOptions.includes(name)) headers.delete(name);
  }
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  headers.delete("host");
  headers.set(WEB_CLIENT_IP, `${payload};${hex}`);

  const { pathname, search } = request.nextUrl;
  const destination = new URL(API_ORIGIN);
  // Keep the original escapes in an API path. When only the decoded path matched, encode
  // its segments again before assigning it. Assigning pathname keeps the origin fixed.
  destination.pathname = isApiPath(pathname)
    ? pathname.slice(API_BASE.length)
    : routed.slice(API_BASE.length).split("/").map(encodeURIComponent).join("/");
  destination.search = search;
  return NextResponse.rewrite(destination, { request: { headers } });
}

/**
 * NO PAGE TAKES A REQUEST BODY. Next decodes a POST to any App Router page as a Server Action
 * BEFORE it looks the action up, and that decoder is where the React Server Components
 * denial-of-service advisories live; this app has no Server Action. So a page answers GET and
 * HEAD only, a `Next-Action` header is refused on any method, and the refusal is a bare 405
 * that reads nothing of the body. `/api/*`, `REFRESH_SCOPED_PATHS` and `HANDLER_PATHS` are not
 * pages.
 */
function refusesPageBody(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;
  if (isApiPath(pathname)) return false;
  if (REFRESH_SCOPED_PATHS.includes(pathname)) return false;
  if (HANDLER_PATHS.includes(pathname)) return false;
  return (request.method !== "GET" && request.method !== "HEAD") || request.headers.has("next-action");
}

const methodNotAllowed = (): NextResponse =>
  new NextResponse("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const response = await routeRequest(request);
  const { pathname, searchParams } = request.nextUrl;
  // A provider return can take a redirect before a document renders, even on a first visit.
  if (
    (pathname === "/" || pathname === APP_ROUTE || pathname === RESUME_ROUTE) &&
    searchParams.has("oauth")
  ) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
  }
  return response;
}

async function routeRequest(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  // 0. A body never reaches a page, on any host — see `refusesPageBody`.
  if (refusesPageBody(request)) return methodNotAllowed();

  // 1. THE CANONICAL HOST, before anything else and before any cost is spent. A host that
  //    is declared as a redirect must never serve the product — see `app/canonical-host.ts`
  //    for the failure this backstops and for why the list is explicit rather than
  //    default-deny.
  const elsewhere = canonicalRedirect(
    request.headers.get("host"),
    `${pathname}${request.nextUrl.search}`,
  );
  if (elsewhere !== null) return NextResponse.redirect(elsewhere, 308);

  // 2. The internal rewrite target is not an address. Query and hash are preserved so a
  //    `?demo=1` typed against it still opens the demo once `/` re-decides.
  if (pathname === APP_ROUTE || pathname === RESUME_ROUTE) {
    const home = request.nextUrl.clone();
    home.pathname = "/";
    return NextResponse.redirect(home, 308);
  }

  // The landing zone answers its paths only with a listed zone AND a bypass, the bypass read per
  // request; otherwise this deployment serves them as it always has.
  const bypass = (process.env.LANDING_ZONE_BYPASS ?? "").trim();
  const zone = armedZone(LANDING_ZONE, bypass);

  // 3. Routes other than `/` do no session lookup. `/login` and `/join` take credentials, so
  //    they are served under the strict script policy; the marketing pages are static
  //    prerenders and keep the baseline policy from `next.config.mjs` (a nonce cannot
  //    survive a prerender — see `app/security-headers.ts`).
  if (pathname !== "/") {
    // Decided on the path the router would serve too, so `/%70rivacy` meets the zone, never a copy.
    const zonePath = zone !== null ? zonePathOf(pathname) : null;
    if (zone !== null && zonePath !== null) return zoneRewrite(request, zone, bypass, zonePath);
    // A zone path in other capitals would be a page the header rules leave without a policy: it goes to
    // the zone's own spelling, on this origin, the query as sent.
    const variant = zone !== null ? zoneCaseVariantOf(pathname) : null;
    if (variant !== null) {
      const canonical = request.nextUrl.clone();
      canonical.pathname = variant;
      return NextResponse.redirect(canonical, 308);
    }
    // Decided on the path the router serves, so `/%6cogin` or `/x/../approve` meets the same three headers.
    const routed = routedPath(pathname) ?? pathname;
    if ((isApiPath(pathname) || isApiPath(routed)) && routed.toLowerCase() !== "/api/waitlist") return forwardApi(request, routed);
    if (
      routed === "/login" || routed === "/join" || routed === "/verify-email" ||
      routed === "/forgot-password" || routed === "/reset-password" ||
      // `/link-desktop` receives no credential and PRINTS one, which needs the same three
      // headers for the same three reasons: the page must not carry a `Referer` off itself
      // (under one origin `strict-origin-when-cross-origin` would send the full URL to our own
      // API), no cache may hold a document with a live handoff code rendered into it, and the
      // strict nonce policy is what stops an injected inline script from reading the code out
      // of the DOM the moment it appears.
      routed === "/link-desktop" ||
      // `/authorize-desktop` carries a REQUEST HANDLE in its query string and its press hands out
      // a long-lived native credential. `no-referrer` is the one that matters: under the
      // single-origin merge the default policy would put the full URL, handle and all, in the
      // `Referer` of the page's own API calls. `no-store` and the nonce policy come with it for
      // `/link-desktop`'s reasons — no cache may hold this document and no injected inline script
      // may read the handle out of the URL.
      routed === "/authorize-desktop" ||
      // `/approve` carries a desktop's request id and its press lets a computer in: the same
      // three headers for `/authorize-desktop`'s reasons.
      routed === "/approve" ||
      // `/setup` takes the self-host first-run token in a FORM — a credential page exactly as
      // `/login` is, so it gets the strict nonce policy plus no-referrer/no-store.
      routed === "/setup" ||
      // `/join/invite` carries an invite's pairing token in its FRAGMENT. A fragment
      // never reaches this middleware, a log or a `Referer` on its own — the nonce CSP is the
      // header that matters here, because injected inline script reading `location.hash` is
      // the exposure that remains; the other two cost nothing and keep the class uniform.
      routed === "/join/invite" ||
      // A mail link can also carry private information in its fragment.
      routed === "/link-warning" ||
      // `/account/delete` takes the address typed back and a second factor before an erasure.
      routed === "/account/delete"
    ) {
      return credentialPage(request);
    }
    return nextWithScrubbedHeaders(request);
  }

  const wakeEntry = request.nextUrl.searchParams.has("wake") &&
    cookieFromStore(request.cookies, OWNER_COOKIE) !== OWNER_SIGNED_OUT;
  if (request.nextUrl.searchParams.has("settingsHandoff") || wakeEntry) {
    const response = strict(request, (init) =>
      NextResponse.rewrite(withPathname(request, APP_ROUTE), init), "wait");
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }

  // Next folds duplicate names when building its store. Check the original header before using a credential.
  const rawJar = request.headers.get("cookie");
  const token = rawJar === null ? cookieFromStore(request.cookies, SESSION_COOKIE) : cookieFromJar(rawJar, SESSION_COOKIE);
  // The resume marker is only read for presence and is never sent as a credential.
  const marker = cookieFromStore(request.cookies, RESUME_COOKIE) !== null;
  const signedOutJustNow = /^[a-z]{1,16}$/.test(cookieFromStore(request.cookies, SIGNED_OUT_COOKIE) ?? "");
  const search = request.nextUrl.searchParams;

  // Explicit demo visits go straight to the demo. Otherwise setup checks again if the server
  // hasn't answered. A recent session end keeps its sign-in return unless setup is confirmed fresh.
  if (SELF_HOST_BUILD && API_ORIGIN !== null && token === null && !marker && !isDemoRequested(search)) {
    const needsSetup = await serverNeedsSetup(API_ORIGIN);
    if (needsSetup === true || (needsSetup === null && !signedOutJustNow)) {
      const setup = request.nextUrl.clone();
      setup.pathname = "/setup";
      // 307, never 308: the answer is temporary by definition — it flips with the first account.
      const response = NextResponse.redirect(setup, 307);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
  }

  // A cookie-bearing request is the only one that can cost anything, so it is the only one
  // the burst cap looks at — an anonymous flood already costs a static page and no fetch. A
  // tripped cap skips the PROBE, never the session: the gate serves a token-holder the app.
  const throttled = token !== null && overBurst(clientKey(request), Date.now());

  // The client's own word for a sign-out the server never confirmed (`owner-cookie.ts`).
  const signOutPending = cookieFromStore(request.cookies, OWNER_COOKIE) === OWNER_SIGNED_OUT;

  const answer = await resolveFirstPage({
    sessionToken: token,
    throttled,
    resumeMarker: marker,
    signOutPending,
    signedOutJustNow,
    search,
    apiOrigin: API_ORIGIN,
    env: { NEXT_PUBLIC_DEMO: process.env.NEXT_PUBLIC_DEMO },
    firstPageUnasked: FIRST_PAGE_UNASKED,
  });

  const surface = typeof answer === "string" ? answer : "app";
  const owner = typeof answer === "string" ? null : answer.account;

  // A SIGN-OUT THE SERVER NEVER CONFIRMED goes to the sign-in page, on both builds: it paints at once
  // and finishes the sign-out behind its form (the splash did it behind a blank page). Nothing is
  // fetched here. A 307 for `DOOR_ROUTE`'s reason, the query dropped. A sign-in that ended seconds ago
  // (`door`) goes the same way, so a tab opened after it says why at the form.
  if (surface === "sign-out" || surface === "door") {
    const door = request.nextUrl.clone();
    door.pathname = DOOR_ROUTE;
    door.search = "";
    const response = NextResponse.redirect(door, 307);
    response.headers.set("Cache-Control", "private, no-store");
    return holdPendingSignOut(request, response);
  }

  // THERE IS NO MARKETING SITE ON A SELF-HOST INSTALL — self-host builds only
  // (SELF_HOST_BUILD is compiled; this branch does not exist in the managed middleware).
  // "Not signed in, nothing to resume" means a STRANGER on `ohmail.app`, and the landing is
  // the right greeting for one. On an operator's own domain it means one of THEIR users, and
  // our pitch on their address is the defect this closes: measured live at
  // `https://ohmail.test/`, an anonymous GET answered 200 with the full landing — pricing
  // section included — from a box we do not run. `DOOR_ROUTE` carries the reasoning for the
  // redirect (and for why it can only ever be a 307).
  //
  // ONLY the marketing answer is diverted. "app" and "resume" are rewrites and stay rewrites;
  // "demo" is an explicit `?demo=1` and is nobody's front door.
  if (SELF_HOST_BUILD && surface === "marketing") {
    const door = request.nextUrl.clone();
    door.pathname = DOOR_ROUTE;
    const response = NextResponse.redirect(door, 307);
    // The answer depends on a cookie this request may not have carried. Nothing may cache it
    // for the next visitor, who might be the one holding a live session.
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  const rewrite = (target: string, word?: "now" | "wait" | "resume", account?: string): NextResponse =>
    strict(request, (init) => NextResponse.rewrite(withPathname(request, target), init), word, account);
  const response = answerFor(surface, {
    marketing: () => (zone !== null ? zoneRewrite(request, zone, bypass, "/") : nextWithScrubbedHeaders(request)),
    resume: () => rewrite(RESUME_ROUTE, "resume"),
    demo: () => rewrite(APP_ROUTE),
    app: () => owner === null ? rewrite(APP_ROUTE, "wait") : rewrite(APP_ROUTE, "now", owner),
    "app-unasked": () => rewrite(APP_ROUTE, "wait"),
  });

  // Per-user responses must not be cached. A MARKER-bearing request is per-user too even
  // when no session cookie came with it — that is the whole `SameSite=Strict` cross-site
  // case — so a CDN must not be allowed to serve one browser's resume splash to another.
  if (token !== null || marker) response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/**
 * The three pages that receive a CREDENTIAL IN THEIR URL, served under the strict script
 * policy plus the two headers that decision left owing.
 *
 * `/join?code=…`, `/verify-email?token=…` and `/reset-password?token=…` are linked from mail, so a live credential arrives
 * in the query string. That was accepted deliberately (a link a person can click without
 * JavaScript beats an airtight design nobody implements correctly) with five mitigations as
 * the price. Two of them are headers, and this is where they are paid.
 *
 * `/link-desktop` joins them from the OTHER direction: it takes no credential and RENDERS one —
 * the one-use handoff code the desktop app is waiting for. The document is therefore per-request
 * and secret exactly as the others are, so it gets the same treatment. Its query string is empty
 * and stays that way; see the page's own header for why it reads nothing from the URL. The
 * headers:
 *
 *  1. **`Referrer-Policy: no-referrer`.** The app-wide default is
 *     `strict-origin-when-cross-origin`, which strips the path only when the destination is
 *     ANOTHER origin — and under the single-origin merge the API is the SAME origin (`/api/*` is a rewrite on
 *     `ohmail.app`). So on the default policy the full URL, token and all, would ride in the
 *     `Referer` of the page's own API calls, and of every same-origin navigation off it. These
 *     credential pages send no referrer.
 *  2. **`Cache-Control: no-store`.** These documents are per-request and their URL is a secret;
 *     a shared or disk cache holding one is a credential at rest that nobody chose to store.
 *
 * The remaining three mitigations are elsewhere and are not headers: `history.replaceState` in the
 * page's ceremony (`use-verify-door.ts`, `use-join-door.ts`, `ResetPasswordRoute.tsx`), and no edge access-log retention of query
 * strings, which is a platform setting rather than code.
 *
 * `/login` gains both too. It takes no credential in its URL, but it takes one in a FORM, and
 * neither header costs it anything.
 */
function credentialPage(request: NextRequest): NextResponse {
  const response = strict(request, (init) => NextResponse.next(init), "wait");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "private, no-store");
  return holdPendingSignOut(request, response);
}

/**
 * A PENDING SIGN-OUT OUTLIVES SAFARI'S SEVEN-DAY CAP on what page script writes: the word the request carried goes back
 * as a server cookie (`pendingSignOutCookie`), on the private answers that finish a sign-out, and only beside a
 * session cookie, the one case with a sign-out left to finish. It copies the request's word and decides nothing.
 */
function holdPendingSignOut(request: NextRequest, response: NextResponse): NextResponse {
  const jar = request.cookies;
  if (cookieFromStore(jar, OWNER_COOKIE) !== OWNER_SIGNED_OUT) return response;
  if (cookieFromStore(jar, SESSION_COOKIE) === null && cookieFromStore(jar, RESUME_COOKIE) === null) return response;
  response.headers.append("Set-Cookie", pendingSignOutCookie());
  return response;
}

/**
 * Serve a DYNAMIC document under the nonce policy.
 *
 * The nonce has to reach three places and they are not the same mechanism:
 *
 *  1. the RESPONSE header, which is what the browser enforces;
 *  2. the REQUEST headers, because Next reads `content-security-policy` off the incoming
 *     request, extracts `nonce-…` and stamps it onto every `<script>` it generates itself
 *     (the RSC bootstrap). Without this the App Router's own inline payload is blocked and
 *     the page is a blank screen;
 *  3. `x-nonce`, which `(product)/layout.tsx` reads with `headers()` to nonce the one
 *     inline script this app writes by hand — the theme boot.
 */
function strict(
  request: NextRequest,
  make: (init: { request: { headers: Headers } }) => NextResponse,
  firstPage?: "now" | "wait" | "resume",
  account?: string,
): NextResponse {
  const nonce = newNonce();
  const csp = nonceCsp(nonce);
  const headers = new Headers(request.headers);
  headers.delete(FIRST_PAGE_HEADER);
  headers.delete(FIRST_PAGE_OWNER_HEADER);
  headers.delete(WEB_CLIENT_IP);
  if (account !== undefined) headers.set(FIRST_PAGE_OWNER_HEADER, account);
  if (firstPage !== undefined) headers.set(FIRST_PAGE_HEADER, firstPage);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = make({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

/** Strip internal headers from requests that pass through without a rewrite or a nonce. */
function nextWithScrubbedHeaders(request: NextRequest): NextResponse {
  if (!request.headers.has(FIRST_PAGE_OWNER_HEADER) && !request.headers.has(WEB_CLIENT_IP)) return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.delete(FIRST_PAGE_OWNER_HEADER);
  headers.delete(WEB_CLIENT_IP);
  return NextResponse.next({ request: { headers } });
}

/**
 * The rewrite for each surface the redirects above left, by name. Exhaustive: a new surface is a compile error here,
 * never a quiet fall-through to the app.
 */
function answerFor(
  surface: Exclude<Surface, "sign-out" | "door">,
  answers: { readonly [S in Exclude<Surface, "sign-out" | "door">]: () => NextResponse },
): NextResponse {
  return answers[surface]();
}

/**
 * Hand a request to the landing zone, at `pathname` (the zone path `zonePathOf` named). A REWRITE, so
 * the address bar keeps this origin; the request the zone receives carries only `zoneRequestHeaders`'
 * allow-list. Next REPLACES the header set with the override (every header not on the list is dropped,
 * the cookie jar first), and a config rewrite has no such door — it forwards the jar whole.
 */
function zoneRewrite(request: NextRequest, zone: string, bypass: string, pathname: string): NextResponse {
  return NextResponse.rewrite(zoneTarget(zone, pathname, request.nextUrl.search), {
    request: { headers: zoneRequestHeaders(request.headers, bypass) },
  });
}

function withPathname(request: NextRequest, pathname: string): URL {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  return url;
}

/**
 * The matcher is STATICALLY ANALYSED by `next build` — it is read out of the source,
 * not evaluated — so `APP_ROUTE` cannot appear here and the paths have to be spelled
 * again as literals. A drift guard asserts they never drift from `EDGE_PATHS` — the routes
 * marked `edge: true` in `routes.mjs`, the API prefix and every landing-zone path, the prefixes as
 * `/:path*` — because a silent divergence would leave the rewrite target publicly reachable
 * or a legacy host serving the product.
 *
 * `/de` — the German landing — sits with the other MARKETING documents rather than beside `/`,
 * because that is what it is: a static page this origin answers, matched for the canonical-host
 * redirect and for nothing else. The gate's `pathname` early return above fires before it, so it
 * costs one edge invocation and no fetch, exactly like `/privacy`.
 *
 * PATH LITERALS FIRST, THEN THE CONDITIONAL ARMS, and no comment inside the array. Both
 * drift guards read the literals by pulling every double-quoted string out of the span before
 * the first `{`, so a note containing `"/"` reads as a duplicate matcher entry. Measured while
 * adding `/de`.
 *
 * The first object arm takes a zone path in other capitals: `ZONE_CASE_SOURCE` in `routes.mjs`, spelled out,
 * every letter a class of its two cases so a case-insensitive matcher reads the same set. Step 3 sends such a
 * path to the zone's own spelling.
 *
 * The last arm takes a path with a `.` or `..` segment, which no literal matches although the router
 * serves it (`/./privacy` is the privacy page): the middleware sees it already resolved.
 * The conditional arms before it reach every page, including the catch-all and `/demo`, for requests
 * that could reach Next's action decoder or carry a forged first-page owner. A plain GET off the list
 * still costs no edge invocation. The API, refresh handlers and Next assets do not use these arms.
 */
export const config = {
  matcher: [
    "/", "/mailbox", "/resume", "/login", "/join", "/join/invite", "/setup", "/verify-email",
    "/forgot-password", "/reset-password",
    "/link-desktop", "/authorize-desktop", "/approve", "/subscribed", "/microsoft-approval", "/link-warning", "/account/delete",
    "/de", "/privacy", "/terms", "/imprint",
    "/subprocessors", "/support", "/delete-account", "/ohcal", "/flathub-verification", "/.well-known/org.flathub.VerifiedApps.txt",
    "/api/waitlist", "/api/:path*",
    "/site-assets/:path*", "/landing/:path*",
    { source: "/((?:[Pp][Rr][Ii][Vv][Aa][Cc][Yy]|[Ii][Mm][Pp][Rr][Ii][Nn][Tt]|[Ss][Uu][Bb][Pp][Rr][Oo][Cc][Ee][Ss][Ss][Oo][Rr][Ss]|[Ss][Uu][Pp][Pp][Oo][Rr][Tt]|[Dd][Ee][Ll][Ee][Tt][Ee]-[Aa][Cc][Cc][Oo][Uu][Nn][Tt]|[Dd][Ee]|[Oo][Hh][Cc][Aa][Ll]|[Aa][Pp][Ii]/[Ww][Aa][Ii][Tt][Ll][Ii][Ss][Tt]|[Ff][Ll][Aa][Tt][Hh][Uu][Bb]-[Vv][Ee][Rr][Ii][Ff][Ii][Cc][Aa][Tt][Ii][Oo][Nn]|[Tt][Ee][Rr][Mm][Ss]|\\.[Ww][Ee][Ll][Ll]-[Kk][Nn][Oo][Ww][Nn]/[Oo][Rr][Gg]\\.[Ff][Ll][Aa][Tt][Hh][Uu][Bb]\\.[Vv][Ee][Rr][Ii][Ff][Ii][Ee][Dd][Aa][Pp][Pp][Ss]\\.[Tt][Xx][Tt])|(?:[Ss][Ii][Tt][Ee]-[Aa][Ss][Ss][Ee][Tt][Ss]|[Ll][Aa][Nn][Dd][Ii][Nn][Gg])/.*)" },
    { source: "/([Aa][Pp][Ii](?:/.*)?)" },
    { source: "/:path*", has: [{ type: "header", key: "x-ohmail-client-ip" }] },
    { source: "/((?!api(?:/|$)|auth/refresh(?:/logout)?$|_next/).*)", has: [{ type: "header", key: "next-action" }] },
    { source: "/((?!api(?:/|$)|auth/refresh(?:/logout)?$|_next/).*)", has: [{ type: "header", key: "content-type" }] },
    { source: "/((?!api(?:/|$)|auth/refresh(?:/logout)?$|_next/).*)", has: [{ type: "header", key: "x-ohmail-first-page-owner" }] },
    { source: "/((?:[^/]*/)*\\.\\.?(?:/.*)?)" },
  ],
};
